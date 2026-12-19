/**
 * `naijacloud backend list | create | keys | open | delete | urls | site-url`.
 *
 * A backend is a NaijaCloud database with auth, storage and keys in front of
 * it, the shape a Supabase client expects. The `/v1` routes behind these
 * commands are listed in src/api/backends.ts.
 *
 * A backend is named or referenced by id. A name is looked up in `--project`,
 * because backend names are only unique inside a project.
 */

import { spawn } from "node:child_process";
import process from "node:process";

import {
  BACKEND_TEMPLATES,
  createBackend,
  deleteBackend,
  getBackend,
  getBackendAuthUrls,
  getProjectTree,
  keysOf,
  listBackends,
  setBackendAuthUrls,
} from "../api/index.js";
import type { Backend, BackendTemplate, ServiceTier } from "../api/index.js";
import { select } from "../interactive.js";
import { formatWhen, printDetail, printJson, printTable } from "../output.js";
import type { Column } from "../output.js";
import { programName } from "../program-name.js";
import { isInteractive, promptYesNo, requireTty, write } from "../terminal.js";
import { parseTier, tierChoices, tierLabel } from "../tiers.js";
import { dashboardOrigin } from "./functions.js";
import { looksLikeId, resolveProjectId } from "./resolve.js";
import { chooseEnvironment } from "./supabase-import.js";

/** `--template`, case-insensitive. */
export function parseTemplate(raw: string | undefined): BackendTemplate {
  if (raw === undefined || raw.trim() === "") return "EMPTY";
  const wanted = raw.trim().toUpperCase();
  const found = BACKEND_TEMPLATES.find((template) => template === wanted);
  if (!found) {
    throw new Error(
      `--template must be one of ${BACKEND_TEMPLATES.map((t) => t.toLowerCase()).join(", ")}, not '${raw}'.`,
    );
  }
  return found;
}

/** The backend's page in the dashboard that goes with the configured API. */
export function backendPageUrl(backendId: string, projectId?: string): string {
  return (
    `${dashboardOrigin()}/backends/${encodeURIComponent(backendId)}` +
    (projectId ? `?p=${encodeURIComponent(projectId)}` : "")
  );
}

