/**
 * `naijacloud import supabase` (workstream E): bring a Supabase project —
 * Postgres, auth users, storage and Edge Functions — onto a NaijaCloud backend.
 *
 * A dry run by default. The import is created, which makes the control plane
 * read the Supabase project and write nothing, and the report of what it found
 * is printed. Only `--apply` moves anything.
 *
 * Everything that can be checked here is checked before the first request:
 * the project URL's shape, and above all the connection string — Supabase's
 * direct host is IPv6-only and its transaction pooler cannot run a dump, so
 * either one would fail minutes later on the server with a worse message.
 *
 * The service-role key and the connection string are secrets. They are read
 * from a flag, the environment or a hidden prompt, sent once in the create
 * request's body, and never printed, logged or written to disk.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  createCloudFunctionUpload,
  createSupabaseImport,
  getProjectTree,
  getSupabaseImport,
  listProjects,
  retrySupabaseImportItem,
  startSupabaseImport,
  uploadToPresigned,
} from "../api/index.js";
import type {
  ServiceTier,
  SupabaseImport,
  SupabaseImportFunction,
  SupabaseImportReport,
  SupabaseImportStep,
} from "../api/index.js";
import { createZip } from "../deploy-static/zip.js";
import type { ZipInput } from "../deploy-static/zip.js";
import { select } from "../interactive.js";
import { printJson } from "../output.js";
import { programName } from "../program-name.js";
import { isInteractive, promptLine, write } from "../terminal.js";
import { parseTier, tierChoices } from "../tiers.js";
import { formatSize, isValidFunctionName, sizeProblem, suggestFunctionName, walk } from "./function-source.js";
import { ReportedError } from "./functions.js";
import { looksLikeId, resolveEnvironment, resolveProjectId, resolveServiceId } from "./resolve.js";

/* -------------------------------------------------------------------------- */
/* Local validation                                                           */
/* -------------------------------------------------------------------------- */

/** The exact words for a direct-host connection string. */
export const DIRECT_HOST_MESSAGE = "Supabase's direct host is IPv6-only; paste the Session pooler string";

/** `https://<ref>.supabase.co`, with an optional trailing slash. */
const SUPABASE_URL = /^https:\/\/([a-z0-9]{6,40})\.supabase\.co\/?$/;

/** Checks the project URL and returns it normalised (no trailing slash) with its ref. */
export function parseSupabaseUrl(raw: string): { url: string; ref: string } {
  const trimmed = raw.trim();
  const match = SUPABASE_URL.exec(trimmed.toLowerCase());
  if (!match?.[1]) {
    throw new Error(
      `'${trimmed}' is not a Supabase project URL. It looks like https://<ref>.supabase.co — ` +
        "copy it from the Supabase dashboard under Project Settings → API.",
    );
  }
  return { url: `https://${match[1]}.supabase.co`, ref: match[1] };
}

/**
 * Reads the host, port and user out of a Postgres connection string without
 * trusting `new URL`: a password with an unencoded `@` or `/` in it is common
 * in pasted strings, and the host is what follows the *last* `@`.
 */
