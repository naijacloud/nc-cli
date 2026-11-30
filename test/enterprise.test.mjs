// Enterprise projects from the CLI and MCP (TGL-3188): plan, add-ons, regional
// failover and its buckets, a bucket's project and its Nigerian Edge. Each
// runs the real command against a stubbed /v1 and checks what was sent and
// what the user is told — above all, that nothing billable or destructive is
// sent without --yes (or confirm: true) when there is nobody to ask.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { list, run } from "./rest-stub.mjs";

const PROJECT = "22222222-2222-4222-8222-222222222222";
const ENV = "33333333-3333-4333-8333-333333333333";
const SERVICE = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "44444444-4444-4444-8444-444444444444";

const writes = (sent) => sent.filter(({ method }) => method !== "GET");

function plan(overrides = {}) {
  return {
    projectId: PROJECT,
    plan: "STANDARD",
    enterpriseSince: null,
    paused: false,
    unavailableReason: null,
    accruedThisMonthKobo: 0,
    available: true,
    canChange: true,
    options: [
      { plan: "STANDARD", label: "Standard", monthlyKobo: 0, hourlyKobo: 0, features: [], includedEdgeGb: 0, includedResizes: 0 },
      {
        plan: "ENTERPRISE",
        label: "Enterprise",
        monthlyKobo: 15_000_000,
        hourlyKobo: 20_548,
        features: ["NIGERIAN_EDGE", "IMAGE_OPTIMISATION", "REGIONAL_FAILOVER"],
        includedEdgeGb: 500,
        includedResizes: 100_000,
      },
    ],
    ...overrides,
  };
}

function addons(overrides = {}) {
  return {
    projectId: PROJECT,
    includedInPlan: false,
    paused: false,
    unavailableReason: null,
    available: true,
    canChange: true,
    addons: [
      {
        addon: "NIGERIAN_EDGE",
        label: "Nigerian Edge add-on",
        monthlyKobo: 3_000_000,
        includedEdgeGb: 100,
        koboPerEdgeGb: 5_000,
        koboPer1000Resizes: 0,
        active: false,
        since: null,
        accruedThisMonthKobo: 0,
        edgeGbThisMonth: 0,
        resizesThisMonth: 0,
      },
    ],
    ...overrides,
  };
}

function protection(overrides = {}) {
  return {
    state: "PROTECTED",
    step: null,
    homeRegion: "Nigeria",
    servingRegion: "Nigeria",
    standbyRegion: "Europe",
    homeRegionKey: "af-west",
    servingRegionKey: "af-west",
    standbyRegionKey: "eu-west",
    runningInStandby: false,
    lagSeconds: 0.4,
    autoFailover: true,
    slowThresholdMs: 3000,
    slowWindowSeconds: 300,
    canSwitch: true,
    lastFailoverAt: null,
    history: [],
    buckets: [],
    ...overrides,
  };
}

function failover(overrides = {}) {
  return {
    environmentId: ENV,
    entitled: true,
    blockers: [],
    homeRegion: "Nigeria",
    standbyRegion: "Europe",
    homeRegionKey: "af-west",
    standbyRegionKey: "eu-west",
    database: { id: "db1", name: "shop-db", tier: "PRO" },
    apps: [{ id: SERVICE, name: "api", tier: "PRO" }],
    buckets: [
      { name: "media", copied: false },
      { name: "invoices", copied: false },
    ],
    standbyMonthlyKobo: 1_400_000,
    protection: null,
    ...overrides,
  };
}

