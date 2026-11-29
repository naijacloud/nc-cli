/**
 * Enterprise projects (TGL-3188): a project's plan and add-ons, an
 * environment's regional failover and which buckets it copies, and a bucket's
 * project and Nigerian Edge.
 *
 * Money is kobo on the wire, as everywhere in `/v1`; the commands turn it into
 * naira for people. The shapes are passed through as the API sends them — a
 * command that prints `--json` gives a script the same fields the API
 * documents, so there is nothing to map.
 */

import { authed, authedList } from "./transport.js";
import { seg } from "./v1.js";

/* -------------------------------------------------------------------------- */
/* Plan and add-ons                                                           */
/* -------------------------------------------------------------------------- */

export type ProjectPlanName = "STANDARD" | "ENTERPRISE";
export type ProjectAddonName = "NIGERIAN_EDGE" | "IMAGE_OPTIMISATION";

export interface ProjectPlanOption {
  plan: ProjectPlanName;
  label: string;
  /** Monthly fee in kobo (0 for Standard). */
  monthlyKobo: number;
  /** The same fee per hour, as it is charged. */
  hourlyKobo: number;
  features: string[];
  includedEdgeGb: number;
  includedResizes: number;
}

export interface ProjectPlan {
  projectId: string;
  plan: ProjectPlanName;
  enterpriseSince: string | null;
  /** Enterprise features are paused because the wallet ran out. */
  paused: boolean;
  unavailableReason: string | null;
  accruedThisMonthKobo: number;
  /** Whether plans can be chosen yet. */
  available: boolean;
  /** Whether the caller may change the plan (workspace owner). */
  canChange: boolean;
  options: ProjectPlanOption[];
}

export interface ProjectAddon {
  addon: ProjectAddonName;
  label: string;
  monthlyKobo: number;
  includedEdgeGb: number;
  koboPerEdgeGb: number;
  koboPer1000Resizes: number;
  active: boolean;
  since: string | null;
  accruedThisMonthKobo: number;
  edgeGbThisMonth: number;
  resizesThisMonth: number;
}

export interface ProjectAddons {
  projectId: string;
  /** On Enterprise, which includes every add-on: none can be added. */
  includedInPlan: boolean;
  paused: boolean;
  unavailableReason: string | null;
  available: boolean;
  canChange: boolean;
  addons: ProjectAddon[];
}

export async function getProjectPlan(projectId: string): Promise<ProjectPlan> {
  return await authed<ProjectPlan>("GET", `/projects/${seg(projectId)}/plan`);
}

/** ENTERPRISE starts the hourly fee from the wallet now; STANDARD stops it. Owner only. */
export async function setProjectPlan(projectId: string, plan: ProjectPlanName): Promise<ProjectPlan> {
  return await authed<ProjectPlan>("PUT", `/projects/${seg(projectId)}/plan`, { body: { plan } });
}

export async function getProjectAddons(projectId: string): Promise<ProjectAddons> {
  return await authed<ProjectAddons>("GET", `/projects/${seg(projectId)}/addons`);
}

export async function addProjectAddon(projectId: string, addon: ProjectAddonName): Promise<ProjectAddons> {
  return await authed<ProjectAddons>("POST", `/projects/${seg(projectId)}/addons`, { body: { addon } });
}

export async function removeProjectAddon(projectId: string, addon: ProjectAddonName): Promise<ProjectAddons> {
  return await authed<ProjectAddons>("DELETE", `/projects/${seg(projectId)}/addons/${seg(addon)}`);
}

/* -------------------------------------------------------------------------- */
/* Regional failover                                                          */
/* -------------------------------------------------------------------------- */

export type FailoverState =
  | "SETTING_UP"
  | "PROTECTED"
  | "CATCHING_UP"
  | "NOT_PROTECTED"
  | "SWITCHING"
  | "FAILED_OVER"
  | "REBUILDING"
  | "FAILED";

export interface FailoverEvent {
  kind: "FAILOVER" | "SWITCHOVER";
  reason: "DOWN" | "SLOW" | "MANUAL";
  detail: string;
  fromRegion: string;
  toRegion: string;
  status: "RUNNING" | "COMPLETED" | "FAILED";
  startedAt: string;
  completedAt: string | null;
}

