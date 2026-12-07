// `naijacloud import supabase` (workstream E): local validation of the URL and
// the connection string, the report printer, functionFitness, how functions
// are zipped, the /v1 paths and bodies each step sends against a stubbed API,
// and the MCP dry-run tool. Nothing here reaches a real Supabase project or a
// real NaijaCloud API.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { run as stubbedRun } from "./rest-stub.mjs";

/**
 * `run` captures stdout while it works, and the test runner reports earlier
 * results on stdout from a later tick; letting those writes out first keeps
 * them from landing in a test's capture instead of the report.
 */
async function run(routes, fn) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return await stubbedRun(routes, fn);
}

process.env.NAIJACLOUD_POLL_INTERVAL_MS = "0";

const sb = await import("../build/commands/supabase-import.js");
const CLI = fileURLToPath(new URL("../build/cli.js", import.meta.url));
const PROJECT = "22222222-2222-4222-8222-222222222222";
const REF = "abcdefghijklmnopqrst";
const URL_OK = `https://${REF}.supabase.co`;
const SECRET_KEY = "service-role-SECRET-value";
const PASSWORD = "p@ss/w0rd-SECRET";
const POOLER = `postgresql://postgres.${REF}:${PASSWORD}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;

/** Runs the built CLI with no terminal and no saved login. */
function cli(args, env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nc-sb-home-"));
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      HOSTING_API_TOKEN: "test-token",
      // Nothing may be sent: a request here fails rather than leaving the machine.
      HOSTING_API_BASE_URL: "http://127.0.0.1:9",
      ...env,
    },
  });
}

function report(overrides = {}) {
  return {
    checkedAt: "2026-12-01T10:00:00.000Z",
    postgresVersion: "15.8",
    databaseSizeBytes: 52 * 1024 * 1024,
    schemas: ["public"],
    tableCount: 2,
    tables: [
      { schema: "public", name: "profiles", rowEstimate: 1200, sizeBytes: 81920, rlsEnabled: true, policyCount: 3 },
      { schema: "public", name: "orders", rowEstimate: 45000, sizeBytes: 4 * 1024 * 1024, rlsEnabled: false, policyCount: 0 },
    ],
    auth: { users: 1200, providers: [{ provider: "email", users: 1100 }, { provider: "google", users: 100 }] },
    storage: {
      buckets: [{ name: "avatars", public: true, objects: 800, sizeBytes: 30 * 1024 * 1024 }],
      objectCount: 800,
      sizeBytes: 30 * 1024 * 1024,
      estimated: false,
    },
    functions: {
      detected: [{ name: "hello", source: "management-api" }],
      note: "Function code is not downloadable from Supabase; deploy it from your repo with --functions.",
    },
    extensions: [
      { name: "pgcrypto", version: "1.3", supported: true },
      { name: "pg_graphql", version: "1.5", supported: false },
    ],
    cantMove: [{ kind: "realtime", detail: "Realtime channels have no equivalent yet." }],
    warnings: ["orders has no row-level security."],
    ...overrides,
  };
}

function imported(overrides = {}) {
  return {
    id: "imp-1",
    projectId: PROJECT,
    environmentId: "env-1",
    supabaseRef: REF,
    status: "CHECKING",
    backendId: null,
    report: null,
    steps: [],
    log: [],
    error: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function step(key, status, extra = {}) {
  return { key, label: key, status, detail: null, error: null, attempts: 1, finishedAt: null, ...extra };
}

function options(overrides = {}) {
  return {
    project: PROJECT,
    environment: undefined,
    url: URL_OK,
    serviceRoleKey: SECRET_KEY,
    dbUrl: POOLER,
    apply: false,
    name: undefined,
    region: undefined,
    tier: undefined,
    rewriteStorageUrls: false,
    envTarget: undefined,
    functions: undefined,
    json: false,
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "nc-sb-empty-")),
    ...overrides,
  };
}

/** GET answers in turn, the last one repeating. */
function sequence(...answers) {
  let index = 0;
  return () => answers[Math.min(index++, answers.length - 1)];
}

/* -------------------------------------------------------------------------- */
/* Local validation                                                           */
/* -------------------------------------------------------------------------- */

test("the direct host is refused with the exact message, before any request", () => {
  const result = cli([
    "import", "supabase", "--project", PROJECT, "--url", URL_OK, "--service-role-key", SECRET_KEY,
    "--db-url", `postgresql://postgres:${PASSWORD}@db.${REF}.supabase.co:5432/postgres`,
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "Error: Supabase's direct host is IPv6-only; paste the Session pooler string\n");
  assert.ok(!result.stderr.includes(PASSWORD));
});