function edge(overrides = {}) {
  return {
    bucket: "media",
    region: "af-west",
    available: true,
    unavailableReason: null,
    imagesAvailable: true,
    edgeEnabled: false,
    imagesEnabled: false,
    edgeUrl: null,
    imageWidths: [320, 640],
    resizeCap: 100000,
    resizesThisMonth: 0,
    imagesCapped: false,
    bytesThisMonth: 0,
    cacheHitBytesThisMonth: 0,
    projectId: PROJECT,
    edgeSource: "ENTERPRISE",
    edgePaused: false,
    includedEdgeGb: 500,
    includedResizes: 100000,
    trafficCapGb: null,
    trafficCapped: false,
    cacheClearedAt: null,
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Plan                                                                       */
/* -------------------------------------------------------------------------- */

test("formatNaira shows naira, with kobo only when there are some", async () => {
  const { formatNaira } = await import("../build/tiers.js");
  assert.equal(formatNaira(15_000_000), "₦150,000");
  assert.equal(formatNaira(123_456), "₦1,234.56");
  assert.equal(formatNaira(0), "₦0");
});

test("plan show prints the plan and Enterprise's price in naira", async () => {
  const { planShow } = await import("../build/commands/plan.js");
  const result = await run([["GET", /\/plan$/, plan()]], () => planShow({ project: PROJECT, json: false }));
  assert.equal(result.error, undefined);
  assert.match(result.out, /plan:\s+Standard/);
  assert.match(result.out, /₦150,000\/month/);
});

test("plan set enterprise without --yes and without a terminal is refused, and nothing is sent", async () => {
  const { planSet } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/plan$/, plan()], ["PUT", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    () => planSet("enterprise", { project: PROJECT, json: false, yes: false }),
  );
  assert.match(result.error?.message ?? "", /billed.*Pass --yes/);
  assert.deepEqual(writes(result.sent), []);
});

test("plan set enterprise --yes sends the plan", async () => {
  const { planSet } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/plan$/, plan()], ["PUT", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    () => planSet("Enterprise", { project: PROJECT, json: true, yes: true }),
  );
  assert.equal(result.error, undefined);
  const [put] = writes(result.sent);
  assert.equal(put.path, `/projects/${PROJECT}/plan`);
  assert.deepEqual(put.body, { plan: "ENTERPRISE" });
  assert.equal(JSON.parse(result.out).plan.plan, "ENTERPRISE");
});

test("plan set to the plan it is already on sends nothing", async () => {
  const { planSet } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    () => planSet("enterprise", { project: PROJECT, json: false, yes: true }),
  );
  assert.equal(result.error, undefined);
  assert.match(result.err, /already on Enterprise/);
  assert.deepEqual(writes(result.sent), []);
});

test("plan set standard warns what stops besides the fee, before asking", async () => {
  const { planSet } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    () => planSet("standard", { project: PROJECT, json: false, yes: false }),
  );
  // No terminal: refused before the warning is printed, and nothing sent.
  assert.match(result.error?.message ?? "", /Pass --yes/);
  assert.deepEqual(writes(result.sent), []);
  const { DOWNGRADE_WARNING } = await import("../build/commands/plan.js");
  assert.match(DOWNGRADE_WARNING, /stop serving within minutes/);
  assert.match(DOWNGRADE_WARNING, /cannot be turned on again/);
});

test("plan set by someone who is not the owner is refused before the prompt", async () => {
  const { planSet } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/plan$/, plan({ canChange: false })]],
    () => planSet("enterprise", { project: PROJECT, json: false, yes: true }),
  );
  assert.match(result.error?.message ?? "", /workspace owner/);
  assert.deepEqual(writes(result.sent), []);
});

test("an unknown plan name is an error naming the two plans", async () => {
  const { parsePlan } = await import("../build/commands/plan.js");
  assert.throws(() => parsePlan("gold"), /standard or enterprise/);
});

/* -------------------------------------------------------------------------- */
/* Add-ons                                                                    */
/* -------------------------------------------------------------------------- */

test("addons add nigerian-edge --yes posts the API's add-on name", async () => {
  const { addonsAdd } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/addons$/, addons()], ["POST", /\/addons$/, { status: 201, body: addons() }]],
    () => addonsAdd("nigerian-edge", { project: PROJECT, json: false, yes: true }),
  );
  assert.equal(result.error, undefined);
  const [post] = writes(result.sent);
  assert.equal(post.path, `/projects/${PROJECT}/addons`);
  assert.deepEqual(post.body, { addon: "NIGERIAN_EDGE" });
});