function connectionParts(raw: string): { user: string | null; host: string; port: number | null } | null {
  const match = /^postgres(?:ql)?:\/\/(.+)$/i.exec(raw.trim());
  if (!match?.[1]) return null;
  let rest = match[1];
  let user: string | null = null;
  const at = rest.lastIndexOf("@");
  if (at !== -1) {
    const credentials = rest.slice(0, at);
    user = credentials.split(":")[0] ?? null;
    rest = rest.slice(at + 1);
  }
  const hostPort = /^([^:/?#]+)(?::(\d+))?/.exec(rest);
  if (!hostPort?.[1]) return null;
  return { user, host: hostPort[1].toLowerCase(), port: hostPort[2] ? Number(hostPort[2]) : null };
}

/**
 * Checks that the connection string is the Session pooler's. Never puts the
 * string itself in a message: it carries the database password.
 */
export function checkConnectionString(raw: string, ref?: string): void {
  const parts = connectionParts(raw);
  if (!parts) {
    throw new Error(
      "The connection string must start with postgresql://. Copy the Session pooler string from " +
        "Supabase: Connect → Connection string → Session pooler.",
    );
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/.test(parts.host)) throw new Error(DIRECT_HOST_MESSAGE);
  if (!parts.host.endsWith(".pooler.supabase.com")) {
    throw new Error(
      `The connection string's host is ${parts.host}, not Supabase's pooler (*.pooler.supabase.com). ` +
        "Paste the Session pooler string: Connect → Connection string → Session pooler.",
    );
  }
  if (parts.port === 6543) {
    throw new Error(
      "That is the Transaction pooler (port 6543), which cannot copy a database. " +
        "Use the Session pooler string instead (port 5432): Connect → Connection string → Session pooler.",
    );
  }
  const userRef = parts.user?.startsWith("postgres.") ? parts.user.slice("postgres.".length) : null;
  if (ref && userRef && userRef !== ref) {
    throw new Error(
      `The connection string is for Supabase project ${userRef}, but the URL is for ${ref}. ` +
        "Use the URL and the Session pooler string of the same project.",
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Function fitness                                                           */
/* -------------------------------------------------------------------------- */

/** Clear signals that code holds a connection open or works for a long time. */
const FITNESS_SIGNALS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bupgradeWebSocket\b/, "holds WebSocket connections open (upgradeWebSocket)"],
  [/\bsetInterval\s*\(/, "runs a repeating timer (setInterval)"],
  [/\bEdgeRuntime\s*\.\s*waitUntil\b/, "keeps working after it answers (EdgeRuntime.waitUntil)"],
  [/\bffmpeg\b/i, "runs ffmpeg"],
  [/["'`](?:npm:)?(?:puppeteer|playwright)(?:[-/@][^"'`]*)?["'`]/, "drives a headless browser (puppeteer/playwright)"],
  [/["'`](?:npm:)?sharp(?:@[^"'`]*)?["'`]/, "processes images with sharp"],
  [/text\/event-stream/, "streams server-sent events"],
];

/**
 * Heuristic: the reasons a function's code is likely to need more than about
 * two seconds of CPU per call or to run long, from signals that are clear in
 * the source. An empty list is not a promise — a long loop cannot be seen
 * this way — only the absence of an obvious problem.
 */
export function functionFitness(source: string): string[] {
  return FITNESS_SIGNALS.filter(([pattern]) => pattern.test(source)).map(([, reason]) => reason);
}

/* -------------------------------------------------------------------------- */
/* Functions on disk                                                          */
/* -------------------------------------------------------------------------- */

const ENTRY = "index.ts";

/** One function folder, zipped for upload. */
export interface PackedFunction {
  /** The folder's name, as Supabase knows it. */
  supabaseName: string;
  /** The name it is deployed under here (lower case, dashes). */
  name: string;
  entrypoint: string;
  files: number;
  zip: Buffer;
  /** Whether `_shared` went in with it. */
  shared: boolean;
  /** {@link functionFitness} over every source file. */
  fitness: string[];
}

/** `./supabase/functions` when it exists, else nothing. */
export function defaultFunctionsDir(cwd: string): string | undefined {
  const dir = path.join(cwd, "supabase", "functions");
  try {
    return fs.statSync(dir).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

const SOURCE_FILE = /\.(?:ts|tsx|js|mjs|jsx)$/;

/**
 * Zips each function folder under `dir`. Folders starting with `_` (Supabase's
 * `_shared`) or `.` are not functions. A function that imports `../_shared/`
 * is zipped as `<name>/…` beside `_shared/…`, so the relative import still
 * resolves, with entrypoint `<name>/index.ts`; any other is zipped at the
 * root with entrypoint `index.ts`.
 */
export function packFunctions(dir: string): { packed: PackedFunction[]; skipped: string[] } {
  const packed: PackedFunction[] = [];
  const skipped: string[] = [];
  const sharedDir = path.join(dir, "_shared");
  const sharedFiles = fs.existsSync(sharedDir) && fs.statSync(sharedDir).isDirectory() ? walk(sharedDir) : [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const folder = path.join(dir, entry.name);
    const files = walk(folder);
    if (!files.includes(ENTRY)) {
      skipped.push(`${entry.name} (no ${ENTRY})`);
      continue;
    }
    const contents = new Map(files.map((file) => [file, fs.readFileSync(path.join(folder, ...file.split("/")))]));
    const sources = [...contents].filter(([file]) => SOURCE_FILE.test(file)).map(([, body]) => body.toString("utf8"));
    const shared = sharedFiles.length > 0 && sources.some((text) => /\.\.\/_shared\//.test(text));

    const inputs: ZipInput[] = [...contents].map(([file, body]) => ({
      path: shared ? `${entry.name}/${file}` : file,
      contents: body,
    }));
    if (shared) {
      for (const file of sharedFiles) {
        const body = fs.readFileSync(path.join(sharedDir, ...file.split("/")));
        inputs.push({ path: `_shared/${file}`, contents: body });
        if (SOURCE_FILE.test(file)) sources.push(body.toString("utf8"));
      }
    }

    const { buffer } = createZip(inputs);
    packed.push({
      supabaseName: entry.name,
      name: isValidFunctionName(entry.name) ? entry.name : suggestFunctionName(entry.name),
      entrypoint: shared ? `${entry.name}/${ENTRY}` : ENTRY,
      files: inputs.length,
      zip: buffer,
      shared,
      fitness: functionFitness(sources.join("\n")),
    });
  }
  return { packed, skipped };
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

function plural(count: number, word: string): string {
  return `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;
}

function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "unknown size";
  if (value < 1024 * 1024) return formatSize(value);
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** The dry-run report, as plain text. Pure, so it can be tested on its own. */
export function formatReport(report: SupabaseImportReport): string {
  const out: string[] = [];
  const line = (text = ""): void => {
    out.push(text);
  };

  const pg = report.postgresVersion ? `Postgres ${report.postgresVersion}` : "Postgres";
  line(`Database  ${pg}, ${bytes(report.databaseSizeBytes)}, ${plural(report.tableCount, "table")}` +
    (report.schemas.length > 0 ? ` in ${report.schemas.join(", ")}` : ""));
  if (report.tables.length > 0) {
    const nameWidth = Math.max(...report.tables.map((table) => `${table.schema}.${table.name}`.length), 5);
    line(`  ${"TABLE".padEnd(nameWidth)}  ${"ROWS (EST.)".padStart(12)}  ${"SIZE".padStart(9)}  RLS  POLICIES`);
    for (const table of report.tables) {
      line(
        `  ${`${table.schema}.${table.name}`.padEnd(nameWidth)}  ${table.rowEstimate.toLocaleString("en-US").padStart(12)}  ` +
          `${bytes(table.sizeBytes).padStart(9)}  ${(table.rlsEnabled ? "on" : "off").padEnd(3)}  ${table.policyCount}`,
      );
    }
  }
  line();

  if (report.auth) {
    const providers = report.auth.providers.map((p) => `${p.provider} ${p.users.toLocaleString("en-US")}`).join(", ");
    line(`Auth      ${plural(report.auth.users, "user")}${providers ? ` (${providers})` : ""}`);
  } else {
    line("Auth      not read");
  }

  if (report.storage) {
    const s = report.storage;
    line(
      `Storage   ${plural(s.buckets.length, "bucket")}, ${s.estimated ? "about " : ""}${plural(s.objectCount, "object")}, ` +
        `${s.estimated ? "about " : ""}${bytes(s.sizeBytes)}`,
    );
    for (const bucket of s.buckets) {
      line(
        `  ${bucket.name} (${bucket.public ? "public" : "private"}): ${plural(bucket.objects, "object")}, ${bytes(bucket.sizeBytes)}`,
      );
    }
  } else {
    line("Storage   not read");
  }

  const detected = report.functions.detected;
  line(`Functions ${detected.length === 0 ? "none detected" : detected.map((fn) => fn.name).join(", ")}`);
  if (report.functions.note) line(`  ${report.functions.note}`);

  const supported = report.extensions.filter((e) => e.supported);
  const unsupported = report.extensions.filter((e) => !e.supported);
  line(
    `Extensions ${supported.length === 0 ? "none" : supported.map((e) => `${e.name} ${e.version}`).join(", ")}`,
  );
  if (unsupported.length > 0) {
    line(`  Not supported here: ${unsupported.map((e) => `${e.name} ${e.version}`).join(", ")}`);
  }

  if (report.cantMove.length > 0) {
    line();
    line("Can't move");
    for (const item of report.cantMove) line(`  - ${item.kind}: ${item.detail}`);
  }
  if (report.warnings.length > 0) {
    line();
    line("Warnings");
    for (const warning of report.warnings) line(`  ! ${warning}`);
  }
  return `${out.join("\n")}\n`;
}

/* -------------------------------------------------------------------------- */
/* Polling                                                                    */
/* -------------------------------------------------------------------------- */

function pollIntervalMs(): number {
  const raw = Number(process.env["NAIJACLOUD_POLL_INTERVAL_MS"]);
  return Number.isFinite(raw) && raw >= 0 ? raw : 2_000;
}

function importTimeoutMs(): number {
  const raw = Number(process.env["NAIJACLOUD_IMPORT_TIMEOUT_MS"]);
  return Number.isFinite(raw) && raw > 0 ? raw : 6 * 60 * 60 * 1000;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const FINISHED = new Set(["DONE", "PARTIAL", "FAILED", "CHECK_FAILED"]);

/** Polls until `done` says so, calling `seen` on every read. */
async function pollImport(
  initial: SupabaseImport,
  done: (current: SupabaseImport) => boolean,
  seen: (current: SupabaseImport) => void = () => {},
): Promise<SupabaseImport> {
  let current = initial;
  seen(current);
  const deadline = Date.now() + importTimeoutMs();
  while (!done(current)) {
    if (Date.now() > deadline) {
      throw new Error(
        `Stopped waiting for import ${current.id} (last status ${current.status}); it carries on on the server. ` +
          `Check it with \`${programName()} import supabase status ${current.id}\`.`,
      );
    }
    await sleep(pollIntervalMs());
    current = await getSupabaseImport(current.id);
    seen(current);
  }
  return current;
}

export interface SupabaseCheckInput {
  projectId: string;
  environmentId?: string | undefined;
  supabaseUrl: string;
  serviceRoleKey: string;
  connectionString: string;
  jwtSecret?: string | undefined;
  accessToken?: string | undefined;
}

/** sbp_… : a Supabase personal access token (supabase.com/dashboard/account/tokens). */
const ACCESS_TOKEN = /^sbp_[A-Za-z0-9_-]{20,}$/;

/**
 * Validates, creates the import and waits for its check: the dry run, shared
 * by the CLI and the MCP tool. Never starts an import.
 */
export async function checkSupabaseProject(input: SupabaseCheckInput): Promise<SupabaseImport> {
  const { url, ref } = parseSupabaseUrl(input.supabaseUrl);
  checkConnectionString(input.connectionString, ref);
  if (input.serviceRoleKey.trim() === "") throw new Error("The service-role key is empty.");
  const jwtSecret = input.jwtSecret?.trim() || undefined;
  if (jwtSecret !== undefined && jwtSecret.length < 32) {
    throw new Error("The JWT secret is too short. Copy it from Supabase: Settings › JWT Keys › Legacy JWT secret.");
  }
  const accessToken = input.accessToken?.trim() || undefined;
  if (accessToken !== undefined && !ACCESS_TOKEN.test(accessToken)) {
    throw new Error("The access token should start with sbp_. Make one at supabase.com/dashboard/account/tokens.");
  }
  const created = await createSupabaseImport({
    projectId: input.projectId,
    environmentId: input.environmentId,
    supabaseUrl: url,
    serviceRoleKey: input.serviceRoleKey.trim(),
    connectionString: input.connectionString.trim(),
    ...(jwtSecret ? { jwtSecret } : {}),
    ...(accessToken ? { supabaseAccessToken: accessToken } : {}),
  });
  return await pollImport(created, (current) => current.status !== "CHECKING");
}

/* -------------------------------------------------------------------------- */
/* Progress                                                                   */
/* -------------------------------------------------------------------------- */

const MARK: Record<SupabaseImportStep["status"], string> = {
  PENDING: "·",
  RUNNING: "…",
  DONE: "✓",
  FAILED: "✗",
  SKIPPED: "-",
};

export function stepLine(step: SupabaseImportStep): string {
  const detail =
    step.status === "FAILED"
      ? `: ${step.error ?? "failed"}`
      : step.status === "SKIPPED"
        ? ` (skipped${step.detail ? `: ${step.detail}` : ""})`
        : step.detail
          ? ` (${step.detail})`
          : "";
  return `  ${MARK[step.status]} ${step.label}${detail}`;
}

/** Prints each step when its status changes and each new log line, to stderr. */
function progressPrinter(): (current: SupabaseImport) => void {
  const statuses = new Map<string, string>();
  let logged = 0;
  return (current) => {
    for (const entry of current.log.slice(logged)) write(`    ${entry.message}\n`);
    logged = Math.max(logged, current.log.length);
    for (const step of current.steps) {
      if (step.status === "PENDING" || statuses.get(step.key) === step.status) continue;
      statuses.set(step.key, step.status);
      write(`${stepLine(step)}\n`);
    }
  };
}

/** What a finished import prints: success, the retries a PARTIAL needs, or why it failed. */
function settle(result: SupabaseImport, json: boolean): void {
  const program = programName();
  if (json) printJson(result);
  if (result.status === "DONE") {
    if (!json) {
      process.stdout.write(
        `Imported ${result.supabaseRef}.${result.backendId ? ` Backend ${result.backendId}.` : ""}\n` +
          (result.backendId ? `Keys: ${program} backend keys ${result.backendId}\n` : ""),
      );
    }
    return;
  }
  if (result.status === "PARTIAL") {
    const failed = result.steps.filter((step) => step.status === "FAILED");
    write(`\nImported ${result.supabaseRef} in part: ${plural(failed.length, "item")} failed.\n`);
    for (const step of failed) write(`${stepLine(step)}\n    Retry: ${program} import supabase retry ${result.id} ${step.key}\n`);
    throw new ReportedError(`Import ${result.id} finished in part.`);
  }
  write(`\n  ✗ Import failed: ${result.error ?? "no reason was given"}\n`);
  throw new ReportedError(`Import ${result.id} failed.`);
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                   */
/* -------------------------------------------------------------------------- */

export interface ImportSupabaseOptions {
  project: string | undefined;
  environment: string | undefined;
  url: string | undefined;
  serviceRoleKey: string | undefined;
  dbUrl: string | undefined;
  jwtSecret?: string | undefined;
  accessToken?: string | undefined;
  apply: boolean;
  name: string | undefined;
  region: string | undefined;
  tier: string | undefined;
  rewriteStorageUrls: boolean;
  envTarget: string | undefined;
  functions: string | undefined;
  json: boolean;
  cwd: string;
}

/** A missing value: asked for in a terminal, else an error naming the flag. */
async function ask(
  given: string | undefined,
  label: string,
  flag: string,
  options: { hidden?: boolean; env?: string } = {},
): Promise<string> {
  const value = given?.trim() || (options.env ? process.env[options.env]?.trim() : undefined);
  if (value) return value;
  if (!isInteractive()) {
    throw new Error(
      `${label} is required. Pass ${flag}${options.env ? ` (or set ${options.env})` : ""}.`,
    );
  }
  const answer = (await promptLine(`${label}: `, { hidden: options.hidden ?? false })).trim();
  if (!answer) throw new Error(`${label} is required.`);
  return answer;
}

async function chooseProject(given: string | undefined): Promise<string> {
  if (given?.trim()) return await resolveProjectId(given);
  if (!isInteractive()) throw new Error("A project is required. Pass --project <name|id>.");
  const projects = await listProjects();
  const picked = await select(
    "Import into which project?",
    projects.map((project) => ({ label: project.name, hint: project.teamName, value: project.id })),
    { filter: projects.length > 12 },
  );
  if (!picked) throw new Error("A project is required. Pass --project <name|id>.");
  return picked;
}

/** `--environment`: an id, `project/environment`, or a bare name inside the project. */
export async function chooseEnvironment(projectId: string, given: string | undefined): Promise<string | undefined> {
  const wanted = given?.trim();
  if (!wanted) return undefined;
  if (looksLikeId(wanted)) return wanted;
  if (wanted.includes("/")) return (await resolveEnvironment(wanted)).id;
  const tree = await getProjectTree(projectId);
  const found = (tree.environments ?? []).find((e) => e.name.toLowerCase() === wanted.toLowerCase());
  if (!found) {
    const known = (tree.environments ?? []).map((e) => e.name).join(", ");
    throw new Error(`${tree.name} has no environment called '${wanted}'.${known ? ` It has: ${known}.` : ""}`);
  }
  return found.id;
}

/** The `--apply` settings, checked before anything is created. */
interface ApplySettings {
  name: string;
  region: string;
  tier: ServiceTier;
}

async function applySettings(options: ImportSupabaseOptions): Promise<ApplySettings> {
  const name = await ask(options.name, "Backend name", "--name <name>");
  const region = await ask(options.region, "Region (e.g. af-west, eu-west)", "--region <region>");
  let tier: ServiceTier = "FREE";
  if (options.tier !== undefined) {
    try {
      tier = parseTier(options.tier, "data");
    } catch {
      throw new Error(`--tier must be one of ${tierChoices("data")}, not '${options.tier}'.`);
    }
  }
  return { name, region, tier };
}

/** Zips and uploads every function, printing a fitness note where one applies. */
async function uploadFunctions(
  dir: string,
  projectId: string,
  environmentId: string | undefined,
): Promise<SupabaseImportFunction[]> {
  const { packed, skipped } = packFunctions(dir);
  for (const name of skipped) write(`  - Skipped function ${name}\n`);
  const uploaded: SupabaseImportFunction[] = [];
  for (const fn of packed) {
    const tooBig = sizeProblem(fn.zip.length);
    if (tooBig) throw new Error(`Function ${fn.supabaseName}: ${tooBig}`);
    for (const reason of fn.fitness) {
      write(`  ! ${fn.supabaseName} ${reason}; consider a web service instead.\n`);
    }
    if (fn.name !== fn.supabaseName) write(`  ! ${fn.supabaseName} is deployed as ${fn.name} (names use lower case and dashes).\n`);
    const slot = await createCloudFunctionUpload({ projectId, environmentId, name: fn.name, sizeBytes: fn.zip.length });
    await uploadToPresigned(slot, fn.zip);
    write(`  ✓ Uploaded function ${fn.name} (${formatSize(fn.zip.length)}${fn.shared ? ", with _shared" : ""})\n`);
    uploaded.push({ name: fn.name, uploadId: slot.uploadId, entrypoint: fn.entrypoint });
  }
  return uploaded;
}

/** `naijacloud import supabase`: dry run, or with `--apply` the import itself. */
export async function importSupabase(options: ImportSupabaseOptions): Promise<void> {
  const program = programName();

  // Everything local first: the URL and the connection string cost no request.
  const { url, ref } = parseSupabaseUrl(await ask(options.url, "Supabase project URL", "--url https://<ref>.supabase.co"));
  const dbUrl = await ask(options.dbUrl, "Session pooler connection string", "--db-url <string>", {
    hidden: true,
    env: "SUPABASE_DB_URL",
  });
  checkConnectionString(dbUrl, ref);
  const serviceRoleKey = await ask(options.serviceRoleKey, "Service-role key", "--service-role-key <key>", {
    hidden: true,
    env: "SUPABASE_SERVICE_ROLE_KEY",
  });
  const functionsDir = options.functions !== undefined ? path.resolve(options.cwd, options.functions) : defaultFunctionsDir(options.cwd);
  if (options.functions !== undefined && !(fs.existsSync(functionsDir as string) && fs.statSync(functionsDir as string).isDirectory())) {
    throw new Error(`--functions ${options.functions} is not a folder.`);
  }
  const settings = options.apply ? await applySettings(options) : undefined;

  const projectId = await chooseProject(options.project);
  const environmentId = await chooseEnvironment(projectId, options.environment);
  const envTargetServiceId = options.envTarget
    ? await resolveServiceId(options.envTarget, { project: projectId, env: environmentId })
    : undefined;

  write(`Checking ${ref}.supabase.co (nothing is changed on either side)…\n`);
  // Optional: from the flag or the environment only, never prompted.
  const jwtSecret = options.jwtSecret?.trim() || process.env.SUPABASE_JWT_SECRET?.trim() || undefined;
  const accessToken = options.accessToken?.trim() || process.env.SUPABASE_ACCESS_TOKEN?.trim() || undefined;
  if (!jwtSecret) {
    write("  · No JWT secret: the new Backend gets new keys, and signed-in users sign in again. Pass --jwt-secret (or SUPABASE_JWT_SECRET) to keep them.\n");
  }
  if (!accessToken) {
    write("  · No access token: auth settings, providers, hooks, templates and Edge Functions stay on Supabase unless you bring them. Pass --access-token (or SUPABASE_ACCESS_TOKEN) to carry them.\n");
  }
  const checked = await checkSupabaseProject({
    projectId,
    environmentId,
    supabaseUrl: url,
    serviceRoleKey,
    connectionString: dbUrl,
    jwtSecret,
    accessToken,
  });

  if (checked.status === "CHECK_FAILED") {
    if (options.json) printJson(checked);
    write(`  ✗ Check failed: ${checked.error ?? "no reason was given"}\n`);
    throw new ReportedError(`Check of ${ref} failed.`);
  }

  if (!settings) {
    if (options.json) {
      printJson(checked);
    } else if (checked.report) {
      process.stdout.write(formatReport(checked.report));
    }
    write(
      `\nDry run: nothing was moved. Import ${checked.id}.\n` +
        `To import: ${program} import supabase --apply --name <name> --region <region> --project <p> …\n`,
    );
    return;
  }

  if (!options.json && checked.report) process.stdout.write(formatReport(checked.report));
  if (checked.status !== "READY") {
    throw new Error(`Import ${checked.id} is ${checked.status}, not READY, so it cannot start.`);
  }

  const functions = functionsDir ? await uploadFunctions(functionsDir, projectId, environmentId) : [];
  write(`\nImporting into ${settings.name}…\n`);
  const started = await startSupabaseImport(checked.id, {
    name: settings.name,
    region: settings.region,
    tier: settings.tier,
    rewriteStorageUrls: options.rewriteStorageUrls || undefined,
    envTargetServiceId,
    functions: functions.length > 0 ? functions : undefined,
  });
  const result = await pollImport(started, (current) => FINISHED.has(current.status), progressPrinter());
  settle(result, options.json);
}

/** `naijacloud import supabase status <importId>`. */
export async function importSupabaseStatus(importId: string, options: { json: boolean }): Promise<void> {
  const current = await getSupabaseImport(importId);
  if (options.json) {
    printJson(current);
    return;
  }
  process.stdout.write(`Import ${current.id} of ${current.supabaseRef}: ${current.status}\n`);
  if (current.error) process.stdout.write(`  ${current.error}\n`);
  if (current.report && (current.status === "READY" || current.status === "CHECKING")) {
    process.stdout.write(`\n${formatReport(current.report)}`);
  }
  if (current.steps.length > 0) {
    process.stdout.write("\n");
    for (const step of current.steps) process.stdout.write(`${stepLine(step)}\n`);
  }
  const tail = current.log.slice(-10);
  if (tail.length > 0) {
    process.stdout.write("\nLog\n");
    for (const entry of tail) process.stdout.write(`  ${entry.at}  ${entry.message}\n`);
  }
  if (current.status === "PARTIAL") {
    for (const step of current.steps.filter((s) => s.status === "FAILED")) {
      process.stdout.write(`Retry: ${programName()} import supabase retry ${current.id} ${step.key}\n`);
    }
  }
}

/** `naijacloud import supabase retry <importId> <itemKey>`. */
export async function importSupabaseRetry(importId: string, itemKey: string, options: { json: boolean }): Promise<void> {
  write(`Retrying ${itemKey}…\n`);
  const started = await retrySupabaseImportItem(importId, itemKey);
  const result = await pollImport(started, (current) => FINISHED.has(current.status), progressPrinter());
  settle(result, options.json);
}
