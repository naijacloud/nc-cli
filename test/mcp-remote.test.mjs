// The hosted MCP server (TGL-3202): the same tools as `naijacloud mcp`, served
// over HTTP inside NaijaCloud's API for many callers at once. What has to hold:
// each call goes to the API as its own caller and nobody else, and nothing is
// read from the host's disk.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** A stand-in for the API: records who called, answers every list empty. */
async function fakeApi() {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push({
      path: req.url,
      authorization: req.headers.authorization,
      userAgent: req.headers["user-agent"],
      clientIp: req.headers["x-nc-mcp-client-ip"],
    });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [], nextCursor: null }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { calls, server, url: `http://127.0.0.1:${server.address().port}` };
}

/** The host: authenticates by taking the bearer as-is, then hands over. */
async function host(apiUrl) {
  const { handleRemoteMcpRequest } = await import("../build/mcp/remote.js");
  const server = createServer((req, res) => {
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    handleRemoteMcpRequest(req, res, undefined, {
      token,
      baseUrl: apiUrl,
      headers: { "x-nc-mcp-client-ip": `ip-of-${token}` },
    }).catch((err) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/mcp` };
}

async function connect(url, token) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

test("calls the API as the request's caller, with no credential of the host's", async () => {
  // A token on the host must never be used for a hosted caller.
  process.env.HOSTING_API_TOKEN = "host-token-must-not-leak";
  const api = await fakeApi();
  const mcp = await host(api.url);
  try {
    const client = await connect(mcp.url, "nc_oat_alice");
    const result = await client.callTool({ name: "list_projects", arguments: {} });
    await client.close();

    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.ok(api.calls.length > 0, "the tool reached the API");
    for (const call of api.calls) {
      assert.equal(call.authorization, "Bearer nc_oat_alice");
      assert.equal(call.clientIp, "ip-of-nc_oat_alice");
      assert.match(call.userAgent, /^naijacloud-mcp-remote\//);
    }
  } finally {
    delete process.env.HOSTING_API_TOKEN;
    mcp.server.close();
    api.server.close();
  }
});

test("keeps concurrent callers apart", async () => {
  const api = await fakeApi();
  const mcp = await host(api.url);
  try {
    const [a, b] = await Promise.all([connect(mcp.url, "nc_oat_a"), connect(mcp.url, "nc_oat_b")]);
    api.calls.length = 0;
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        (i % 2 ? a : b).callTool({ name: "list_projects", arguments: {} }),
      ),
    );
    await Promise.all([a.close(), b.close()]);
    const byToken = new Set(api.calls.map((c) => `${c.authorization}|${c.clientIp}`));
    assert.deepEqual([...byToken].sort(), [
      "Bearer nc_oat_a|ip-of-nc_oat_a",
      "Bearer nc_oat_b|ip-of-nc_oat_b",
    ]);
  } finally {
    mcp.server.close();
    api.server.close();
  }
});

test("leaves out tools that read the host's disk", async () => {
  const api = await fakeApi();
  const mcp = await host(api.url);
  try {
    const client = await connect(mcp.url, "nc_oat_alice");
    const { tools } = await client.listTools();
    await client.close();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("list_projects"));
    assert.ok(!names.includes("deploy_function"));

    // The local server still has it.
    const { createServer: build } = await import("../build/mcp/server.js");
    const local = build();
    assert.ok(Object.keys(local._registeredTools).includes("deploy_function"));
  } finally {
    mcp.server.close();
    api.server.close();
  }
});

test("never tells a hosted caller the API's internal address", async () => {
  // Nothing listens here, so the tool's API call fails to connect.
  const mcp = await host("http://127.0.0.1:9");
  try {
    const client = await connect(mcp.url, "nc_oat_alice");
    const result = await client.callTool({ name: "list_projects", arguments: {} });
    await client.close();
    assert.equal(result.isError, true);
    assert.doesNotMatch(result.content[0].text, /127\.0\.0\.1/);
    assert.match(result.content[0].text, /Cannot reach the NaijaCloud API\./);
  } finally {
    mcp.server.close();
  }
});
