// get_service_logs: what a running app prints, for an agent with no terminal.

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { stubApi } from "./rest-stub.mjs";

const SERVICE = "11111111-1111-4111-8111-111111111111";

async function call(args, answer, options) {
  process.env.HOSTING_API_TOKEN ??= "test-token";
  const { sent, restore } = stubApi([["GET", /\/logs$/, answer]]);
  try {
    const { createServer } = await import("../build/mcp/server.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer(options).connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    const result = await client.callTool({ name: "get_service_logs", arguments: { serviceId: SERVICE, ...args } });
    await client.close();
    return { text: result.content[0].text, result, sent };
  } finally {
    restore();
  }
}

const page = (over = {}) => ({ running: true, available: true, hasMore: false, data: [], ...over });

for (const remote of [false, true]) {
  test(`returns the lines without colour codes (${remote ? "hosted" : "local"})`, async () => {
    const timestamp = "2026-12-22T19:15:51.861204518Z";
    const { text, sent } = await call(
      { after: "2026-12-22T19:15:00Z", limit: 5 },
      page({ hasMore: true, data: [{ timestamp, line: "\u001b[32m[Nest] 1\u001b[39m LOG up" }] }),
      { remote },
    );
    assert.deepEqual(sent[0].query, { after: "2026-12-22T19:15:00Z", limit: "5" });
    assert.deepEqual(JSON.parse(text), {
      serviceId: SERVICE,
      count: 1,
      olderLinesExist: true,
      logs: [{ timestamp, line: "[Nest] 1 LOG up" }],
    });
  });
}

test("tells apart not running, unreadable, quiet, and nothing in range", async () => {
  assert.match((await call({}, page({ running: false }))).text, /not running/);
  assert.match((await call({}, page({ available: false }))).text, /can't be read right now/);
  assert.match((await call({}, page())).text, /printed nothing yet/);
  assert.match((await call({ after: "2026-12-22T19:15:00Z" }, page())).text, /No lines were printed in that range/);
});
