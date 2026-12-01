// `naijacloud backend list | create | keys | open | delete` and the
// create_backend / get_backend_keys MCP tools, against a stubbed API shaped
// like the control plane's V1Backend (src/api/backends.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { list, run as stubbedRun } from "./rest-stub.mjs";

/** Lets the test runner's pending report writes out before stdout is captured. */
async function run(routes, fn) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return await stubbedRun(routes, fn);
}

const be = await import("../build/commands/backends.js");
const CLI = fileURLToPath(new URL("../build/cli.js", import.meta.url));
const PROJECT = "22222222-2222-4222-8222-222222222222";
const ENV = "33333333-3333-4333-8333-333333333333";
const BACKEND = "55555555-5555-4555-8555-555555555555";
const SERVICE_ROLE = "service-role-SECRET";

function backend(overrides = {}) {
  return {
    id: BACKEND,
    name: "shop",
    url: "https://shop.backend.naijacloud.app",
    state: "ACTIVE",
    template: "EMPTY",
    databaseId: "77777777-7777-4777-8777-777777777777",
    region: "af-west",
    tier: "FREE",
    anonKey: "anon-public",
    serviceRoleKey: SERVICE_ROLE,
    realtimeEnabled: false,
    storageEnabled: true,
    spendCapNaira: null,
    limits: { rps: 100, burst: 200, anonRpsPerIp: 20, maxRows: 1000 },
    error: null,
    keysRotatedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const backendsList = ["GET", /^\/projects\/[^/]+\/backends$/, list([backend(), backend({ id: "66666666-6666-4666-8666-666666666666", name: "other" })])];

test("list reads the project's backends", async () => {
  const result = await run([backendsList], () => be.backendList({ project: PROJECT, json: false }));
  assert.equal(result.error, undefined);
  assert.equal(result.sent[0].path, `/projects/${PROJECT}/backends`);
  assert.match(result.out, /shop\s+ACTIVE\s+EMPTY\s+af-west\s+Free/);
});

test("create sends the body; the size is left to the API unless named", async () => {
  const result = await run([["POST", /^\/backends$/, { status: 201, body: backend() }]], () =>
    be.backendCreate({
      project: PROJECT,
      environment: ENV,
      name: "shop",
      region: "af-west",
      tier: undefined,
      template: "whatsapp",
      json: false,
    }),
  );
  assert.equal(result.error, undefined);
  const create = result.sent.find((r) => r.method === "POST");
  assert.equal(create.path, "/backends");
  assert.deepEqual(create.body, {
    projectId: PROJECT,
    environmentId: ENV,
    name: "shop",
    region: "af-west",
    template: "WHATSAPP",
  });
  assert.ok(create.headers["idempotency-key"]);
});

test("create needs no region: the API picks one", async () => {
  const result = await run([["POST", /^\/backends$/, { status: 201, body: backend() }]], () =>
    be.backendCreate({ project: PROJECT, environment: ENV, name: "shop", region: undefined, tier: "pro", template: undefined, json: false }),
  );
  assert.equal(result.error, undefined);
  const create = result.sent.find((r) => r.method === "POST");
  assert.deepEqual(create.body, { projectId: PROJECT, environmentId: ENV, name: "shop", tier: "STANDARD", template: "EMPTY" });
});

test("create refuses a bad template or size before any request", async () => {
  assert.equal(be.parseTemplate(undefined), "EMPTY");
  assert.equal(be.parseTemplate("Paystack"), "PAYSTACK");
  assert.throws(() => be.parseTemplate("wahtsapp"), /--template must be one of empty, paystack, flutterwave, whatsapp/);
  const result = await run([], () =>
    be.backendCreate({ project: PROJECT, environment: ENV, name: "x", region: "af-west", tier: "huge", template: undefined, json: false }),
  );
  assert.match(result.error.message, /--tier must be one of/);
  assert.deepEqual(result.sent, []);
});

test("keys hides the service-role key unless --show-secret, and warns it is secret", async () => {
  const hidden = await run([backendsList], () =>
    be.backendKeys("shop", { project: PROJECT, showSecret: false, json: false }),
  );
  assert.equal(hidden.error, undefined);
  // The keys come with the backend: no separate keys route.
  assert.deepEqual(hidden.sent.map((r) => r.path), [`/projects/${PROJECT}/backends`]);
  assert.match(hidden.out, /anon-public/);
  assert.ok(!hidden.out.includes(SERVICE_ROLE) && !hidden.err.includes(SERVICE_ROLE));
  assert.match(hidden.err, /--show-secret/);

  const shown = await run([["GET", /^\/backends\/[^/]+$/, backend()]], () =>
    be.backendKeys(BACKEND, { project: undefined, showSecret: true, json: false }),
  );
  assert.match(shown.out, new RegExp(SERVICE_ROLE));
  assert.match(shown.err, /secret/);

  const json = await run([["GET", /^\/backends\/[^/]+$/, backend()]], () =>
    be.backendKeys(BACKEND, { project: undefined, showSecret: false, json: true }),
  );
  assert.equal(JSON.parse(json.out).serviceRoleKey, SERVICE_ROLE);
});

test("keys says when the caller may not read the service-role key", async () => {
  const result = await run([["GET", /^\/backends\/[^/]+$/, backend({ serviceRoleKey: null })]], () =>
    be.backendKeys(BACKEND, { project: undefined, showSecret: true, json: false }),
  );
  assert.equal(result.error, undefined);
  assert.match(result.out, /admins only/);
  assert.match(result.err, /Only a workspace admin/);
});

test("a backend name needs --project", async () => {
  const result = await run([], () => be.backendKeys("shop", { project: undefined, showSecret: false, json: false }));
  assert.match(result.error.message, /--project/);
});

test("open prints the dashboard page when there is no browser", async () => {
  const result = await run([backendsList], () => be.backendOpen("shop", { project: PROJECT, json: false }));
  assert.equal(result.error, undefined);
  assert.equal(result.out, `https://dashboard.naijacloud.com/backends/${BACKEND}?p=${PROJECT}\n`);
});

test("delete --yes sends deleteDatabase", async () => {
  const result = await run([["GET", /^\/backends\/[^/]+$/, backend()], ["DELETE", /^\/backends\/[^/]+$/, undefined]], () =>
    be.backendDelete(BACKEND, { project: undefined, yes: true, deleteDatabase: true, json: false }),
  );
  assert.equal(result.error, undefined);
  const del = result.sent.find((r) => r.method === "DELETE");
  assert.equal(del.path, `/backends/${BACKEND}`);
  assert.deepEqual(del.query, { deleteDatabase: "true" });
  assert.match(result.out, /Its database was deleted too/);
});

test("delete without --yes and without a terminal refuses", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nc-be-home-"));
  const result = spawnSync(process.execPath, [CLI, "backend", "delete", BACKEND], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home, HOSTING_API_TOKEN: "t", HOSTING_API_BASE_URL: "http://127.0.0.1:9" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs an interactive terminal/);
  assert.match(result.stderr, /--yes/);
});

test("the backend command parses its subcommands and flags", () => {
  const result = spawnSync(process.execPath, [CLI, "backend", "frobnicate"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Use one of: list, create, keys, open, delete/);
  const help = spawnSync(process.execPath, [CLI, "backends", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--show-secret/);
});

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

test("MCP create_backend needs confirm, then posts the body", async () => {
  const refused = await callTool([], "create_backend", {
    projectId: PROJECT, environmentId: ENV, name: "shop", region: "af-west", confirm: false,
  });
  assert.equal(refused.result.isError, true);
  assert.deepEqual(refused.sent, []);

  const created = await callTool([["POST", /^\/backends$/, backend()]], "create_backend", {
    projectId: PROJECT, environmentId: ENV, name: "shop", region: "af-west", tier: "pro", template: "PAYSTACK", confirm: true,
  });
  assert.notEqual(created.result.isError, true);
  assert.deepEqual(created.sent[0].body, {
    projectId: PROJECT, environmentId: ENV, name: "shop", region: "af-west", tier: "STANDARD", template: "PAYSTACK",
  });
});

test("MCP get_backend_keys returns the keys with a warning", async () => {
  const { result, sent } = await callTool([["GET", /^\/backends\/[^/]+$/, backend()]], "get_backend_keys", { backendId: BACKEND });
  assert.equal(sent[0].path, `/backends/${BACKEND}`);
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.serviceRoleKey, SERVICE_ROLE);
  assert.match(body.warning, /row-level security/);

  const notAdmin = await callTool([["GET", /^\/backends\/[^/]+$/, backend({ serviceRoleKey: null })]], "get_backend_keys", { backendId: BACKEND });
  assert.match(JSON.parse(notAdmin.result.content[0].text).warning, /only a workspace admin/);
});

test("MCP create_backend leaves region and size to the API when omitted", async () => {
  const created = await callTool([["POST", /^\/backends$/, backend()]], "create_backend", {
    projectId: PROJECT, environmentId: ENV, name: "shop", confirm: true,
  });
  assert.notEqual(created.result.isError, true);
  assert.deepEqual(created.sent[0].body, { projectId: PROJECT, environmentId: ENV, name: "shop", template: "EMPTY" });
});