test("addons add on an Enterprise project says it is included, and sends nothing", async () => {
  const { addonsAdd } = await import("../build/commands/plan.js");
  const result = await run(
    [["GET", /\/addons$/, addons({ includedInPlan: true })]],
    () => addonsAdd("edge", { project: PROJECT, json: false, yes: true }),
  );
  assert.match(result.error?.message ?? "", /Enterprise, which includes every add-on/);
  assert.deepEqual(writes(result.sent), []);
});

test("addons rm deletes the add-on by its API name", async () => {
  const { addonsRemove } = await import("../build/commands/plan.js");
  const on = addons();
  on.addons[0].active = true;
  const result = await run(
    [["GET", /\/addons$/, on], ["DELETE", /\/addons\/NIGERIAN_EDGE$/, addons()]],
    () => addonsRemove("NIGERIAN_EDGE", { project: PROJECT, json: false, yes: true }),
  );
  assert.equal(result.error, undefined);
  assert.equal(writes(result.sent)[0].path, `/projects/${PROJECT}/addons/NIGERIAN_EDGE`);
});

/* -------------------------------------------------------------------------- */
/* Failover                                                                   */
/* -------------------------------------------------------------------------- */

test("failover status shows each region's key next to its name", async () => {
  const { failoverStatus } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover({ protection: protection() })]],
    () => failoverStatus({ env: ENV, project: undefined, json: false, service: undefined }),
  );
  assert.equal(result.error, undefined);
  assert.match(result.out, /Nigeria \(af-west\) → Europe \(eu-west\)/);
});

test("failover on without --yes and without a terminal is refused, and nothing is sent", async () => {
  const { failoverOn } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover()]],
    () => failoverOn({ env: ENV, project: undefined, json: false, buckets: undefined, yes: false }),
  );
  assert.match(result.error?.message ?? "", /standby.*Pass --yes/);
  assert.deepEqual(writes(result.sent), []);
});

test("failover on --yes sends {} for every bucket, or the buckets named", async () => {
  const { failoverOn } = await import("../build/commands/failover.js");
  const on = failover({ protection: protection({ state: "SETTING_UP" }) });
  for (const [buckets, body] of [
    [undefined, {}],
    [["media"], { buckets: ["media"] }],
  ]) {
    const result = await run(
      [["GET", /\/failover$/, failover()], ["POST", /\/failover$/, { status: 201, body: on }]],
      () => failoverOn({ env: ENV, project: undefined, json: false, buckets, yes: true }),
    );
    assert.equal(result.error, undefined);
    const [post] = writes(result.sent);
    assert.equal(post.path, `/environments/${ENV}/failover`);
    assert.deepEqual(post.body, body);
  }
});

test("failover on with a bucket that is not on the project says how to put it there", async () => {
  const { failoverOn } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover()]],
    () => failoverOn({ env: ENV, project: undefined, json: false, buckets: ["avatars"], yes: true }),
  );
  assert.match(result.error?.message ?? "", /avatars is not one of the project's buckets.*buckets project/s);
  assert.deepEqual(writes(result.sent), []);
});

test("failover on for a Standard project points at plan set enterprise", async () => {
  const { failoverOn } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover({ entitled: false })]],
    () => failoverOn({ env: ENV, project: undefined, json: false, buckets: undefined, yes: true }),
  );
  assert.match(result.error?.message ?? "", /plan set enterprise/);
  assert.deepEqual(writes(result.sent), []);
});

test("failover off is refused while running from the standby region", async () => {
  const { failoverOff } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover({ protection: protection({ runningInStandby: true, servingRegion: "Europe" }) })]],
    () => failoverOff({ env: ENV, project: undefined, json: false, yes: true }),
  );
  assert.match(result.error?.message ?? "", /standby region.*failover switch/s);
  assert.deepEqual(writes(result.sent), []);
});

