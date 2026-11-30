/**
 * `naijacloud failover` — an environment's regional failover (TGL-3188).
 *
 * Failover keeps a standby of an environment's Postgres database and of every
 * app in it in the other region, plus copies of the project's buckets, and
 * moves there once the serving region has been down for 15 minutes (or when
 * asked); slowness never moves it. It
 * needs the project's Enterprise plan, and the standby bills as usage.
 *
 * It is an environment's, so most subcommands take `--env`. A move is a
 * service's, so `status --service` and `switch` take `--service`.
 */

import process from "node:process";

import {
  addFailoverBucket,
  getEnvironmentFailover,
  getServiceFailover,
  removeFailoverBucket,
  switchServiceFailover,
  turnOffFailover,
  turnOnFailover,
  updateFailover,
} from "../api/index.js";
import type { EnvironmentFailover, FailoverSettings, ServiceFailover } from "../api/index.js";
import { formatWhen, printDetail, printJson, printTable } from "../output.js";
import type { DetailEntry } from "../output.js";
import { programName } from "../program-name.js";
import { confirmChange, write } from "../terminal.js";
import { formatNaira } from "../tiers.js";
import { looksLikeId, requireService, resolveEnvironmentId } from "./resolve.js";

export interface FailoverOptions {
  /** `project/environment`, an id, or a bare name with `project`. */
  env: string | undefined;
  project: string | undefined;
  json: boolean;
}

/** The environment a failover command acts on. */
async function requireEnvironment(options: FailoverOptions, example: string): Promise<string> {
  const env = options.env?.trim();
  if (!env) {
    throw new Error(
      `This needs an environment. Name one:\n  ${programName()} ${example} --env <project>/<environment>\n` +
        `Run \`${programName()} environments ls --project <project>\` to see them.`,
    );
  }
  const qualified =
    options.project && !looksLikeId(env) && !env.includes("/") ? `${options.project}/${env}` : env;
  return await resolveEnvironmentId(qualified);
}

/** Whether failover is on (or being set up) for this environment. */
function isOn(failover: EnvironmentFailover): boolean {
  return failover.protection !== null && failover.protection.state !== "NOT_PROTECTED";
}

/** "Nigeria (af-west)": the name people know and the key `--region` takes. */
function regionText(name: string | null, key: string | null): string {
  if (!name) return key ?? "-";
  return key ? `${name} (${key})` : name;
}

function lag(seconds: number | null): string {
  if (seconds === null) return "-";
  return seconds < 1 ? "under a second" : `${Math.round(seconds)}s`;
}

/** The protection's own lines, shared by the environment and service views. */
function protectionEntries(protection: ServiceFailover): DetailEntry[] {
  return [
    ["state", protection.step ? `${protection.state} (${protection.step})` : protection.state],
    [
      "serving",
      `${protection.servingRegion} (${protection.servingRegionKey})` +
        (protection.runningInStandby ? ", the standby region" : ""),
    ],
    ["standby", `${protection.standbyRegion} (${protection.standbyRegionKey})`],
    ["standby lag", lag(protection.lagSeconds)],
    ["auto failover", protection.autoFailover ? "on" : "off"],
    ["slow (shown only)", `p95 over ${protection.slowThresholdMs} ms for ${protection.slowWindowSeconds}s; never moves it`],
    ["can switch", protection.canSwitch ? "yes" : "no"],
    ["last failover", formatWhen(protection.lastFailoverAt)],
  ];
}

function printCopies(protection: ServiceFailover | null, names: readonly { name: string; copied: boolean }[]): void {
  const rows = names.map(({ name, copied }) => ({
    name,
    copied,
    sync: protection?.buckets.find((bucket) => bucket.bucket === name),
  }));
  // A bucket copied but no longer on the project still shows in the protection.
  for (const sync of protection?.buckets ?? []) {
    if (!rows.some((row) => row.name === sync.bucket)) rows.push({ name: sync.bucket, copied: true, sync });
  }
  process.stdout.write("\n");
  printTable(
    rows,
    [
      { header: "BUCKET", value: (row) => row.name },
      { header: "COPIED", value: (row) => (row.copied ? "yes" : "no") },
      { header: "STATUS", value: (row) => row.sync?.status },
      { header: "SYNCED AS OF", value: (row) => formatWhen(row.sync?.syncedAsOf) },
      { header: "PENDING", value: (row) => (row.sync ? String(row.sync.pendingCount) : undefined), align: "right" },
    ],
    `No buckets on the project. Put one on it with \`${programName()} buckets project <bucket> <project>\`.`,
  );
}