test("the transaction pooler (port 6543) is refused, pointing at the Session pooler", () => {
  const result = cli([
    "import", "supabase", "--project", PROJECT, "--url", URL_OK, "--service-role-key", SECRET_KEY,
    "--db-url", POOLER.replace(":5432/", ":6543/"),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Transaction pooler \(port 6543\)/);
  assert.match(result.stderr, /Session pooler string instead \(port 5432\)/);
  assert.ok(!result.stderr.includes(PASSWORD));
});

test("a URL that is not https://<ref>.supabase.co is refused", () => {
  for (const bad of ["http://abcdefgh.supabase.co", "https://example.com", `https://${REF}.supabase.co/rest/v1`, "abc"]) {
    assert.throws(() => sb.parseSupabaseUrl(bad), /not a Supabase project URL/, bad);
  }
  assert.deepEqual(sb.parseSupabaseUrl(`${URL_OK}/`), { url: URL_OK, ref: REF });
  const result = cli(["import", "supabase", "--project", PROJECT, "--url", "https://example.com", "--db-url", POOLER, "--service-role-key", "k"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a Supabase project URL/);
});

test("connection strings: other hosts, other projects and non-postgres strings are refused", () => {
  assert.doesNotThrow(() => sb.checkConnectionString(POOLER, REF));
  assert.doesNotThrow(() => sb.checkConnectionString(POOLER.replace("postgresql:", "postgres:")));
  assert.throws(() => sb.checkConnectionString("postgresql://u:p@example.com:5432/db"), /not Supabase's pooler/);
  assert.throws(() => sb.checkConnectionString(POOLER, "zzzzzzzzzzzzzzzzzzzz"), /is for Supabase project abcdefghijklmnopqrst/);
  assert.throws(() => sb.checkConnectionString("mysql://x"), /must start with postgresql:\/\//);
  assert.throws(() => sb.checkConnectionString(`postgresql://postgres:pw@db.${REF}.supabase.co/postgres`), {
    message: sb.DIRECT_HOST_MESSAGE,
  });
});

test("without a terminal a missing secret names the flag and the environment variable", () => {
  const result = cli(["import", "supabase", "--project", PROJECT, "--url", URL_OK, "--db-url", POOLER], {
    SUPABASE_SERVICE_ROLE_KEY: "",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--service-role-key <key> \(or set SUPABASE_SERVICE_ROLE_KEY\)/);
});

test("--apply settings are checked before anything is created", async () => {
  const result = await run([], () => sb.importSupabase(options({ apply: true, name: "shop", region: "af-west", tier: "huge" })));
  assert.match(result.error.message, /--tier must be one of/);
  assert.deepEqual(result.sent, []);
});

/* -------------------------------------------------------------------------- */
/* Report and fitness                                                         */
/* -------------------------------------------------------------------------- */

test("the report shows tables, auth, storage, functions, extensions, can't-move and warnings", () => {
  const text = sb.formatReport(report());
  assert.match(text, /Database  Postgres 15\.8, 52\.0 MB, 2 tables in public/);
  assert.match(text, /public\.profiles\s+1,200\s+80\.0 KB\s+on\s+3/);
  assert.match(text, /public\.orders\s+45,000\s+4\.0 MB\s+off\s+0/);
  assert.match(text, /Auth      1,200 users \(email 1,100, google 100\)/);
  assert.match(text, /Storage   1 bucket, 800 objects, 30\.0 MB/);
  assert.match(text, /avatars \(public\): 800 objects/);
  assert.match(text, /Functions hello\n  Function code is not downloadable/);
  assert.match(text, /Extensions pgcrypto 1\.3\n  Not supported here: pg_graphql 1\.5/);
  assert.match(text, /Can't move\n  - realtime: Realtime channels/);
  assert.match(text, /Warnings\n  ! orders has no row-level security\./);
});

test("the report says when auth and storage were not read and counts were estimated", () => {
  assert.match(sb.formatReport(report({ auth: null, storage: null })), /Auth      not read\nStorage   not read/);
  const estimated = sb.formatReport(report({ storage: { buckets: [], objectCount: 5, sizeBytes: 10, estimated: true } }));
  assert.match(estimated, /about 5 objects, about 0\.0 KB/);
});

test("functionFitness flags clear long-running or CPU-heavy signals only", () => {
  assert.deepEqual(sb.functionFitness("Deno.serve(() => new Response('hi'))"), []);
  assert.deepEqual(sb.functionFitness("const { socket } = Deno.upgradeWebSocket(req)"), [
    "holds WebSocket connections open (upgradeWebSocket)",
  ]);
  assert.equal(sb.functionFitness("setInterval(() => tick(), 1000)").length, 1);
  assert.equal(sb.functionFitness("EdgeRuntime.waitUntil(work())").length, 1);
  assert.equal(sb.functionFitness("import puppeteer from 'npm:puppeteer@22'").length, 1);
  assert.equal(sb.functionFitness('import sharp from "npm:sharp@0.33"').length, 1);
  assert.equal(sb.functionFitness("spawn('ffmpeg', args)").length, 1);
  assert.equal(sb.functionFitness("headers: { 'content-type': 'text/event-stream' }").length, 1);
  // A word in a comment-free identifier is not a signal.
  assert.deepEqual(sb.functionFitness("const sharpness = 2; const intervals = []"), []);
});

/* -------------------------------------------------------------------------- */
/* Functions on disk                                                          */
/* -------------------------------------------------------------------------- */

/** Entry names in a zip, from its local file headers. */
function zipNames(buffer) {
  const names = [];
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extra = buffer.readUInt16LE(offset + 28);
    names.push(buffer.subarray(offset + 30, offset + 30 + nameLength).toString("utf8"));
    offset += 30 + nameLength + extra + size;
  }
  return names;
}

function functionsDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nc-sb-fn-"));
  const files = {
    "supabase/functions/_shared/cors.ts": "export const cors = {}",
    "supabase/functions/hello/index.ts": "import { cors } from '../_shared/cors.ts'\nDeno.serve(() => new Response('hi'))",
    "supabase/functions/live_chat/index.ts": "Deno.upgradeWebSocket(req)",
    "supabase/functions/live_chat/.env": "SECRET=1",
    "supabase/functions/notes/readme.md": "no entry",
  };
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), contents);
  }
  return dir;
}

test("functions are zipped per folder, with _shared only when imported", () => {
  const dir = functionsDir();
  assert.equal(sb.defaultFunctionsDir(dir), path.join(dir, "supabase", "functions"));
  const { packed, skipped } = sb.packFunctions(path.join(dir, "supabase", "functions"));
  assert.deepEqual(skipped, ["notes (no index.ts)"]);
  assert.deepEqual(packed.map((fn) => [fn.supabaseName, fn.name, fn.entrypoint, fn.shared]), [
    ["hello", "hello", "hello/index.ts", true],
    ["live_chat", "live-chat", "index.ts", false],
  ]);
  assert.deepEqual(zipNames(packed[0].zip), ["hello/index.ts", "_shared/cors.ts"]);
  assert.deepEqual(zipNames(packed[1].zip), ["index.ts"]);
  assert.equal(packed[1].fitness.length, 1);
});

/* -------------------------------------------------------------------------- */
/* Against a stubbed API                                                      */
/* -------------------------------------------------------------------------- */

test("dry run: creates the import, polls until checked, prints the report and moves nothing", async () => {
  const result = await run(
    [
      ["POST", /^\/supabase-imports$/, { status: 201, body: imported() }],
      ["GET", /^\/supabase-imports\/imp-1$/, sequence(imported(), imported({ status: "READY", report: report() }))],
    ],
    () => sb.importSupabase(options({ environment: "33333333-3333-4333-8333-333333333333" })),
  );
  assert.equal(result.error, undefined);
  const create = result.sent[0];
  assert.equal(create.method, "POST");
  assert.equal(create.path, "/supabase-imports");
  assert.deepEqual(create.body, {
    projectId: PROJECT,
    environmentId: "33333333-3333-4333-8333-333333333333",
    supabaseUrl: URL_OK,
    serviceRoleKey: SECRET_KEY,
    connectionString: POOLER,
  });
  assert.ok(create.headers["idempotency-key"]);
  assert.ok(result.sent.slice(1).every((r) => r.method === "GET" && r.path === "/supabase-imports/imp-1"));
  assert.ok(!result.sent.some((r) => /\/start$/.test(r.path)), "a dry run never starts the import");
  assert.match(result.out, /Database  Postgres 15\.8/);
  assert.match(result.err, /Dry run: nothing was moved\. Import imp-1\./);
  for (const secret of [SECRET_KEY, PASSWORD]) {
    assert.ok(!result.out.includes(secret) && !result.err.includes(secret), "a secret was printed");
  }
});

test("--jwt-secret and --access-token go in the create body only, and are never printed", async () => {
  const JWT = "super-secret-jwt-token-with-at-least-32-characters-long";
  const TOKEN = "sbp_FAKE_unit_test_token_not_real_XYZ";
  const result = await run(
    [
      ["POST", /^\/supabase-imports$/, { status: 201, body: imported() }],
      ["GET", /^\/supabase-imports\/imp-1$/, sequence(imported({ status: "READY", report: report() }))],
    ],
    () => sb.importSupabase(options({ jwtSecret: JWT, accessToken: TOKEN })),
  );
  assert.equal(result.error, undefined);
  const create = result.sent[0];
  assert.equal(create.body.jwtSecret, JWT);
  assert.equal(create.body.supabaseAccessToken, TOKEN);
  assert.ok(result.sent.slice(1).every((r) => r.body === undefined || !JSON.stringify(r.body).includes(JWT)));
  for (const secret of [JWT, TOKEN]) {
    assert.ok(!result.out.includes(secret) && !result.err.includes(secret), "a secret was printed");
  }
  assert.doesNotMatch(result.err, /No JWT secret|No access token/);
});

test("without them the dry run says what stays behind; bad values are refused before a request", async () => {
  const plain = await run(
    [
      ["POST", /^\/supabase-imports$/, { status: 201, body: imported() }],
      ["GET", /^\/supabase-imports\/imp-1$/, sequence(imported({ status: "READY", report: report() }))],
    ],
    () => sb.importSupabase(options()),
  );
  assert.equal(plain.error, undefined);
  assert.match(plain.err, /No JWT secret: the new Backend gets new keys/);
  assert.match(plain.err, /No access token: auth settings/);
  assert.equal(plain.sent[0].body.jwtSecret, undefined);

  const short = await run([], () => sb.importSupabase(options({ jwtSecret: "too-short" })));
  assert.match(String(short.error?.message), /JWT secret is too short/);
  assert.equal(short.sent.length, 0);
  const notToken = await run([], () => sb.importSupabase(options({ accessToken: "ghp_nope" })));
  assert.match(String(notToken.error?.message), /should start with sbp_/);
  assert.equal(notToken.sent.length, 0);
});

test("dry run --json prints the import as JSON on stdout", async () => {
  const result = await run(
    [
      ["POST", /^\/supabase-imports$/, imported({ status: "READY", report: report() })],
    ],
    () => sb.importSupabase(options({ json: true })),
  );
  assert.equal(result.error, undefined);
  const parsed = JSON.parse(result.out);
  assert.equal(parsed.id, "imp-1");
  assert.equal(parsed.report.tableCount, 2);
});

test("a failed check is reported and exits non-zero", async () => {
  const result = await run(
    [["POST", /^\/supabase-imports$/, imported({ status: "CHECK_FAILED", error: "password authentication failed" })]],
    () => sb.importSupabase(options()),
  );
  assert.equal(result.error?.reported, true);
  assert.match(result.err, /✗ Check failed: password authentication failed/);
});

test("--apply uploads functions, starts with the settings, and prints steps, log lines and retries", async () => {
  const dir = functionsDir();
  const slot = (id) => ({
    uploadId: id,
    url: `https://storage.test/upload/${id}`,
    method: "PUT",
    headers: [{ name: "content-type", value: "application/zip" }],
    maxBytes: 20971520,
    expiresInSeconds: 600,
  });
  let uploads = 0;
  const running = imported({
    status: "IMPORTING",
    steps: [step("backend", "DONE"), step("storage:avatars", "RUNNING")],
    log: [{ at: "2026-12-01T10:01:00.000Z", message: "Created backend shop" }],
  });
  const partial = imported({
    status: "PARTIAL",
    backendId: "be-1",
    steps: [step("backend", "DONE"), step("storage:avatars", "FAILED", { error: "timed out" }), step("function:hello", "DONE")],
    log: [
      { at: "2026-12-01T10:01:00.000Z", message: "Created backend shop" },
      { at: "2026-12-01T10:02:00.000Z", message: "avatars: timed out after 3 tries" },
    ],
  });
  const result = await run(
    [
      ["POST", /^\/supabase-imports$/, imported({ status: "READY", report: report() })],
      ["POST", /^\/function-uploads$/, () => slot(`u${++uploads}`)],
      ["PUT", /^\/upload\/u\d$/, undefined],
      ["POST", /^\/supabase-imports\/imp-1\/start$/, running],
      ["GET", /^\/supabase-imports\/imp-1$/, partial],
    ],
    () =>
      sb.importSupabase(
        options({
          apply: true,
          name: "shop",
          region: "af-west",
          tier: "pro",
          rewriteStorageUrls: true,
          envTarget: "44444444-4444-4444-8444-444444444444",
          cwd: dir,
        }),
      ),
  );
  assert.equal(result.error?.reported, true, "a PARTIAL import exits non-zero");

  const uploadBodies = result.sent.filter((r) => r.path === "/function-uploads").map((r) => r.body);
  assert.deepEqual(uploadBodies.map((b) => [b.projectId, b.name]), [[PROJECT, "hello"], [PROJECT, "live-chat"]]);
  const start = result.sent.find((r) => r.path === "/supabase-imports/imp-1/start");
  assert.deepEqual(start.body, {
    name: "shop",
    region: "af-west",
    tier: "STANDARD",
    rewriteStorageUrls: true,
    envTargetServiceId: "44444444-4444-4444-8444-444444444444",
    functions: [
      { name: "hello", uploadId: "u1", entrypoint: "hello/index.ts" },
      { name: "live-chat", uploadId: "u2", entrypoint: "index.ts" },
    ],
  });

  assert.match(result.err, /! live_chat holds WebSocket connections open \(upgradeWebSocket\); consider a web service instead\./);
  assert.match(result.err, /✓ backend\n/);
  assert.match(result.err, /… storage:avatars\n/);
  assert.match(result.err, /✗ storage:avatars: timed out/);
  assert.match(result.err, /Created backend shop/);
  assert.match(result.err, /avatars: timed out after 3 tries/);
  assert.equal(result.err.match(/Created backend shop/g).length, 1, "a log line is printed once");
  assert.match(result.err, /Retry: \S+ import supabase retry imp-1 storage:avatars/);
});

test("status prints the steps; retry posts the item key and waits", async () => {
  const done = imported({ status: "DONE", backendId: "be-1", steps: [step("storage:avatars", "DONE")] });
  const status = await run([["GET", /^\/supabase-imports\/imp-1$/, done]], () =>
    sb.importSupabaseStatus("imp-1", { json: false }),
  );
  assert.equal(status.error, undefined);
  assert.match(status.out, /Import imp-1 of abcdefghijklmnopqrst: DONE/);
  assert.match(status.out, /✓ storage:avatars/);

  const retry = await run(
    [
      ["POST", /^\/supabase-imports\/imp-1\/retry$/, imported({ status: "IMPORTING", steps: [step("storage:avatars", "RUNNING")] })],
      ["GET", /^\/supabase-imports\/imp-1$/, done],
    ],
    () => sb.importSupabaseRetry("imp-1", "storage:avatars", { json: false }),
  );
  assert.equal(retry.error, undefined);
  assert.deepEqual(retry.sent[0].body, { itemKey: "storage:avatars" });
  assert.match(retry.out, /Imported abcdefghijklmnopqrst\. Backend be-1\./);
});

/* -------------------------------------------------------------------------- */
/* MCP                                                                        */
/* -------------------------------------------------------------------------- */

async function callTool(routes, name, args) {
  let outcome;
  const result = await run(routes, async () => {
    const { createServer } = await import("../build/mcp/server.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    outcome = await client.callTool({ name, arguments: args });
    await client.close();
  });
  assert.equal(result.error, undefined);
  return { result: outcome, sent: result.sent };
}

test("MCP registers the backend and import tools", async () => {
  let tools;
  await run([], async () => {
    const { createServer } = await import("../build/mcp/server.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    tools = (await client.listTools()).tools;
    await client.close();
  });
  const names = tools.map((tool) => tool.name);
  for (const name of ["create_backend", "get_backend_keys", "import_supabase_dry_run"]) {
    assert.ok(names.includes(name), `${name} is not registered`);
  }
  const keys = tools.find((tool) => tool.name === "get_backend_keys");
  assert.equal(keys.annotations.readOnlyHint, true);
});

test("MCP import_supabase_dry_run returns the report and never starts the import", async () => {
  const { result, sent } = await callTool(
    [
      ["POST", /^\/supabase-imports$/, imported()],
      ["GET", /^\/supabase-imports\/imp-1$/, imported({ status: "READY", report: report() })],
    ],
    "import_supabase_dry_run",
    { projectId: PROJECT, supabaseUrl: URL_OK, serviceRoleKey: SECRET_KEY, connectionString: POOLER },
  );
  assert.notEqual(result.isError, true);
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.importId, "imp-1");
  assert.equal(body.report.tableCount, 2);
  assert.ok(!result.content[0].text.includes(SECRET_KEY));
  assert.ok(!sent.some((r) => /\/(start|retry)$/.test(r.path)));
});

test("MCP import_supabase_dry_run refuses the direct host without a request", async () => {
  const { result, sent } = await callTool([], "import_supabase_dry_run", {
    projectId: PROJECT,
    supabaseUrl: URL_OK,
    serviceRoleKey: SECRET_KEY,
    connectionString: `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres`,
  });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, sb.DIRECT_HOST_MESSAGE);
  assert.deepEqual(sent, []);
});
