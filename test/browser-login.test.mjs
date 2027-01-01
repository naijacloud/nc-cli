// `njc login` approved in the browser, and what `logout` ends.
//
// fetch is stubbed and the home directory is a throwaway one, as in
// two-factor-login.test.mjs. No browser is ever opened (noBrowser).

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "nc-cli-browser-"));
const VARS = ["HOME", "USERPROFILE", "CI", "HOSTING_API_BASE_URL", "HOSTING_API_TOKEN"];
const real = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
const realStderr = process.stderr.write;
const BASE = "http://localhost:9";
const FILE = path.join(home, ".naijacloud", "config.json");

let auth;
let calls;
let printed;
let polls;

const STARTED = {
  deviceCode: "device-secret",
  userCode: "BCDF-GHJK",
  verificationUrl: "https://naijacloud.com/cli/login?code=BCDF-GHJK",
  expiresIn: 600,
  interval: 1,
};
const APPROVED = { status: "APPROVED", accessToken: "nc_cli_new" };

/** Answers by `METHOD /path`; `script` overrides with a body, Response or function. */
function stub(script = {}) {
  globalThis.fetch = async (input, init) => {
    const op = `${init.method} ${new URL(String(input)).pathname}`;
    calls.push({
      op,
      body: init.body ? JSON.parse(init.body) : undefined,
      authorization: init.headers.authorization,
    });
    let answer = script[op];
    if (typeof answer === "function") answer = answer();
    if (answer instanceof Response) return answer;
    if (answer) return Response.json(answer);
    if (op === "POST /cli/login/start") return Response.json(STARTED);
    if (op === "POST /cli/login/poll") return Response.json(polls.shift());
    if (op === "POST /cli/login/end") return Response.json({ ended: true });
    if (op === "GET /v1/me") return Response.json({ id: "u1", email: "ada@kudipay.ng" });
    return new Response(`unexpected ${op}`, { status: 404 });
  };
}

const ops = () => calls.map((c) => c.op);
const save = (credentials) => {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(credentials));
};
const stored = () => JSON.parse(fs.readFileSync(FILE, "utf8"));

before(async () => {
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.HOSTING_API_BASE_URL = BASE;
  delete process.env.HOSTING_API_TOKEN;
  auth = await import("../build/commands/auth.js");
});

beforeEach(() => {
  delete process.env.CI;
  calls = [];
  printed = "";
  polls = [APPROVED];
  fs.rmSync(path.dirname(FILE), { recursive: true, force: true });
  process.stderr.write = (text) => {
    printed += text;
    return true;
  };
  stub();
});

after(() => {
  globalThis.fetch = realFetch;
  process.stderr.write = realStderr;
  for (const k of VARS) {
    if (real[k] === undefined) delete process.env[k];
    else process.env[k] = real[k];
  }
  fs.rmSync(home, { recursive: true, force: true });
});

test("prints the link and the code, then saves the approved login", async () => {
  polls = [{ status: "PENDING" }, APPROVED];
  await auth.login({ noBrowser: true });
  assert.deepEqual(ops(), [
    "POST /cli/login/start",
    "POST /cli/login/poll",
    "POST /cli/login/poll",
    "GET /v1/me",
  ]);
  assert.match(printed, /https:\/\/naijacloud\.com\/cli\/login\?code=BCDF-GHJK/);
  assert.match(printed, /BCDF-GHJK/);
  assert.doesNotMatch(printed, /device-secret|nc_cli_new/);
  assert.equal(stored().accessToken, "nc_cli_new");
  assert.equal(stored().apiBaseUrl, BASE);
});

test("keeps waiting through a busy API", async () => {
  let n = 0;
  stub({
    "POST /cli/login/poll": () =>
      n++ === 0 ? new Response("busy", { status: 503 }) : APPROVED,
  });
  await auth.login({ noBrowser: true });
  assert.equal(stored().accessToken, "nc_cli_new");
});

for (const [status, says] of [
  ["DENIED", /not approved/],
  ["EXPIRED", /expired before it was approved/],
]) {
  test(`${status}: saves nothing and says why`, async () => {
    polls = [{ status }];
    await assert.rejects(auth.login({ noBrowser: true }), says);
    assert.equal(fs.existsSync(FILE), false);
  });
}

test("in CI it asks for an API key instead of waiting for nobody", async () => {
  process.env.CI = "true";
  await assert.rejects(auth.login({}), /nc_live_/);
  assert.deepEqual(calls, []);
});

test("a link that is not a web address is never opened", async () => {
  stub({ "POST /cli/login/start": { ...STARTED, verificationUrl: "file:///etc/passwd" } });
  await assert.rejects(auth.login({}), /not a web address/);
});

test("a password login is swapped for one that stays", async () => {
  stub({
    "POST /v1/auth/login": { accessToken: "session-1", user: { id: "u1", email: "ada@kudipay.ng" } },
    "POST /cli/login/exchange": { accessToken: "nc_cli_swapped" },
  });
  await auth.login({ email: "ada@kudipay.ng", password: "pw" });
  const swap = calls.find((c) => c.op === "POST /cli/login/exchange");
  assert.equal(swap.authorization, "Bearer session-1");
  assert.equal(stored().accessToken, "nc_cli_swapped");
});

test("logging in again ends the login it replaces, at the same API only", async () => {
  save({ accessToken: "nc_cli_old", apiBaseUrl: BASE });
  await auth.login({ noBrowser: true });
  assert.deepEqual(calls.at(-1), {
    op: "POST /cli/login/end",
    body: undefined,
    authorization: "Bearer nc_cli_old",
  });

  calls = [];
  polls = [APPROVED];
  save({ accessToken: "nc_cli_elsewhere", apiBaseUrl: "https://api.naijacloud.com" });
  await auth.login({ noBrowser: true });
  assert.ok(!ops().includes("POST /cli/login/end"));
});

test("logout ends the login on NaijaCloud and deletes it", async () => {
  save({ accessToken: "nc_cli_old", apiBaseUrl: BASE });
  await auth.logout();
  assert.deepEqual(ops(), ["POST /cli/login/end"]);
  assert.equal(fs.existsSync(FILE), false);
});

test("logout still deletes the login when NaijaCloud cannot be reached", async () => {
  save({ accessToken: "nc_cli_old", apiBaseUrl: BASE });
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await auth.logout();
  assert.equal(fs.existsSync(FILE), false);
  assert.match(printed, /could not be ended/);
});

test("logout never sends a login to another API, and leaves an API key alone", async () => {
  save({ accessToken: "nc_cli_old", apiBaseUrl: "https://api.naijacloud.com" });
  await auth.logout();
  save({ accessToken: "nc_live_key", apiBaseUrl: BASE });
  await auth.logout();
  assert.deepEqual(calls, []);
  assert.match(printed, /API key itself keeps working/);
});