test("failover off --yes deletes the failover", async () => {
  const { failoverOff } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/failover$/, failover({ protection: protection() })], ["DELETE", /\/failover$/, undefined]],
    () => failoverOff({ env: ENV, project: undefined, json: false, yes: true }),
  );
  assert.equal(result.error, undefined);
  assert.equal(writes(result.sent)[0].method, "DELETE");
  assert.match(result.out, /Failover off/);
});

test("failover set sends only what was given, and checks the ranges first", async () => {
  const { failoverSet } = await import("../build/commands/failover.js");
  const result = await run(
    [["PATCH", /\/failover$/, failover({ protection: protection({ autoFailover: false }) })]],
    () => failoverSet({ env: ENV, project: undefined, json: false, auto: false, slowMs: 2000, slowWindow: undefined }),
  );
  assert.equal(result.error, undefined);
  assert.deepEqual(writes(result.sent)[0].body, { autoFailover: false, slowThresholdMs: 2000 });

  const low = await run([], () =>
    failoverSet({ env: ENV, project: undefined, json: false, auto: undefined, slowMs: 100, slowWindow: undefined }),
  );
  assert.match(low.error?.message ?? "", /between 500 and 60000/);
  assert.deepEqual(writes(low.sent), []);
});

test("failover buckets add and rm use the bucket routes", async () => {
  const { failoverBucketAdd, failoverBucketRemove } = await import("../build/commands/failover.js");
  const options = { env: ENV, project: undefined, json: false };
  const added = await run(
    [["POST", /\/failover\/buckets$/, { status: 201, body: failover() }]],
    () => failoverBucketAdd("media", options),
  );
  assert.equal(added.error, undefined);
  assert.deepEqual(writes(added.sent)[0].body, { bucket: "media" });

  const removed = await run(
    [["DELETE", /\/failover\/buckets\/media$/, failover()]],
    () => failoverBucketRemove("media", options),
  );
  assert.equal(removed.error, undefined);
  assert.match(removed.err, /Both copies are kept/);
});

test("failover status --service of an unprotected service says so, not an error", async () => {
  const { failoverStatus } = await import("../build/commands/failover.js");
  const result = await run(
    [["GET", /\/services\/[^/]+\/failover$/, { protected: false, protection: null }]],
    () => failoverStatus({ env: undefined, project: undefined, json: true, service: SERVICE }),
  );
  assert.equal(result.error, undefined);
  assert.deepEqual(JSON.parse(result.out), { serviceId: SERVICE, protected: false, protection: null });
});

test("failover switch --yes starts the switch; without --yes it is refused", async () => {
  const { failoverSwitch } = await import("../build/commands/failover.js");
  const routes = [
    ["GET", /\/services\/[^/]+\/failover$/, { protected: true, protection: protection() }],
    ["POST", /\/failover\/switch$/, { status: 202, body: protection({ state: "SWITCHING" }) }],
  ];
  const refused = await run(routes, () =>
    failoverSwitch({ env: undefined, project: undefined, json: false, service: SERVICE, yes: false }),
  );
  assert.match(refused.error?.message ?? "", /Pass --yes/);
  assert.deepEqual(writes(refused.sent), []);

  const switched = await run(routes, () =>
    failoverSwitch({ env: undefined, project: undefined, json: false, service: SERVICE, yes: true }),
  );
  assert.equal(switched.error, undefined);
  assert.equal(writes(switched.sent)[0].path, `/services/${SERVICE}/failover/switch`);
  assert.match(switched.out, /SWITCHING/);
});

/* -------------------------------------------------------------------------- */
/* Buckets                                                                    */
/* -------------------------------------------------------------------------- */

const workspaces = ["GET", /^\/workspaces$/, list([{ id: WORKSPACE, name: "NeoStore", defaultRegion: "af-west" }])];

