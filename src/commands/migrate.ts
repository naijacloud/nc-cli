/**
 * Schema migrations for a Postgres database (TGL-1527): `njc db migrate`,
 * `njc db migrations`, and the MCP tools run_migrations and list_migrations.
 *
 * There is no migrations route on the platform. Everything here goes through
 * the database console's `POST /v1/services/{id}/database/query`, which runs
 * the whole statement string with `psql -v ON_ERROR_STOP=1 -c` as the
 * database's own user. That is enough to do this properly:
 *
 *  - **Atomic.** All pending files are sent as ONE request wrapped in
 *    `BEGIN; … COMMIT;`. On the first error psql stops, the transaction is
 *    aborted, and the connection closes, so nothing of the batch is kept: not
 *    the earlier files, not their rows in the tracking table.
 *  - **Which file failed.** Before each file the batch raises a WARNING naming
 *    it. psql writes warnings to stderr in order and the console returns
 *    stderr as the error, so the last marker before the ERROR is the file.
 *  - **Tracking.** `public._naijacloud_migrations (name, checksum, applied_at)`,
 *    created if missing inside the same transaction. A file already recorded
 *    with the same checksum is skipped; one recorded with a different checksum
 *    stops the run before anything is sent, because an applied migration that
 *    was edited afterwards is how two databases drift apart.
 *
 * What the route imposes, and so this does too:
 *  - one request is at most 100,000 characters (the body's MaxLength);
 *    `split` opts into several transactions of whole files instead;
 *  - each request runs under a 15 s statement timeout and a 20 s ceiling;
 *  - Postgres only (MySQL commits every DDL statement on its own, so a batch
 *    could never be atomic there);
 *  - statements that cannot run in a transaction (CREATE INDEX CONCURRENTLY,
 *    VACUUM, ALTER SYSTEM) fail, and psql backslash commands are not
 *    understood (it is `psql -c`, not a script).
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import { getService, NaijaCloudError, runDatabaseQuery } from "../api/index.js";
import { getBackend } from "../api/backends.js";
import { formatWhen, printJson, printTable } from "../output.js";
import { programName } from "../program-name.js";
import { isInteractive, promptYesNo, write } from "../terminal.js";
import { requireService } from "./resolve.js";
import { transactionControl } from "./sql-guard.js";

/** The tracking table. Schema-qualified everywhere: a migration may change search_path. */
export const MIGRATIONS_TABLE = "public._naijacloud_migrations";

/** The console route's body limit (V1DatabaseQueryBody.statement @MaxLength). */
export const MAX_REQUEST_CHARS = 100_000;

const MARKER = "naijacloud-migration:";

/** A file name that is safe to quote into SQL without any escaping question. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export interface MigrationFile {
  name: string;
  sql: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
  appliedAt: string;
}

export interface MigrationPlan {
  /** Files to run, in the order given. */
  pending: MigrationFile[];
  /** Already applied with the same checksum. */
  skipped: string[];
  /** Already applied, but the file has changed since. Blocks a run. */
  changed: { name: string; appliedChecksum: string; fileChecksum: string }[];
  /** Recorded in the database but not among the files given. */
  appliedNotInFiles: string[];
}

export interface MigrationRunResult {
  serviceId: string;
  dryRun: boolean;
  /** Applied by this run (empty for a dry run or a failure). */
  applied: string[];
  /** What would run (dry run), or what was left unapplied after a failure. */
  pending: string[];
  skipped: string[];
  appliedNotInFiles: string[];
  /** How many transactions it took (or would take). 1 unless split. */
  transactions: number;
  failed: { file: string | null; error: string } | null;
}

/* -------------------------------------------------------------------------- */
/* Files                                                                      */
/* -------------------------------------------------------------------------- */

/** SHA-256 of the file, with CRLF read as LF so a Windows checkout matches. */
export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** Checks names and contents before anything is sent. Throws on the first problem. */
export function validateFiles(files: readonly MigrationFile[]): void {
  if (files.length === 0) throw new Error("No migration files were given.");
  const seen = new Set<string>();
  for (const file of files) {
    if (!NAME.test(file.name)) {
      throw new Error(
        `Migration name "${file.name}" is not allowed: use letters, digits, '.', '_' and '-' ` +
          "(e.g. 20260101120000_create_todos.sql), at most 255 characters.",
      );
    }
    if (seen.has(file.name)) throw new Error(`Migration "${file.name}" is listed twice.`);
    seen.add(file.name);
    if (file.sql.trim() === "") throw new Error(`Migration "${file.name}" is empty.`);
    const control = transactionControl(file.sql);
    if (control.length > 0) {
      throw new Error(
        `Migration "${file.name}" controls the transaction itself: ${control.join(", ")}. ` +
          "Every pending file already runs inside one transaction, so a failure applies none of " +
          "them; a COMMIT or BEGIN inside a file would break that. Remove those statements.",
      );
    }
  }
}

