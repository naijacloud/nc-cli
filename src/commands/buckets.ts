/**
 * `naijacloud buckets` — a bucket's place on a project, and its Nigerian Edge
 * (TGL-3188).
 *
 * Buckets belong to a workspace, not a project. Putting one on a project puts
 * its costs on that project's bill and is what lets the project's regional
 * failover copy it; the Nigerian Edge serves a public bucket from a cache in
 * Nigeria, with optional image resizing, and needs the project's Enterprise
 * plan or the Nigerian Edge add-on.
 *
 * The workspace is `--team`, else the workspace of `--project` (or of the
 * project named by `buckets project`), else the only one this account has.
 * `--region` picks the bucket's region when it is not the workspace default.
 * Without it, `--env <project/environment>` takes the region from that
 * environment's failover: its home region for listing and for putting a bucket
 * on the project (failover copies home-region buckets), and the region serving
 * now for the edge, which reads the copy that is live.
 */

import process from "node:process";

import {
  getBucketEdge,
  getEnvironmentFailover,
  getProjectWorkspaceId,
  listBuckets,
  listProjects,
  purgeBucketEdge,
  setBucketEdge,
  setBucketProject,
} from "../api/index.js";
import type { BucketEdge, BucketEdgeSettings } from "../api/index.js";
import { formatWhen, printDetail, printJson, printTable } from "../output.js";
import { programName } from "../program-name.js";
import { write } from "../terminal.js";
import { resolveTeam } from "./projects.js";
import { looksLikeId, resolveEnvironmentId, resolveProjectId } from "./resolve.js";

export interface BucketsOptions {
  team: string | undefined;
  project: string | undefined;
  region: string | undefined;
  /** `project/environment` (or a bare name with `project`) whose failover sets the default region. */
  env?: string | undefined;
  json: boolean;
}

/**
 * `--region`, else the region the environment's failover reports — home or
 * serving now — else undefined, which is the workspace default.
 */
async function regionFor(options: BucketsOptions, use: "home" | "serving"): Promise<string | undefined> {
  if (options.region) return options.region;
  const env = options.env?.trim();
  if (!env) return undefined;
  const qualified =
    options.project && !looksLikeId(env) && !env.includes("/") ? `${options.project}/${env}` : env;
  const failover = await getEnvironmentFailover(await resolveEnvironmentId(qualified));
  const key = use === "serving" ? failover.protection?.servingRegionKey ?? failover.homeRegionKey : failover.homeRegionKey;
  return key ?? undefined;
}