test("buckets project puts the bucket on the project, in the project's workspace", async () => {
  const { bucketsProject } = await import("../build/commands/buckets.js");
  const result = await run(
    [
      ["GET", /^\/projects\/[^/]+$/, { id: PROJECT, workspaceId: WORKSPACE, name: "shop", createdAt: "", updatedAt: "" }],
      ["PUT", /\/buckets\/media\/project$/, { bucket: "media", projectId: PROJECT }],
    ],
    () => bucketsProject("media", PROJECT, { team: undefined, project: undefined, region: "af-west", json: false, none: false }),
  );
  assert.equal(result.error, undefined);
  const [put] = writes(result.sent);
  assert.equal(put.path, `/workspaces/${WORKSPACE}/buckets/media/project`);
  assert.deepEqual(put.body, { projectId: PROJECT });
  assert.deepEqual(put.query, { region: "af-west" });
});

test("buckets ls --project lists only that project's buckets, with the project named", async () => {
  const { bucketsList } = await import("../build/commands/buckets.js");
  const bucket = (name, projectId) => ({ name, projectId, region: "af-west", endpoint: "", publicBaseUrl: null, visibility: "PRIVATE", createdAt: null });
  const result = await run(
    [
      workspaces,
      ["GET", /^\/projects\/[^/]+$/, { id: PROJECT, workspaceId: WORKSPACE, name: "shop", createdAt: "", updatedAt: "" }],
      ["GET", /^\/workspaces\/[^/]+\/projects$/, list([{ id: PROJECT, workspaceId: WORKSPACE, name: "shop", createdAt: "", updatedAt: "" }])],
      ["GET", /\/buckets$/, list([bucket("media", PROJECT), bucket("scratch", null)])],
    ],
    () => bucketsList({ team: undefined, project: PROJECT, region: undefined, json: false }),
  );
  assert.equal(result.error, undefined);
  assert.match(result.out, /media\s+shop/);
  assert.doesNotMatch(result.out, /scratch/);
});

test("buckets edge --env takes the region serving now from the environment's failover", async () => {
  const { bucketsEdge, bucketsProject } = await import("../build/commands/buckets.js");
  const moved = failover({ protection: protection({ servingRegionKey: "eu-west", runningInStandby: true }) });
  const routes = [
    workspaces,
    ["GET", /\/environments\/[^/]+\/failover$/, moved],
    ["GET", /\/edge$/, edge()],
    ["PUT", /\/project$/, { bucket: "media", projectId: null }],
  ];
  const base = { team: undefined, project: undefined, region: undefined, env: ENV, json: true };
  const shown = await run(routes, () =>
    bucketsEdge("media", { ...base, edge: undefined, images: undefined, resizeCap: undefined, trafficCapGb: undefined }),
  );
  assert.equal(shown.error, undefined);
  assert.deepEqual(shown.sent.find((request) => /\/edge$/.test(request.path)).query, { region: "eu-west" });

  // Putting a bucket on a project uses the home region, where failover copies from.
  const put = await run(routes, () => bucketsProject("media", undefined, { ...base, none: true }));
  assert.equal(put.error, undefined);
  assert.deepEqual(writes(put.sent)[0].query, { region: "af-west" });
});

test("buckets project --none sends projectId: null", async () => {
  const { bucketsProject } = await import("../build/commands/buckets.js");
  const result = await run(
    [workspaces, ["PUT", /\/project$/, { bucket: "media", projectId: null }]],
    () => bucketsProject("media", undefined, { team: undefined, project: undefined, region: undefined, json: false, none: true }),
  );
  assert.equal(result.error, undefined);
  assert.deepEqual(writes(result.sent)[0].body, { projectId: null });
  assert.match(result.out, /on no project/);
});

test("buckets project with both a project and --none is refused", async () => {
  const { bucketsProject } = await import("../build/commands/buckets.js");
  const result = await run([], () =>
    bucketsProject("media", PROJECT, { team: undefined, project: undefined, region: undefined, json: false, none: true }),
  );
  assert.match(result.error?.message ?? "", /--none to take it off/);
  assert.deepEqual(result.sent, []);
});