/* -------------------------------------------------------------------------- */
/* Status                                                                     */
/* -------------------------------------------------------------------------- */

export interface FailoverStatusOptions extends FailoverOptions {
  service: string | undefined;
}

export async function failoverStatus(options: FailoverStatusOptions): Promise<void> {
  if (options.service !== undefined) {
    const serviceId = await requireService(
      options.service,
      process.cwd(),
      "Failover status",
      "failover status --service <name|id>",
      { project: options.project, env: options.env },
    );
    const { protection, protected: isProtected } = await getServiceFailover(serviceId);
    if (options.json) {
      printJson({ serviceId, protected: isProtected, protection });
      return;
    }
    if (!isProtected || !protection) {
      process.stdout.write("Not protected\n");
      write(`Turn failover on for its environment with \`${programName()} failover on --env <project>/<environment>\`.\n`);
      return;
    }
    printDetail(protectionEntries(protection));
    printCopies(protection, protection.buckets.map((bucket) => ({ name: bucket.bucket, copied: true })));
    printHistory(protection);
    return;
  }

  const environmentId = await requireEnvironment(options, "failover status");
  const failover = await getEnvironmentFailover(environmentId);
  if (options.json) {
    printJson(failover);
    return;
  }

  printDetail([
    ["failover", isOn(failover) ? "on" : "off"],
    ["plan", failover.entitled ? "Enterprise (includes failover)" : "Standard — failover needs Enterprise"],
    ["regions", `${regionText(failover.homeRegion, failover.homeRegionKey)} → ${regionText(failover.standbyRegion, failover.standbyRegionKey)}`],
    ["database", failover.database?.name ?? "none"],
    ["apps", failover.apps.map((app) => app.name).join(", ") || "none"],
    ["standby cost", `${formatNaira(failover.standbyMonthlyKobo)}/month, billed as usage`],
    ...(failover.protection ? protectionEntries(failover.protection) : []),
  ]);
  if (failover.blockers.length > 0 && !isOn(failover)) {
    write(`\nIt cannot be turned on yet:\n${failover.blockers.map((line) => `  - ${line}`).join("\n")}\n`);
  }
  printCopies(failover.protection, failover.buckets);
  if (failover.protection) printHistory(failover.protection);
}

function printHistory(protection: ServiceFailover): void {
  if (protection.history.length === 0) return;
  process.stdout.write("\n");
  printTable(
    protection.history,
    [
      { header: "STARTED", value: (event) => formatWhen(event.startedAt) },
      { header: "KIND", value: (event) => event.kind },
      { header: "REASON", value: (event) => event.reason },
      { header: "MOVE", value: (event) => `${event.fromRegion} → ${event.toRegion}` },
      { header: "STATUS", value: (event) => event.status },
      { header: "DETAIL", value: (event) => event.detail },
    ],
    "",
  );
}

/* -------------------------------------------------------------------------- */
/* On / off                                                                   */
/* -------------------------------------------------------------------------- */

export interface FailoverOnOptions extends FailoverOptions {
  /** Buckets to copy; every one of the project's home-region buckets when omitted. */
  buckets: string[] | undefined;
  yes: boolean;
}

/** `a,b , c` → ["a", "b", "c"]. */
export function parseBucketList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const names = raw.split(",").map((name) => name.trim()).filter((name) => name !== "");
  return names.length > 0 ? names : undefined;
}