export interface FailoverBucket {
  bucket: string;
  replicaBucket: string;
  status: "SYNCING" | "IN_SYNC" | "ERROR";
  syncedAsOf: string | null;
  objectCount: number;
  bytes: number;
  pendingCount: number;
  orphanCount: number;
}

/** A service's (and so its environment's) protection. */
export interface ServiceFailover {
  state: FailoverState;
  step: string | null;
  /** Display names ("Nigeria"); the *Key fields are what `?region=` takes ("af-west"). */
  homeRegion: string;
  servingRegion: string;
  standbyRegion: string;
  homeRegionKey: string;
  servingRegionKey: string;
  standbyRegionKey: string;
  runningInStandby: boolean;
  lagSeconds: number | null;
  autoFailover: boolean;
  slowThresholdMs: number;
  slowWindowSeconds: number;
  canSwitch: boolean;
  lastFailoverAt: string | null;
  history: FailoverEvent[];
  buckets: FailoverBucket[];
}

export interface EnvironmentFailoverService {
  id: string;
  name: string;
  tier: string | null;
}

export interface EnvironmentFailover {
  environmentId: string;
  /** The project has regional failover (its Enterprise plan). */
  entitled: boolean;
  /** Why it cannot be turned on as things are; empty when it can. */
  blockers: string[];
  homeRegion: string | null;
  standbyRegion: string | null;
  /** The region keys `?region=` takes, e.g. af-west. */
  homeRegionKey: string | null;
  standbyRegionKey: string | null;
  database: EnvironmentFailoverService | null;
  apps: EnvironmentFailoverService[];
  /** The project's buckets in the home region, and whether each is copied. */
  buckets: { name: string; copied: boolean }[];
  /** What the standby database and apps cost a month, in kobo. */
  standbyMonthlyKobo: number;
  /** The protection, when it is on (or being set up). */
  protection: ServiceFailover | null;
}

export interface FailoverSettings {
  autoFailover?: boolean;
  /** 500–60000. */
  slowThresholdMs?: number;
  /** 60–3600. */
  slowWindowSeconds?: number;
}

export async function getEnvironmentFailover(environmentId: string): Promise<EnvironmentFailover> {
  return await authed<EnvironmentFailover>("GET", `/environments/${seg(environmentId)}/failover`);
}

/**
 * Turns failover on: a standby database and apps in the other region, and
 * copies of `buckets` (every one of the project's home-region buckets when
 * omitted). Set up in the background; the standby bills as usage.
 */
export async function turnOnFailover(
  environmentId: string,
  buckets?: string[],
): Promise<EnvironmentFailover> {
  // The body is required even when empty: `{}` means "every bucket".
  return await authed<EnvironmentFailover>("POST", `/environments/${seg(environmentId)}/failover`, {
    body: buckets === undefined ? {} : { buckets },
  });
}

export async function updateFailover(
  environmentId: string,
  settings: FailoverSettings,
): Promise<EnvironmentFailover> {
  return await authed<EnvironmentFailover>("PATCH", `/environments/${seg(environmentId)}/failover`, {
    body: settings,
  });
}

/** Deletes the standby database and apps. Bucket copies stay. */
export async function turnOffFailover(environmentId: string): Promise<boolean> {
  await authed<void>("DELETE", `/environments/${seg(environmentId)}/failover`);
  return true;
}

export async function addFailoverBucket(environmentId: string, bucket: string): Promise<EnvironmentFailover> {
  return await authed<EnvironmentFailover>(
    "POST",
    `/environments/${seg(environmentId)}/failover/buckets`,
    { body: { bucket } },
  );
}

/** Stops copying a bucket. Both copies are kept. */
export async function removeFailoverBucket(
  environmentId: string,
  bucket: string,
): Promise<EnvironmentFailover> {
  return await authed<EnvironmentFailover>(
    "DELETE",
    `/environments/${seg(environmentId)}/failover/buckets/${seg(bucket)}`,
  );
}

export interface ServiceFailoverStatus {
  protected: boolean;
  protection: ServiceFailover | null;
}

/** A service's protection; `protected: false` when it has none (404 is a missing service). */
export async function getServiceFailover(serviceId: string): Promise<ServiceFailoverStatus> {
  return await authed<ServiceFailoverStatus>("GET", `/services/${seg(serviceId)}/failover`);
}