/**
 * The `.sql` files of a directory, in name order (byte order, the order
 * timestamped names sort in). Subdirectories are ignored.
 */
export function readMigrationDir(dir: string): MigrationFile[] {
  const root = resolve(process.cwd(), dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`${dir} is not a directory.`);
  }
  const names = readdirSync(root)
    .filter((name) => name.toLowerCase().endsWith(".sql") && statSync(join(root, name)).isFile())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (names.length === 0) throw new Error(`${dir} has no .sql files.`);
  return names.map((name) => ({ name, sql: readFileSync(join(root, name), "utf8") }));
}

/** Where `db migrate` looks when no directory is given. */
export const DEFAULT_DIRS = ["naijacloud/migrations", "supabase/migrations", "migrations"];

export function defaultMigrationDir(cwd: string = process.cwd()): string {
  const found = DEFAULT_DIRS.find((dir) => existsSync(join(cwd, dir)));
  if (!found) {
    throw new Error(
      `No migrations directory here (looked for ${DEFAULT_DIRS.join(", ")}). ` +
        `Pass one: ${programName()} db migrate <dir>`,
    );
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/* Target                                                                     */
/* -------------------------------------------------------------------------- */

/** The Postgres service to migrate: a service id, or a backend's database. */
export async function migrationTarget(ref: { serviceId?: string | undefined; backendId?: string | undefined }): Promise<string> {
  if (!ref.serviceId && !ref.backendId) throw new Error("Provide serviceId (a Postgres service) or backendId.");
  if (ref.serviceId && ref.backendId) throw new Error("Provide only one of serviceId or backendId.");
  const serviceId = ref.serviceId ?? (await getBackend(ref.backendId as string)).databaseId;
  const service = await getService(serviceId);
  if (service.type.toUpperCase() !== "POSTGRES") {
    throw new Error(
      `${service.name} is ${service.type}. Migrations run on Postgres only: a batch of files can ` +
        "only be all-or-nothing where DDL is transactional.",
    );
  }
  return serviceId;
}

/* -------------------------------------------------------------------------- */
/* Reading what is applied                                                    */
/* -------------------------------------------------------------------------- */

export async function listApplied(serviceId: string): Promise<{ tableExists: boolean; applied: AppliedMigration[] }> {
  const probe = await runDatabaseQuery(
    serviceId,
    `SELECT to_regclass('${MIGRATIONS_TABLE}') IS NOT NULL AS present`,
  );
  const present = probe.rows[0]?.[0];
  if (present !== "true" && present !== "t") return { tableExists: false, applied: [] };

  const result = await runDatabaseQuery(
    serviceId,
    `SELECT name, checksum, to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS applied_at ` +
      `FROM ${MIGRATIONS_TABLE} ORDER BY applied_at, name`,
    10_000,
  );
  if (result.truncated) throw new Error("More than 10,000 migrations are recorded; this tool reads at most 10,000.");
  const at = (column: string): number => result.columns.indexOf(column);
  return {
    tableExists: true,
    applied: result.rows.map((row) => ({
      name: row[at("name")] ?? "",
      checksum: row[at("checksum")] ?? "",
      appliedAt: row[at("applied_at")] ?? "",
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

export function planMigrations(files: readonly MigrationFile[], applied: readonly AppliedMigration[]): MigrationPlan {
  const byName = new Map(applied.map((row) => [row.name, row]));
  const given = new Set(files.map((file) => file.name));
  const plan: MigrationPlan = { pending: [], skipped: [], changed: [], appliedNotInFiles: [] };
  for (const file of files) {
    const row = byName.get(file.name);
    const checksum = checksumOf(file.sql);
    if (!row) plan.pending.push(file);
    else if (row.checksum === checksum) plan.skipped.push(file.name);
    else plan.changed.push({ name: file.name, appliedChecksum: row.checksum, fileChecksum: checksum });
  }
  plan.appliedNotInFiles = applied.map((row) => row.name).filter((name) => !given.has(name));
  return plan;
}

/* -------------------------------------------------------------------------- */
/* The batch                                                                  */
/* -------------------------------------------------------------------------- */

const HEADER = `BEGIN;
CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
  name text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $nc$BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ${MIGRATIONS_TABLE} FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ${MIGRATIONS_TABLE} FROM authenticated;
  END IF;
END$nc$;
`;

const FOOTER = "COMMIT;\n";

function fileBlock(file: MigrationFile): string {
  // NAME admits no quote, backslash or '$', so the name is safe in both literals.
  return (
    `DO $nc$BEGIN RAISE WARNING '${MARKER} %', '${file.name}'; END$nc$;\n` +
    `${file.sql}\n;\n` +
    `INSERT INTO ${MIGRATIONS_TABLE} (name, checksum) VALUES ('${file.name}', '${checksumOf(file.sql)}');\n`
  );
}

/** One request: every file, inside one transaction. */
export function buildBatch(files: readonly MigrationFile[]): string {
  return HEADER + files.map(fileBlock).join("") + FOOTER;
}

/**
 * Groups files into batches that each fit one request, in order. Without
 * `split`, everything must fit one batch. A single file too large for a
 * request on its own cannot be sent at all.
 */
export function batchesFor(files: readonly MigrationFile[], split: boolean): MigrationFile[][] {
  const overhead = HEADER.length + FOOTER.length;
  const groups: MigrationFile[][] = [];
  let current: MigrationFile[] = [];
  let size = overhead;
  for (const file of files) {
    const block = fileBlock(file).length;
    if (overhead + block > MAX_REQUEST_CHARS) {
      throw new Error(
        `Migration "${file.name}" is ${file.sql.length.toLocaleString("en")} characters; one request takes at ` +
          `most ${MAX_REQUEST_CHARS.toLocaleString("en")} including the runner's own statements. Split the file.`,
      );
    }
    if (size + block > MAX_REQUEST_CHARS && current.length > 0) {
      groups.push(current);
      current = [];
      size = overhead;
    }
    current.push(file);
    size += block;
  }
  if (current.length > 0) groups.push(current);
  if (groups.length > 1 && !split) {
    throw new Error(
      `The ${files.length} pending migrations come to more than ${MAX_REQUEST_CHARS.toLocaleString("en")} characters, ` +
        "the most one request can carry, so they cannot run as one transaction. Apply fewer files at a time, " +
        `or allow splitting (split: true / --split): ${groups.length} transactions of whole files, in order, ` +
        "stopping at the first failure. A failure then keeps the batches before it.",
    );
  }
  return groups;
}

/** Reads the failing file and the database's own error out of the console's error text. */
export function parseFailure(message: string, batch: readonly MigrationFile[]): { file: string | null; error: string } {
  const lines = message.split("\n");
  let file: string | null = null;
  const kept: string[] = [];
  for (const line of lines) {
    const at = line.indexOf(MARKER);
    // CREATE TABLE IF NOT EXISTS says so on every run after the first.
    if (line.includes("_naijacloud_migrations\" already exists, skipping")) continue;
    if (at !== -1) {
      const name = line.slice(at + MARKER.length).trim();
      if (batch.some((f) => f.name === name)) file = name;
      continue;
    }
    kept.push(line);
  }
  // Statement tags (BEGIN, CREATE TABLE, …) are stdout and never reach here,
  // but other warnings can: keep them, they are often the explanation.
  const error = kept.join("\n").trim() || "the migration failed";
  return { file, error };
}

/* -------------------------------------------------------------------------- */
/* Running                                                                    */
/* -------------------------------------------------------------------------- */

export interface RunOptions {
  dryRun: boolean;
  /** Allow more than one transaction when the files do not fit one request. */
  split: boolean;
  /** Called with the plan before anything is applied; return false to stop. */
  confirm?: (plan: MigrationPlan) => Promise<boolean>;
}

/** Thrown when the run is refused before anything was sent. */
export class MigrationRefused extends Error {}

export async function runMigrations(
  serviceId: string,
  files: readonly MigrationFile[],
  options: RunOptions,
): Promise<MigrationRunResult & { cancelled?: boolean }> {
  validateFiles(files);
  const { applied } = await listApplied(serviceId);
  const plan = planMigrations(files, applied);

  if (plan.changed.length > 0) {
    throw new MigrationRefused(
      `Refusing to run: ${plan.changed.length === 1 ? "this migration was" : "these migrations were"} applied and ` +
        `then edited: ${plan.changed.map((c) => c.name).join(", ")}. An applied migration must not change, or this ` +
        "database and a fresh one built from the files stop matching. Put the change in a new migration file, " +
        "or restore the file to what was applied.",
    );
  }

  const groups = batchesFor(plan.pending, options.split);
  const base: MigrationRunResult = {
    serviceId,
    dryRun: options.dryRun,
    applied: [],
    pending: plan.pending.map((f) => f.name),
    skipped: plan.skipped,
    appliedNotInFiles: plan.appliedNotInFiles,
    transactions: groups.length,
    failed: null,
  };

  if (options.dryRun || plan.pending.length === 0) return base;
  if (options.confirm && !(await options.confirm(plan))) return { ...base, cancelled: true };

  const done: string[] = [];
  for (const group of groups) {
    try {
      await runDatabaseQuery(serviceId, buildBatch(group));
    } catch (error) {
      const message = error instanceof NaijaCloudError || error instanceof Error ? error.message : String(error);
      const failure = parseFailure(message, group);
      return {
        ...base,
        applied: done,
        pending: base.pending.filter((name) => !done.includes(name)),
        failed: {
          file: failure.file,
          error:
            failure.error +
            (failure.file === null && group.length > 1
              ? `\n(The failing file could not be identified: one of ${group.map((f) => f.name).join(", ")}.)`
              : ""),
        },
      };
    }
    done.push(...group.map((f) => f.name));
  }
  return { ...base, applied: done, pending: [] };
}

/* -------------------------------------------------------------------------- */
/* CLI: db migrate / db migrations                                            */
/* -------------------------------------------------------------------------- */

export interface MigrateCliOptions {
  service: string | undefined;
  json: boolean;
  yes: boolean;
  dryRun: boolean;
  split: boolean;
}

async function cliTarget(options: MigrateCliOptions, what: string): Promise<string> {
  const serviceId = await requireService(
    options.service,
    process.cwd(),
    what,
    "db migrate [dir] --service <name|id>",
  );
  return await migrationTarget({ serviceId });
}

export async function dbMigrate(dir: string | undefined, options: MigrateCliOptions): Promise<void> {
  const files = readMigrationDir(dir ?? defaultMigrationDir());
  const serviceId = await cliTarget(options, "Running migrations");

  const result = await runMigrations(serviceId, files, {
    dryRun: options.dryRun,
    split: options.split,
    confirm: async (plan) => {
      if (options.yes || !isInteractive()) return true;
      write(`\n${plan.pending.length} migration${plan.pending.length === 1 ? "" : "s"} to apply, in one transaction:\n`);
      for (const file of plan.pending) write(`  ${file.name}\n`);
      return await promptYesNo("Apply them?", true);
    },
  });

  if (options.json) {
    printJson(result);
  } else if (result.cancelled) {
    write("Not applied.\n");
  } else if (result.dryRun) {
    write(
      result.pending.length === 0
        ? `Nothing to apply; ${result.skipped.length} already applied.\n`
        : `Would apply ${result.pending.length} (${result.skipped.length} already applied):\n` +
            result.pending.map((name) => `  ${name}\n`).join(""),
    );
  } else if (result.failed) {
    write(
      `Failed${result.failed.file ? ` in ${result.failed.file}` : ""}. ` +
        (result.applied.length > 0
          ? `Applied before it: ${result.applied.join(", ")}. `
          : "Nothing was applied: the whole batch was rolled back. ") +
        `\n\n${result.failed.error}\n`,
    );
  } else {
    write(
      result.applied.length === 0
        ? `Nothing to apply; ${result.skipped.length} already applied.\n`
        : `Applied ${result.applied.length}: ${result.applied.join(", ")}` +
            (result.skipped.length ? ` (${result.skipped.length} already applied)` : "") +
            ".\n",
    );
  }
  if (result.appliedNotInFiles.length > 0 && !options.json) {
    write(`Recorded in the database but not in ${dir ?? "the directory"}: ${result.appliedNotInFiles.join(", ")}\n`);
  }
  if (result.failed) process.exitCode = 1;
}

export async function dbMigrations(dir: string | undefined, options: MigrateCliOptions): Promise<void> {
  const serviceId = await cliTarget(options, "Listing migrations");
  const { tableExists, applied } = await listApplied(serviceId);
  const directory = dir ?? DEFAULT_DIRS.find((d) => existsSync(join(process.cwd(), d)));
  const files = directory ? readMigrationDir(directory) : [];
  const plan = planMigrations(files, applied);
  const changed = new Set(plan.changed.map((c) => c.name));
  const appliedNames = new Set(applied.map((row) => row.name));

  const rows = [
    ...applied.map((row) => ({
      name: row.name,
      status: changed.has(row.name) ? "applied, file changed" : files.length && !files.some((f) => f.name === row.name) ? "applied, no file" : "applied",
      appliedAt: row.appliedAt,
    })),
    ...files.filter((f) => !appliedNames.has(f.name)).map((f) => ({ name: f.name, status: "pending", appliedAt: "" })),
  ];

  if (options.json) {
    printJson({ serviceId, tableExists, directory: directory ?? null, migrations: rows });
    return;
  }
  printTable(
    rows,
    [
      { header: "MIGRATION", value: (r) => r.name },
      { header: "STATUS", value: (r) => r.status },
      { header: "APPLIED", value: (r) => (r.appliedAt ? formatWhen(r.appliedAt) : "") },
    ],
    tableExists ? "No migrations." : `No migrations applied yet (${MIGRATIONS_TABLE} does not exist).`,
  );
}