export async function failoverOn(options: FailoverOnOptions): Promise<void> {
  const environmentId = await requireEnvironment(options, "failover on");
  const before = await getEnvironmentFailover(environmentId);

  if (isOn(before)) {
    if (options.json) printJson({ ok: true, changed: false, failover: before });
    else write(`Failover is already on (${before.protection?.state}).\n`);
    return;
  }
  if (!before.entitled) {
    throw new Error(
      "Regional failover needs the project's Enterprise plan. Move it with " +
        `\`${programName()} plan set enterprise --project <project>\`.`,
    );
  }
  if (before.blockers.length > 0) {
    throw new Error(`Failover cannot be turned on yet:\n${before.blockers.map((line) => `  - ${line}`).join("\n")}`);
  }

  const known = before.buckets.map((bucket) => bucket.name);
  const unknown = (options.buckets ?? []).filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `${unknown.join(", ")} ${unknown.length === 1 ? "is not one" : "are not"} of the project's buckets in ` +
        `${before.homeRegion ?? "its home region"}.` +
        (known.length > 0 ? ` It has: ${known.join(", ")}.` : " It has none.") +
        ` Put a bucket on the project with \`${programName()} buckets project <bucket> <project>` +
        `${before.homeRegionKey ? ` --region ${before.homeRegionKey}` : ""}\`.`,
    );
  }
  const copies = options.buckets ?? known;

  const standby = [before.database?.name, ...before.apps.map((app) => app.name)].filter(Boolean).join(", ");
  const confirmed = await confirmChange({
    yes: options.yes,
    consequence:
      `Failover keeps a standby of ${standby || "the environment"} in ${before.standbyRegion ?? "the other region"}, ` +
      `costing ${formatNaira(before.standbyMonthlyKobo)}/month, billed as usage.\n` +
      (copies.length > 0
        ? `It also copies ${copies.join(", ")} there (billed as storage).`
        : "No buckets are copied."),
    question: "Turn failover on?",
    refusal: "Turning failover on starts billing for a standby.",
  });
  if (!confirmed) return;

  const after = await turnOnFailover(environmentId, options.buckets);
  if (options.json) {
    printJson({ ok: true, changed: true, failover: after });
    return;
  }
  process.stdout.write(`Failover ${after.protection?.state ?? "SETTING_UP"}\n`);
  write(
    `It is set up in the background. Follow it with \`${programName()} failover status --env ${options.env}\`.\n`,
  );
}

export interface FailoverOffOptions extends FailoverOptions {
  yes: boolean;
}