/** The workspace the bucket is in. */
async function resolveWorkspaceId(options: { team: string | undefined; project: string | undefined }): Promise<string> {
  if (options.team !== undefined) return (await resolveTeam(options.team)).id;
  if (options.project !== undefined) {
    return await getProjectWorkspaceId(await resolveProjectId(options.project));
  }
  return (await resolveTeam(undefined)).id;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/* -------------------------------------------------------------------------- */
/* List                                                                       */
/* -------------------------------------------------------------------------- */

export async function bucketsList(options: BucketsOptions): Promise<void> {
  const workspaceId = await resolveWorkspaceId(options);
  const region = await regionFor(options, "home");
  const onProject = options.project !== undefined ? await resolveProjectId(options.project) : undefined;
  const all = await listBuckets(workspaceId, region);
  const buckets = onProject === undefined ? all : all.filter((bucket) => bucket.projectId === onProject);

  if (options.json) {
    printJson({ count: buckets.length, buckets });
    return;
  }
  // Project names for the PROJECT column; ids if they cannot be read.
  const names = new Map<string, string>();
  if (buckets.some((bucket) => bucket.projectId)) {
    try {
      for (const project of await listProjects()) names.set(project.id, project.name);
    } catch {
      // The id still says which project it is.
    }
  }
  printTable(
    buckets,
    [
      { header: "NAME", value: (bucket) => bucket.name },
      { header: "PROJECT", value: (bucket) => (bucket.projectId ? names.get(bucket.projectId) ?? bucket.projectId : null) },
      { header: "REGION", value: (bucket) => bucket.region },
      { header: "ACCESS", value: (bucket) => (bucket.visibility === "PUBLIC_READ" ? "public" : "private") },
      { header: "PUBLIC URL", value: (bucket) => bucket.publicBaseUrl },
      { header: "CREATED", value: (bucket) => formatWhen(bucket.createdAt) },
    ],
    `No buckets${onProject !== undefined ? " on the project" : ""}` +
      `${region ? ` in ${region}` : " in the workspace's default region"}. ` +
      (onProject !== undefined
        ? `Put one on it with \`${programName()} buckets project <bucket> <project>\`, or pass --region.`
        : "Another region may have some: pass --region."),
  );
}

/* -------------------------------------------------------------------------- */
/* Project                                                                    */
/* -------------------------------------------------------------------------- */

export interface BucketsProjectOptions extends BucketsOptions {
  /** Take the bucket off any project. */
  none: boolean;
}

/**
 * Puts a bucket on a project's bill (and in reach of its failover), or takes
 * it off with `--none`. Costs from now on move; past months do not.
 */
export async function bucketsProject(
  bucket: string,
  projectReference: string | undefined,
  options: BucketsProjectOptions,
): Promise<void> {
  if (options.none === (projectReference !== undefined)) {
    throw new Error(
      "Name the project to put the bucket on, or --none to take it off one:\n" +
        `  ${programName()} buckets project ${bucket} <project>\n` +
        `  ${programName()} buckets project ${bucket} --none`,
    );
  }

  let projectId: string | null = null;
  let workspaceId: string;
  if (projectReference !== undefined) {
    projectId = await resolveProjectId(projectReference);
    workspaceId = options.team !== undefined
      ? (await resolveTeam(options.team)).id
      : await getProjectWorkspaceId(projectId);
  } else {
    workspaceId = await resolveWorkspaceId(options);
  }

  const result = await setBucketProject(workspaceId, bucket, projectId, await regionFor(options, "home"));
  if (options.json) {
    printJson({ ok: true, ...result });
    return;
  }
  process.stdout.write(
    result.projectId ? `${bucket} is on project ${projectReference ?? result.projectId}\n` : `${bucket} is on no project\n`,
  );
  write("Its costs from now on go on that bill; past months do not change.\n");
}

/* -------------------------------------------------------------------------- */
/* Edge                                                                       */
/* -------------------------------------------------------------------------- */

export interface BucketsEdgeOptions extends BucketsOptions {
  /** --on / --off. */
  edge: boolean | undefined;
  /** --images / --no-images. */
  images: boolean | undefined;
  resizeCap: number | undefined;
  /** 0 removes the cap. */
  trafficCapGb: number | undefined;
}

function printEdge(edge: BucketEdge): void {
  printDetail([
    ["bucket", `${edge.bucket} (${edge.region})`],
    ["edge", edge.edgeEnabled ? (edge.edgePaused ? "on, paused for an empty wallet" : "on") : "off"],
    ["edge url", edge.edgeUrl],
    ["images", edge.imagesEnabled ? `on${edge.imagesCapped ? ", stopped at the cap this month" : ""}` : "off"],
    ["widths", edge.imageWidths.join(", ")],
    ["available", edge.available ? `yes (${edge.edgeSource.toLowerCase()})` : `no — ${edge.unavailableReason ?? "needs Enterprise or the Nigerian Edge add-on"}`],
    ["traffic", `${formatBytes(edge.bytesThisMonth)} this month (${formatBytes(edge.cacheHitBytesThisMonth)} from cache), ${edge.includedEdgeGb} GB included`],
    ["traffic cap", edge.trafficCapGb === null ? "none" : `${edge.trafficCapGb} GB${edge.trafficCapped ? ", reached" : ""}`],
    ["resizes", `${edge.resizesThisMonth} this month of ${edge.resizeCap} (${edge.includedResizes} included)`],
    ["cache cleared", formatWhen(edge.cacheClearedAt)],
  ]);
}

/**
 * Shows a bucket's edge, or changes it when any setting flag is given.
 * The API refuses a private bucket and a project without the edge.
 */
export async function bucketsEdge(bucket: string, options: BucketsEdgeOptions): Promise<void> {
  const settings: BucketEdgeSettings = {};
  if (options.edge !== undefined) settings.edgeEnabled = options.edge;
  if (options.images !== undefined) settings.imagesEnabled = options.images;
  if (options.resizeCap !== undefined) {
    if (options.resizeCap < 1000 || options.resizeCap > 10_000_000) {
      throw new Error(`--resize-cap must be between 1000 and 10000000, not ${options.resizeCap}.`);
    }
    settings.resizeCap = options.resizeCap;
  }
  if (options.trafficCapGb !== undefined) {
    if (!Number.isFinite(options.trafficCapGb) || options.trafficCapGb < 0) {
      throw new Error(`--traffic-cap-gb must be a number of GB (0 removes the cap), not ${options.trafficCapGb}.`);
    }
    settings.trafficCapGb = options.trafficCapGb;
  }

  const workspaceId = await resolveWorkspaceId(options);
  const region = await regionFor(options, "serving");
  const changing = Object.keys(settings).length > 0;
  const edge = changing
    ? await setBucketEdge(workspaceId, bucket, settings, region)
    : await getBucketEdge(workspaceId, bucket, region);

  if (options.json) {
    printJson(changing ? { ok: true, edge } : edge);
    return;
  }
  printEdge(edge);
}

export async function bucketsEdgePurge(bucket: string, options: BucketsOptions): Promise<void> {
  const workspaceId = await resolveWorkspaceId(options);
  const edge = await purgeBucketEdge(workspaceId, bucket, await regionFor(options, "serving"));
  if (options.json) {
    printJson({ ok: true, edge });
    return;
  }
  process.stdout.write(`${bucket} edge cache cleared\n`);
  write("The next request for each file fetches it from storage again.\n");
}