test("buckets edge with no flags reads; with flags it patches only those", async () => {
  const { bucketsEdge } = await import("../build/commands/buckets.js");
  const base = { team: undefined, project: undefined, region: undefined, json: false };
  const shown = await run([workspaces, ["GET", /\/edge$/, edge()]], () =>
    bucketsEdge("media", { ...base, edge: undefined, images: undefined, resizeCap: undefined, trafficCapGb: undefined }),
  );
  assert.equal(shown.error, undefined);
  assert.deepEqual(writes(shown.sent), []);
  assert.match(shown.out, /edge:\s+off/);

  const changed = await run(
    [workspaces, ["PATCH", /\/edge$/, edge({ edgeEnabled: true, edgeUrl: "https://media.edge.example" })]],
    () => bucketsEdge("media", { ...base, edge: true, images: undefined, resizeCap: undefined, trafficCapGb: 0 }),
  );
  assert.equal(changed.error, undefined);
  assert.deepEqual(writes(changed.sent)[0].body, { edgeEnabled: true, trafficCapGb: 0 });
  assert.match(changed.out, /media\.edge\.example/);
});

test("buckets edge purge posts to the purge route", async () => {
  const { bucketsEdgePurge } = await import("../build/commands/buckets.js");
  const result = await run([workspaces, ["POST", /\/edge\/purge$/, edge()]], () =>
    bucketsEdgePurge("media", { team: undefined, project: undefined, region: undefined, json: false }),
  );
  assert.equal(result.error, undefined);
  assert.equal(writes(result.sent)[0].path, `/workspaces/${WORKSPACE}/buckets/media/edge/purge`);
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

test("MCP set_project_plan without confirm returns the price and changes nothing", async () => {
  const { result, sent } = await callTool(
    [["GET", /\/plan$/, plan()], ["PUT", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    "set_project_plan",
    { projectId: PROJECT, plan: "ENTERPRISE", confirm: false },
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /₦150,000\/month/);
  assert.deepEqual(writes(sent), []);
});

test("MCP set_project_plan to STANDARD without confirm carries the downgrade warning", async () => {
  const { result, sent } = await callTool(
    [["GET", /\/plan$/, plan({ plan: "ENTERPRISE" })]],
    "set_project_plan",
    { projectId: PROJECT, plan: "STANDARD", confirm: false },
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /stop serving within minutes/);
  assert.deepEqual(writes(sent), []);
});

test("MCP get_bucket_edge defaults the region from environmentId's failover", async () => {
  const { sent } = await callTool(
    [
      ["GET", /\/environments\/[^/]+\/failover$/, failover({ protection: protection({ servingRegionKey: "eu-west" }) })],
      ["GET", /\/edge$/, edge()],
    ],
    "get_bucket_edge",
    { bucket: "media", workspaceId: WORKSPACE, environmentId: ENV },
  );
  assert.deepEqual(sent.find((request) => /\/edge$/.test(request.path)).query, { region: "eu-west" });
});

test("MCP turn_on_failover with confirm posts the buckets", async () => {
  const { result, sent } = await callTool(
    [["POST", /\/failover$/, { status: 201, body: failover({ protection: protection({ state: "SETTING_UP" }) }) }]],
    "turn_on_failover",
    { environmentId: ENV, buckets: ["media"], confirm: true },
  );
  assert.notEqual(result.isError, true);
  assert.deepEqual(writes(sent)[0].body, { buckets: ["media"] });
});

test("MCP get_service_failover reports an unprotected service as protected: false", async () => {
  const { result } = await callTool(
    [["GET", /\/failover$/, { protected: false, protection: null }]],
    "get_service_failover",
    { serviceId: SERVICE },
  );
  assert.notEqual(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).protected, false);
});

test("MCP set_bucket_project finds the workspace from the target project", async () => {
  const { sent } = await callTool(
    [
      ["GET", /^\/projects\/[^/]+$/, { id: PROJECT, workspaceId: WORKSPACE, name: "shop", createdAt: "", updatedAt: "" }],
      ["PUT", /\/project$/, { bucket: "media", projectId: PROJECT }],
    ],
    "set_bucket_project",
    { bucket: "media", targetProjectId: PROJECT },
  );
  assert.equal(writes(sent)[0].path, `/workspaces/${WORKSPACE}/buckets/media/project`);
});

/* -------------------------------------------------------------------------- */
/* Arguments                                                                  */
/* -------------------------------------------------------------------------- */

const CLI = fileURLToPath(new URL("../build/cli.js", import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "nc-cli-enterprise-"));

function cli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      HOSTING_API_TOKEN: "test-token",
      HOSTING_API_BASE_URL: "http://127.0.0.1:1",
      HOSTING_API_TIMEOUT_MS: "2000",
    },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

test("the Enterprise commands have their own help", () => {
  for (const command of ["plan", "addons", "failover", "buckets"]) {
    const { code, out } = cli([command, "--help"]);
    assert.equal(code, 0);
    assert.match(out, new RegExp(`naijacloud ${command} `));
    assert.match(out, /Enterprise options/);
  }
});

test("buckets edge --on --off and a stray action are usage errors", () => {
  assert.equal(cli(["buckets", "edge", "media", "--on", "--off"]).code, 2);
  const stray = cli(["buckets", "edge", "media", "flush"]);
  assert.equal(stray.code, 2);
  assert.match(stray.err, /Use purge/);
  assert.equal(cli(["failover", "buckets", "copy", "media"]).code, 2);
});

// Resizing a service (Settings → Size) from the CLI and MCP.
const worker = (overrides = {}) => ({
  id: SERVICE,
  environmentId: ENV,
  name: "product-worker",
  type: "WORKER",
  status: "ACTIVE",
  url: null,
  isStatic: false,
  source: { type: "GITHUB" },
  build: {},
  health: "HEALTHY",
  tier: "STANDARD",
  memoryMb: 1024,
  cpuMillicores: 1000,
  createdAt: "",
  updatedAt: "",
  ...overrides,
});

test("services resize --tier pro-max PUTs the API's PRO to the size route", async () => {
  const { servicesResize } = await import("../build/commands/services.js");
  const result = await run(
    [
      ["GET", /^\/services\/[^/]+$/, worker()],
      ["PUT", /\/size$/, worker({ tier: "PRO", memoryMb: 2048, cpuMillicores: 2000 })],
    ],
    () => servicesResize(SERVICE, { tier: "pro-max", json: false }),
  );
  assert.equal(result.error, undefined);
  const [put] = writes(result.sent);
  assert.equal(put.path, `/services/${SERVICE}/size`);
  assert.deepEqual(put.body, { tier: "PRO" });
  assert.match(result.err, /Pro Max \(2 GB\).*redeploys/s);
});

test("services resize without --tier names the sizes and sends nothing", async () => {
  const { servicesResize } = await import("../build/commands/services.js");
  const result = await run(
    [["GET", /^\/services\/[^/]+$/, worker()]],
    () => servicesResize(SERVICE, { tier: undefined, json: false }),
  );
  assert.match(result.error?.message ?? "", /--tier <free\|starter\|pro\|pro-max\|pro-ultra>/);
  assert.deepEqual(writes(result.sent), []);
});

test("MCP resize_service without confirm changes nothing; with confirm it PUTs the size", async () => {
  const refused = await callTool([["GET", /^\/services\/[^/]+$/, worker()]], "resize_service", {
    serviceId: SERVICE,
    tier: "pro-max",
    confirm: false,
  });
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /Pro Max without confirm/);
  assert.deepEqual(writes(refused.sent), []);

  const done = await callTool(
    [
      ["GET", /^\/services\/[^/]+$/, worker()],
      ["PUT", /\/size$/, worker({ tier: "PRO", memoryMb: 2048 })],
    ],
    "resize_service",
    { serviceId: SERVICE, tier: "pro-max", confirm: true },
  );
  assert.notEqual(done.result.isError, true);
  assert.deepEqual(writes(done.sent)[0].body, { tier: "PRO" });
  assert.equal(JSON.parse(done.result.content[0].text).memoryMb, 2048);
});
