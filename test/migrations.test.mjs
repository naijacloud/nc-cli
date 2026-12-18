// `db migrate`, `init --cursor`, the run_migrations / list_migrations MCP
// tools and the X-NC-Client header (TGL-1527), against a stubbed API shaped
// like the control plane's `POST /v1/services/{id}/database/query`.
//
// The stub answers the batch the way the console does: psql's stderr (with
// the runner's WARNING markers) comes back as a 400's message.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { fail, run as stubbedRun, v1Service } from "./rest-stub.mjs";

async function run(routes, fn) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return await stubbedRun(routes, fn);
}

const SERVICE = "11111111-1111-4111-8111-111111111111";
const BACKEND = "22222222-2222-4222-8222-222222222222";

const ENV_ROUTE = ["GET", /^\/environments\//, { id: "env-1", projectId: "p1", name: "production", isPreview: false }];
const result = (overrides = {}) => ({
  engine: "POSTGRES",
  columns: [],
  rows: [],
  rowCount: 0,
  truncated: false,
  message: "COMMIT",
  notices: [],
  executionMs: 3,
  ...overrides,
});

const F1 = { name: "001_todos.sql", sql: "create table todos(id serial primary key);" };
const F2 = { name: "002_done.sql", sql: "alter table todos add column done boolean;" };

/**
 * A database whose tracking table holds `applied` ({ name, checksum }), and
 * which answers the migration batch with `onBatch(statement)`.
 */
function db(applied, onBatch = () => result()) {
  return [
    ["GET", /^\/services\//, v1Service({ type: "POSTGRES", name: "shop-db" })],
    ENV_ROUTE,
    ["GET", /^\/backends\//, { id: BACKEND, databaseId: SERVICE }],
    [
      "POST",
      /\/database\/query$/,
      ({ body }) => {
        if (body.statement.startsWith("SELECT to_regclass")) {
          return result({ columns: ["present"], rows: [[applied === null ? "false" : "true"]], rowCount: 1, message: null });
        }
        if (body.statement.startsWith("SELECT name, checksum")) {
          return result({
            columns: ["name", "checksum", "applied_at"],
            rows: (applied ?? []).map((a) => [a.name, a.checksum, "2026-12-01T10:00:00.000Z"]),
            rowCount: (applied ?? []).length,
            message: null,
          });
        }
        return onBatch(body.statement);
      },
    ],
  ];
}

const batches = (sent) => sent.filter((r) => r.method === "POST" && r.body.statement.startsWith("BEGIN"));

test("pending files go in one request, wrapped in BEGIN…COMMIT, with tracking rows", async () => {
  const m = await import("../build/commands/migrate.js");
  let outcome;
  const { sent, error } = await run(db(null), async () => {
    outcome = await m.runMigrations(SERVICE, [F1, F2], { dryRun: false, split: false });
  });
  assert.equal(error, undefined, error?.stack);
  assert.deepEqual(outcome.applied, ["001_todos.sql", "002_done.sql"]);
  const [batch] = batches(sent);
  assert.equal(batches(sent).length, 1);
  const sql = batch.body.statement;
  assert.match(sql, /^BEGIN;\nCREATE TABLE IF NOT EXISTS public\._naijacloud_migrations/);
  assert.match(sql, /COMMIT;\n$/);
  assert.ok(sql.indexOf(F1.sql) < sql.indexOf(F2.sql), "files run in the order given");
  assert.match(sql, new RegExp(`VALUES \\('001_todos.sql', '${m.checksumOf(F1.sql)}'\\)`));
  assert.match(sql, /RAISE WARNING 'naijacloud-migration: %', '002_done.sql'/);
  // The batch must not look row-returning, or the console would wrap it in a SELECT.
  assert.doesNotMatch(sql, /^(select|with|table|values)\b/i);
});

test("applied files are skipped; a dry run sends no batch", async () => {
  const m = await import("../build/commands/migrate.js");
  let outcome;
  const { sent } = await run(db([{ name: F1.name, checksum: m.checksumOf(F1.sql) }]), async () => {
    outcome = await m.runMigrations(SERVICE, [F1, F2], { dryRun: true, split: false });
  });
  assert.deepEqual(outcome.skipped, ["001_todos.sql"]);
  assert.deepEqual(outcome.pending, ["002_done.sql"]);
  assert.equal(outcome.dryRun, true);
  assert.equal(batches(sent).length, 0);
});

test("a changed applied file refuses the run before anything is sent", async () => {
  const m = await import("../build/commands/migrate.js");
  const { sent, error } = await run(db([{ name: F1.name, checksum: "0".repeat(64) }]), async () => {
    await m.runMigrations(SERVICE, [F1, F2], { dryRun: false, split: false });
  });
  assert.match(error?.message ?? "", /applied and then edited: 001_todos\.sql/);
  assert.equal(batches(sent).length, 0);
});

test("CRLF line endings do not count as a change", async () => {
  const m = await import("../build/commands/migrate.js");
  assert.equal(m.checksumOf("a;\r\nb;\r\n"), m.checksumOf("a;\nb;\n"));
});

test("a failure names the file from the last marker and keeps the database's error", async () => {
  const m = await import("../build/commands/migrate.js");
  const stderr =
    "WARNING:  naijacloud-migration: 001_todos.sql\n" +
    'NOTICE:  relation "_naijacloud_migrations" already exists, skipping\n' +
    "WARNING:  naijacloud-migration: 002_done.sql\n" +
    'ERROR:  relation "todos" does not exist';
  let outcome;
  await run(db(null, () => fail(400, "BAD_REQUEST", stderr)), async () => {
    outcome = await m.runMigrations(SERVICE, [F1, F2], { dryRun: false, split: false });
  });
  assert.deepEqual(outcome.applied, []);
  assert.deepEqual(outcome.pending, ["001_todos.sql", "002_done.sql"]);
  assert.equal(outcome.failed.file, "002_done.sql");
  assert.match(outcome.failed.error, /^ERROR: {2}relation "todos" does not exist/);
  assert.doesNotMatch(outcome.failed.error, /naijacloud-migration|already exists, skipping/);
});

test("files that control the transaction, bad names and duplicates are refused", async () => {
  const m = await import("../build/commands/migrate.js");
  assert.throws(() => m.validateFiles([{ name: "a.sql", sql: "begin; create table t(); commit;" }]), /controls the transaction itself: BEGIN \(statement 1\), COMMIT \(statement 3\)/);
  assert.throws(() => m.validateFiles([{ name: "a'; drop.sql", sql: "select 1" }]), /is not allowed/);
  assert.throws(() => m.validateFiles([F1, F1]), /listed twice/);
  // BEGIN inside a function body, a DO block, a savepoint rollback and BEGIN ATOMIC … END are fine.
  m.validateFiles([
    {
      name: "fn.sql",
      sql:
        "create function f() returns int language plpgsql as $$ begin return 1; end $$;\n" +
        "do $$ begin perform 1; end $$;\n" +
        "savepoint s; rollback to savepoint s;\n" +
        "create function g() returns int language sql begin atomic select 1; end;",
    },
  ]);
});

test("over the request limit: refused unless split, then whole files per transaction", async () => {
  const m = await import("../build/commands/migrate.js");
  const big = [0, 1, 2].map((i) => ({ name: `00${i}_big.sql`, sql: `create table b${i}(id int); -- ${"x".repeat(45_000)}` }));
  assert.throws(() => m.batchesFor(big, false), /more than 100,000 characters/);
  const groups = m.batchesFor(big, true);
  assert.deepEqual(groups.map((g) => g.map((f) => f.name)), [["000_big.sql", "001_big.sql"], ["002_big.sql"]]);
  for (const group of groups) assert.ok(m.buildBatch(group).length <= m.MAX_REQUEST_CHARS);
  assert.throws(
    () => m.batchesFor([{ name: "huge.sql", sql: "x".repeat(100_000) }], true),
    /Split the file/,
  );
});

test("a directory is read in name order, .sql files only", async () => {
  const m = await import("../build/commands/migrate.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-mig-"));
  fs.writeFileSync(path.join(dir, "20260102_b.sql"), "select 2;");
  fs.writeFileSync(path.join(dir, "20260101_a.sql"), "select 1;");
  fs.writeFileSync(path.join(dir, "README.md"), "no");
  assert.deepEqual(m.readMigrationDir(dir).map((f) => f.name), ["20260101_a.sql", "20260102_b.sql"]);
});

test("only Postgres can be migrated", async () => {
  const m = await import("../build/commands/migrate.js");
  const { error } = await run([["GET", /^\/services\//, v1Service({ type: "MYSQL", name: "legacy" })], ENV_ROUTE], async () => {
    await m.migrationTarget({ serviceId: SERVICE });
  });
  assert.match(error?.message ?? "", /Postgres only/);
});

/* -------------------------------------------------------------------------- */
/* MCP                                                                        */
/* -------------------------------------------------------------------------- */

async function callTool(routes, name, args, options = {}) {
  let outcome;
  const result = await run(routes, async () => {
    const { createServer } = await import("../build/mcp/server.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer(options).connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    outcome = await client.callTool({ name, arguments: args });
    await client.close();
  });
  assert.equal(result.error, undefined);
  return { result: outcome, sent: result.sent };
}

test("MCP run_migrations applies through a backend's database", async () => {
  const { result, sent } = await callTool(db(null), "run_migrations", { backendId: BACKEND, files: [F1, F2] });
  assert.notEqual(result.isError, true, result.content[0].text);
  const body = JSON.parse(result.content[0].text);
  assert.deepEqual(body.applied, ["001_todos.sql", "002_done.sql"]);
  assert.equal(body.serviceId, SERVICE);
  assert.ok(sent.some((r) => r.path === `/backends/${BACKEND}`));
  assert.equal(batches(sent).length, 1);
});

test("MCP run_migrations reports a failure as an error result", async () => {
  const { result } = await callTool(
    db(null, () => fail(400, "BAD_REQUEST", "WARNING:  naijacloud-migration: 001_todos.sql\nERROR:  syntax error")),
    "run_migrations",
    { serviceId: SERVICE, files: [F1] },
  );
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).failed.file, "001_todos.sql");
});

test("MCP list_migrations shows applied and pending, and changes nothing", async () => {
  const m = await import("../build/commands/migrate.js");
  const { result, sent } = await callTool(
    db([{ name: F1.name, checksum: m.checksumOf(F1.sql) }]),
    "list_migrations",
    { serviceId: SERVICE, files: [F1, F2] },
  );
  const body = JSON.parse(result.content[0].text);
  assert.deepEqual(body.applied.map((a) => a.name), ["001_todos.sql"]);
  assert.deepEqual(body.pending, ["002_done.sql"]);
  assert.equal(batches(sent).length, 0);
});

test("the hosted server does not offer a local directory", async () => {
  const { createServer } = await import("../build/mcp/server.js");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ remote: true }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  await client.close();
  const tool = tools.find((t) => t.name === "run_migrations");
  assert.ok(tool);
  assert.equal(tool.inputSchema.properties.directory, undefined);
  assert.ok(tool.inputSchema.properties.files);
});

/* -------------------------------------------------------------------------- */
/* X-NC-Client                                                                */
/* -------------------------------------------------------------------------- */

test("requests carry X-NC-Client, njc-cli by default and njc-mcp once the MCP server sets it", async () => {
  const transport = await import("../build/api/transport.js");
  const { sent } = await run(db([]), async () => {
    const m = await import("../build/commands/migrate.js");
    await m.listApplied(SERVICE);
    transport.setClientTag(`njc-mcp/${transport.CLIENT_VERSION}`);
    await m.listApplied(SERVICE);
    transport.setClientTag(`njc-cli/${transport.CLIENT_VERSION}`);
  });
  assert.equal(sent[0].headers["x-nc-client"], `njc-cli/${transport.CLIENT_VERSION}`);
  assert.equal(sent.at(-1).headers["x-nc-client"], `njc-mcp/${transport.CLIENT_VERSION}`);
});

/* -------------------------------------------------------------------------- */
/* init --cursor                                                              */
/* -------------------------------------------------------------------------- */

test("init --cursor writes the rule and an AGENTS.md section, and is idempotent", async () => {
  const { initAiRules } = await import("../build/commands/init.js");
  const { CURSOR_RULE, AGENTS_START } = await import("../build/ai-rules.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-init-"));
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Mine\n\nkeep this\n");

  await run([], async () => initAiRules(dir, { force: false, json: false }));
  const rule = fs.readFileSync(path.join(dir, ".cursor/rules/naijacloud-backend.mdc"), "utf8");
  assert.equal(rule, CURSOR_RULE);
  assert.match(rule, /^---\ndescription: .+\nglobs:\nalwaysApply: true\n---\n/);
  for (const name of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "DATABASE_URL", "run_migrations", "njc db migrate", "auth.uid()", "storage.objects"]) {
    assert.ok(rule.includes(name), name);
  }

  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.match(agents, /^# Mine\n\nkeep this\n\n<!-- naijacloud:backend:start -->/);
  await run([], async () => initAiRules(dir, { force: false, json: false }));
  assert.equal(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), agents, "a re-run changes nothing");
  assert.equal(agents.split(AGENTS_START).length, 2);

  fs.writeFileSync(path.join(dir, ".cursor/rules/naijacloud-backend.mdc"), "edited");
  const refused = await run([], async () => initAiRules(dir, { force: false, json: false }));
  assert.match(refused.error?.message ?? "", /--force/);
  await run([], async () => initAiRules(dir, { force: true, json: false }));
  assert.equal(fs.readFileSync(path.join(dir, ".cursor/rules/naijacloud-backend.mdc"), "utf8"), CURSOR_RULE);
});

test("templates/cursor/naijacloud-backend.mdc is the rule init --cursor writes", async () => {
  const { CURSOR_RULE } = await import("../build/ai-rules.js");
  const file = fileURLToPath(new URL("../templates/cursor/naijacloud-backend.mdc", import.meta.url));
  assert.equal(fs.readFileSync(file, "utf8"), CURSOR_RULE, "regenerate the template from src/ai-rules.ts");
});

test("server.json matches package.json's version and mcpName", async () => {
  const read = (p) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8"));
  const pkg = read("../package.json");
  const server = read("../server.json");
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  assert.equal(server.packages[0].version, pkg.version);
  assert.equal(server.packages[0].identifier, pkg.name);
  assert.ok(server.description.length <= 100);
});