/** Finds a backend by id, or by name inside `--project`. */
async function resolveBackend(
  reference: string,
  project: string | undefined,
): Promise<{ backend: Backend; projectId: string | undefined }> {
  const trimmed = reference.trim();
  if (trimmed === "") throw new Error("A backend is required.");
  const projectId = project ? await resolveProjectId(project) : undefined;
  if (looksLikeId(trimmed)) return { backend: await getBackend(trimmed), projectId };
  if (!projectId) {
    throw new Error(
      `To find the backend '${trimmed}' by name, say which project it is in with --project, or use its id.`,
    );
  }
  const found = (await listBackends(projectId)).filter(
    (backend) => backend.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (found.length === 1 && found[0]) return { backend: found[0], projectId };
  if (found.length > 1) {
    throw new Error(
      `'${trimmed}' matches ${found.length} backends. Use the id:\n` +
        found.map((backend) => `  ${backend.id}  ${backend.name}`).join("\n"),
    );
  }
  throw new Error(
    `No backend called '${trimmed}' in that project. Run \`${programName()} backend list --project ${project}\` to see them.`,
  );
}

function tierText(tier: Backend["tier"]): string {
  if (!tier) return "-";
  try {
    return tierLabel(tier as ServiceTier, "data");
  } catch {
    return String(tier);
  }
}

/* -------------------------------------------------------------------------- */
/* list                                                                       */
/* -------------------------------------------------------------------------- */

export async function backendList(options: { project: string; json: boolean }): Promise<void> {
  const backends = await listBackends(await resolveProjectId(options.project));
  if (options.json) {
    printJson({ count: backends.length, backends });
    return;
  }
  const columns: Column<Backend>[] = [
    { header: "NAME", value: (b) => b.name },
    { header: "STATE", value: (b) => b.state },
    { header: "TEMPLATE", value: (b) => String(b.template) },
    { header: "REGION", value: (b) => b.region ?? "-" },
    { header: "SIZE", value: (b) => tierText(b.tier) },
    { header: "CREATED", value: (b) => formatWhen(b.createdAt) },
    { header: "URL", value: (b) => b.url },
    { header: "ID", value: (b) => b.id },
  ];
  printTable(
    backends,
    columns,
    `No backends in ${options.project} yet. Create one:\n` +
      `  ${programName()} backend create --project ${options.project} --name api --region af-west`,
  );
}

/* -------------------------------------------------------------------------- */
/* create                                                                     */
/* -------------------------------------------------------------------------- */

export interface BackendCreateOptions {
  project: string;
  environment: string | undefined;
  name: string | undefined;
  region: string | undefined;
  tier: string | undefined;
  template: string | undefined;
  json: boolean;
}

export async function backendCreate(options: BackendCreateOptions): Promise<void> {
  // Local checks first: a typo costs nothing.
  if (!options.name?.trim()) throw new Error("--name is required.");
  let tier: ServiceTier | undefined;
  if (options.tier !== undefined) {
    try {
      tier = parseTier(options.tier, "data");
    } catch {
      throw new Error(`--tier must be one of ${tierChoices("data")}, not '${options.tier}'.`);
    }
  }
  const template = parseTemplate(options.template);

  const projectId = await resolveProjectId(options.project);
  let environmentId = await chooseEnvironment(projectId, options.environment);
  if (!environmentId) {
    const environments = (await getProjectTree(projectId)).environments ?? [];
    if (environments.length === 1 && environments[0]) {
      environmentId = environments[0].id;
    } else if (isInteractive()) {
      environmentId =
        (await select(
          "Which environment?",
          environments.map((environment) => ({ label: environment.name, value: environment.id })),
        )) ?? undefined;
    }
    if (!environmentId) throw new Error("--environment is required: the project has several environments.");
  }

  const backend = await createBackend({
    projectId,
    environmentId,
    name: options.name.trim(),
    region: options.region?.trim() || undefined,
    tier,
    template,
  });
  if (options.json) {
    printJson(backend);
    return;
  }
  process.stdout.write(`Created backend ${backend.name} (${backend.state}).\n  ${backend.url}\n`);
  write(`\n  Keys: ${programName()} backend keys ${backend.id}\n`);
}

/* -------------------------------------------------------------------------- */
/* keys                                                                       */
/* -------------------------------------------------------------------------- */

export async function backendKeys(
  reference: string,
  options: { project: string | undefined; showSecret: boolean; json: boolean },
): Promise<void> {
  const { backend } = await resolveBackend(reference, options.project);
  // The keys come with the backend; the service-role key only for an admin.
  const keys = keysOf(backend);
  if (options.json) {
    write("The service-role key bypasses row-level security: keep it server-side and out of git.\n");
    printJson(keys);
    return;
  }
  const entries: [string, string | null][] = [
    ["URL", keys.url],
    ["Anon key", keys.anonKey],
  ];
  if (options.showSecret) entries.push(["Service-role key", keys.serviceRoleKey ?? "(admins only)"]);
  if (keys.keysRotatedAt) entries.push(["Rotated", formatWhen(keys.keysRotatedAt)]);
  printDetail(entries);
  if (keys.serviceRoleKey === null) {
    write("\nOnly a workspace admin can read the service-role key.\n");
  } else if (options.showSecret) {
    write("\nThe service-role key is secret: it bypasses row-level security. Keep it server-side and out of git.\n");
  } else {
    write(`\nThe service-role key is hidden. It is secret; print it with --show-secret.\n`);
  }
}

/* -------------------------------------------------------------------------- */
/* open                                                                       */
/* -------------------------------------------------------------------------- */

/** Opens `url` in the default browser; false when there is none to open. */
function openInBrowser(url: string): boolean {
  if (process.stdout.isTTY !== true || process.env["CI"]) return false;
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function backendOpen(
  reference: string,
  options: { project: string | undefined; json: boolean },
): Promise<void> {
  const { backend, projectId } = await resolveBackend(reference, options.project);
  const url = backendPageUrl(backend.id, projectId);
  if (options.json) {
    printJson({ id: backend.id, name: backend.name, dashboardUrl: url });
    return;
  }
  if (openInBrowser(url)) write(`Opening ${backend.name} in your browser.\n`);
  process.stdout.write(`${url}\n`);
}

/* -------------------------------------------------------------------------- */
/* delete                                                                     */
/* -------------------------------------------------------------------------- */

export async function backendDelete(
  reference: string,
  options: { project: string | undefined; yes: boolean; deleteDatabase: boolean; json: boolean },
): Promise<void> {
  const program = programName();
  if (!options.yes) {
    requireTty(`Deleting backend ${reference}`, [
      `${program} backend delete ${reference}${options.project ? ` --project ${options.project}` : ""} --yes`,
    ]);
  }
  const { backend } = await resolveBackend(reference, options.project);
  if (!options.yes) {
    const confirmed = await promptYesNo(
      `Delete backend ${backend.name}? Its URL and keys stop working at once` +
        (options.deleteDatabase ? ", and its database and all its data are deleted with it." : "; its database is kept."),
      false,
    );
    if (!confirmed) {
      write(`${backend.name} was not deleted.\n`);
      return;
    }
  }
  await deleteBackend(backend.id, options.deleteDatabase);
  if (options.json) {
    printJson({ deleted: true, id: backend.id, name: backend.name, databaseDeleted: options.deleteDatabase });
    return;
  }
  process.stdout.write(
    `Deleted backend ${backend.name}.${options.deleteDatabase ? " Its database was deleted too." : " Its database was kept."}\n`,
  );
}

/* -------------------------------------------------------------------------- */
/* urls / site-url (TGL-3607)                                                 */
/* -------------------------------------------------------------------------- */

export interface BackendUrlsOptions {
  project: string | undefined;
  siteUrl: string | undefined;
  /** Replaces the whole list: comma-separated, "" empties it. */
  redirectUrls: string | undefined;
  addRedirectUrl: string | undefined;
  removeRedirectUrl: string | undefined;
  json: boolean;
}

/** `--redirect-urls a,b`: URLs never contain a comma (the API refuses them). */
export function parseUrlList(raw: string): string[] {
  return [...new Set(raw.split(",").map((url) => url.trim()).filter(Boolean))];
}

/**
 * Shows a backend's Site URL and redirect URLs, or changes them. With
 * --add-redirect-url / --remove-redirect-url the current list is read first
 * and sent back whole, as the API takes it.
 */
export async function backendUrls(reference: string, options: BackendUrlsOptions): Promise<void> {
  const editsList =
    options.redirectUrls !== undefined ||
    options.addRedirectUrl !== undefined ||
    options.removeRedirectUrl !== undefined;
  if (options.redirectUrls !== undefined && (options.addRedirectUrl !== undefined || options.removeRedirectUrl !== undefined)) {
    throw new Error("Use --redirect-urls to replace the list, or --add-redirect-url / --remove-redirect-url to edit it, not both.");
  }
  if (options.siteUrl !== undefined && options.siteUrl.trim() === "") {
    throw new Error("--site-url needs a URL, like https://myapp.com.");
  }
  const { backend } = await resolveBackend(reference, options.project);
  const current = await getBackendAuthUrls(backend.id);
  let result = current;
  if (options.siteUrl !== undefined || editsList) {
    let list: string[] | undefined;
    if (options.redirectUrls !== undefined) list = parseUrlList(options.redirectUrls);
    else if (editsList) {
      list = [...current.redirectAllowList];
      const add = options.addRedirectUrl?.trim();
      const remove = options.removeRedirectUrl?.trim();
      if (remove) {
        if (!list.includes(remove)) {
          throw new Error(`${remove} is not one of ${backend.name}'s redirect URLs.`);
        }
        list = list.filter((url) => url !== remove);
      }
      if (add && !list.includes(add)) list.push(add);
    }
    result = await setBackendAuthUrls(backend.id, {
      siteUrl: options.siteUrl?.trim(),
      redirectAllowList: list,
    });
  }
  if (options.json) {
    printJson({ id: backend.id, name: backend.name, ...result });
    return;
  }
  printDetail([
    ["Site URL", result.siteUrl || "-"],
    ["Redirect URLs", result.redirectAllowList.length ? result.redirectAllowList.join(", ") : "(none)"],
  ]);
  if (result !== current) {
    write(`\nSaved. ${backend.name}'s sign-in restarts with these URLs.\n`);
  }
}