/**
 * A planned move to the standby region, or back home, with no data lost:
 * writes pause while the standby catches up. Runs in the background (202);
 * poll {@link getServiceFailover}.
 */
export async function switchServiceFailover(serviceId: string): Promise<ServiceFailover> {
  return await authed<ServiceFailover>("POST", `/services/${seg(serviceId)}/failover/switch`);
}

/* -------------------------------------------------------------------------- */
/* Buckets                                                                    */
/* -------------------------------------------------------------------------- */

export interface StorageBucket {
  name: string;
  region: string;
  endpoint: string;
  publicBaseUrl: string | null;
  /** The project whose bill it is on (and whose failover can copy it). */
  projectId: string | null;
  visibility: "PRIVATE" | "PUBLIC_READ" | null;
  createdAt: string | null;
}

export interface BucketEdge {
  bucket: string;
  region: string;
  available: boolean;
  unavailableReason: string | null;
  imagesAvailable: boolean;
  edgeEnabled: boolean;
  imagesEnabled: boolean;
  edgeUrl: string | null;
  imageWidths: number[];
  resizeCap: number;
  resizesThisMonth: number;
  imagesCapped: boolean;
  bytesThisMonth: number;
  cacheHitBytesThisMonth: number;
  projectId: string | null;
  edgeSource: "ENTERPRISE" | "ADDON" | "GRANT" | "NONE";
  edgePaused: boolean;
  includedEdgeGb: number;
  includedResizes: number;
  trafficCapGb: number | null;
  trafficCapped: boolean;
  cacheClearedAt: string | null;
}

export interface BucketEdgeSettings {
  edgeEnabled?: boolean;
  imagesEnabled?: boolean;
  /** 1000–10000000 resizes a calendar month. */
  resizeCap?: number;
  /** GB a calendar month; 0 removes the cap. */
  trafficCapGb?: number;
}

/**
 * The workspace a project is in — where its buckets live. One request: the
 * project alone, not the environment-and-service walk `getProject` does.
 */
export async function getProjectWorkspaceId(projectId: string): Promise<string> {
  return (await authed<{ workspaceId: string }>("GET", `/projects/${seg(projectId)}`)).workspaceId;
}

/** `?region=` when one was given; the workspace default otherwise. */
function regionQuery(region: string | undefined): { region?: string } {
  return region ? { region } : {};
}

function bucketPath(workspaceId: string, bucket: string): string {
  return `/workspaces/${seg(workspaceId)}/buckets/${seg(bucket)}`;
}

/** A workspace's buckets in one region (the workspace default when omitted). */
export async function listBuckets(workspaceId: string, region?: string): Promise<StorageBucket[]> {
  return await authedList<StorageBucket>(`/workspaces/${seg(workspaceId)}/buckets`, regionQuery(region));
}

/**
 * Puts a bucket on a project's bill — which is also what lets that project's
 * failover copy it — or takes it off with `projectId: null`.
 */
export async function setBucketProject(
  workspaceId: string,
  bucket: string,
  projectId: string | null,
  region?: string,
): Promise<{ bucket: string; projectId: string | null }> {
  return await authed("PUT", `${bucketPath(workspaceId, bucket)}/project`, {
    body: { projectId },
    query: regionQuery(region),
  });
}

export async function getBucketEdge(workspaceId: string, bucket: string, region?: string): Promise<BucketEdge> {
  return await authed<BucketEdge>("GET", `${bucketPath(workspaceId, bucket)}/edge`, {
    query: regionQuery(region),
  });
}

export async function setBucketEdge(
  workspaceId: string,
  bucket: string,
  settings: BucketEdgeSettings,
  region?: string,
): Promise<BucketEdge> {
  return await authed<BucketEdge>("PATCH", `${bucketPath(workspaceId, bucket)}/edge`, {
    body: settings,
    query: regionQuery(region),
  });
}

/** Clears the edge cache: the next request for every file goes to storage. */
export async function purgeBucketEdge(workspaceId: string, bucket: string, region?: string): Promise<BucketEdge> {
  return await authed<BucketEdge>("POST", `${bucketPath(workspaceId, bucket)}/edge/purge`, {
    query: regionQuery(region),
  });
}