export async function failoverOff(options: FailoverOffOptions): Promise<void> {
  const environmentId = await requireEnvironment(options, "failover off");
  const before = await getEnvironmentFailover(environmentId);

  if (!isOn(before)) {
    if (options.json) printJson({ ok: true, changed: false, failover: before });
    else write("Failover is not on.\n");
    return;
  }
  if (before.protection?.runningInStandby) {
    throw new Error(
      `The environment is running from its standby region (${before.protection.servingRegion}), so failover ` +
        `cannot be turned off. Move it home first with \`${programName()} failover switch --service <service>\`.`,
    );
  }

  const confirmed = await confirmChange({
    yes: options.yes,
    consequence:
      `Copying stops and the standby database and apps in ${before.standbyRegion ?? "the other region"} are deleted. ` +
      "Bucket copies stay.",
    question: "Turn failover off?",
    refusal: "Turning failover off deletes the standby.",
  });
  if (!confirmed) return;

  await turnOffFailover(environmentId);
  if (options.json) {
    printJson({ ok: true, changed: true, environmentId });
    return;
  }
  process.stdout.write("Failover off\n");
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

export interface FailoverSetOptions extends FailoverOptions {
  auto: boolean | undefined;
  slowMs: number | undefined;
  slowWindow: number | undefined;
}

export async function failoverSet(options: FailoverSetOptions): Promise<void> {
  const settings: FailoverSettings = {};
  if (options.auto !== undefined) settings.autoFailover = options.auto;
  if (options.slowMs !== undefined) {
    if (options.slowMs < 500 || options.slowMs > 60_000) {
      throw new Error(`--slow-ms must be between 500 and 60000, not ${options.slowMs}.`);
    }
    settings.slowThresholdMs = options.slowMs;
  }
  if (options.slowWindow !== undefined) {
    if (options.slowWindow < 60 || options.slowWindow > 3600) {
      throw new Error(`--slow-window must be between 60 and 3600 seconds, not ${options.slowWindow}.`);
    }
    settings.slowWindowSeconds = options.slowWindow;
  }
  if (Object.keys(settings).length === 0) {
    throw new Error(
      "Nothing to change. Pass --auto or --no-auto, --slow-ms <500-60000> or --slow-window <60-3600>.\n" +
        `  ${programName()} failover set --env <project>/<environment> --no-auto`,
    );
  }

  const environmentId = await requireEnvironment(options, "failover set");
  const after = await updateFailover(environmentId, settings);
  if (options.json) {
    printJson({ ok: true, failover: after });
    return;
  }
  if (after.protection) printDetail(protectionEntries(after.protection).slice(4, 6));
  else process.stdout.write("Updated\n");
}

/* -------------------------------------------------------------------------- */
/* Switch                                                                     */
/* -------------------------------------------------------------------------- */

export interface FailoverSwitchOptions extends FailoverOptions {
  service: string | undefined;
  yes: boolean;
}

/** A planned move to the standby region, or back home. */
export async function failoverSwitch(options: FailoverSwitchOptions): Promise<void> {
  const serviceId = await requireService(
    options.service,
    process.cwd(),
    "Switching regions",
    "failover switch --service <name|id>",
    { project: options.project, env: options.env },
  );
  const { protection: before } = await getServiceFailover(serviceId);
  if (!before) {
    throw new Error(
      "The service is not protected by failover. Turn it on for its environment with " +
        `\`${programName()} failover on --env <project>/<environment>\`.`,
    );
  }
  if (!before.canSwitch) {
    throw new Error(`A switch cannot start now: failover is ${before.state}${before.step ? ` (${before.step})` : ""}.`);
  }

  const home = !before.runningInStandby;
  const confirmed = await confirmChange({
    yes: options.yes,
    consequence:
      `This moves it from ${before.servingRegion} to ${before.standbyRegion}` +
      (home ? "" : " (back home)") +
      ". Writes pause while the standby catches up, then it takes over; no data is lost.",
    question: `Switch to ${before.standbyRegion}?`,
    refusal: "A switch pauses writes while it runs.",
  });
  if (!confirmed) return;

  const after = await switchServiceFailover(serviceId);
  if (options.json) {
    printJson({ ok: true, serviceId, failover: after });
    return;
  }
  process.stdout.write(`${after.state}${after.step ? ` (${after.step})` : ""}\n`);
  write(
    `It runs in the background. Follow it with \`${programName()} failover status --service ${options.service ?? serviceId}\`.\n`,
  );
}

/* -------------------------------------------------------------------------- */
/* Buckets                                                                    */
/* -------------------------------------------------------------------------- */

export async function failoverBucketAdd(bucket: string, options: FailoverOptions): Promise<void> {
  const environmentId = await requireEnvironment(options, `failover buckets add ${bucket}`);
  const after = await addFailoverBucket(environmentId, bucket);
  if (options.json) {
    printJson({ ok: true, bucket, failover: after });
    return;
  }
  process.stdout.write(`${bucket} copying to ${after.standbyRegion ?? "the standby region"}\n`);
  write("The copy keeps the bucket's access and bills as storage.\n");
}

export async function failoverBucketRemove(bucket: string, options: FailoverOptions): Promise<void> {
  const environmentId = await requireEnvironment(options, `failover buckets rm ${bucket}`);
  const after = await removeFailoverBucket(environmentId, bucket);
  if (options.json) {
    printJson({ ok: true, bucket, failover: after });
    return;
  }
  process.stdout.write(`${bucket} no longer copied\n`);
  write("Both copies are kept; nothing was deleted.\n");
}
