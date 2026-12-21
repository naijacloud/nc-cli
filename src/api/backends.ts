/**
 * NaijaCloud Backends: a Postgres database with auth, the instant API, storage
 * and keys in front of it, the shape a Supabase app expects.
 *
 * The control plane's `/v1` routes (BackendsV1Controller), mirroring the
 * GraphQL operations getBackends, createBackend, getBackend and deleteBackend:
 *
 *     GET    /v1/projects/{projectId}/backends
 *     POST   /v1/backends
 *     GET    /v1/backends/{backendId}
 *     DELETE /v1/backends/{backendId}?deleteDatabase=true|false
 *
 * There is no separate keys route: a backend carries its anon key, and its
 * service-role key when the caller is an admin who may read secrets (null
 * otherwise).
 */

import { randomUUID } from "node:crypto";

import { authed, authedList } from "./transport.js";
import type { ServiceTier } from "./types.js";
import { seg } from "./v1.js";

/** What a new backend starts with. */
export type BackendTemplate = "EMPTY" | "PAYSTACK" | "FLUTTERWAVE" | "WHATSAPP";

export const BACKEND_TEMPLATES: readonly BackendTemplate[] = ["EMPTY", "PAYSTACK", "FLUTTERWAVE", "WHATSAPP"];

export type BackendState =
  | "PROVISIONING"
  | "ACTIVE"
  | "ASLEEP"
  | "THROTTLED"
  | "PAUSED"
  | "SUSPENDED"
  | "FAILED";

export interface BackendLimits {
  rps: number;
  burst: number;
  anonRpsPerIp: number;
  maxRows: number;
}

/** `V1Backend`. */
export interface Backend {
  id: string;
  name: string;
  /** The API URL a Supabase client is pointed at. */
  url: string;
  state: BackendState;
  template: BackendTemplate;
  /** The Postgres service it serves. */
  databaseId: string;
  region: string | null;
  tier: ServiceTier;
  /** Public by design: it is what a browser app ships with. */
  anonKey: string;
  /** Bypasses row-level security. Null unless the caller is an admin who may read secrets. */
  serviceRoleKey: string | null;
  realtimeEnabled: boolean;
  storageEnabled: boolean;
  spendCapNaira: number | null;
  limits: BackendLimits;
  error: string | null;
  keysRotatedAt: string | null;
  createdAt: string;
}

/** What `backend keys` and get_backend_keys show, read from the backend itself. */
export interface BackendKeys {
  url: string;
  anonKey: string;
  /** Null when the caller may not read secrets (not an admin). */
  serviceRoleKey: string | null;
  keysRotatedAt: string | null;
}

export async function listBackends(projectId: string): Promise<Backend[]> {
  return await authedList<Backend>(`/projects/${seg(projectId)}/backends`);
}

/** `V1CreateBackendBody`: region, tier and template are optional on the API. */
export async function createBackend(input: {
  projectId: string;
  environmentId: string;
  name: string;
  region?: string | undefined;
  tier?: ServiceTier | undefined;
  template?: BackendTemplate | undefined;
}): Promise<Backend> {
  return await authed<Backend>("POST", "/backends", {
    body: input,
    idempotencyKey: `be-${randomUUID()}`,
  });
}

export async function getBackend(backendId: string): Promise<Backend> {
  return await authed<Backend>("GET", `/backends/${seg(backendId)}`);
}

/** The keys come with the backend (GET /v1/backends/{id}); there is no keys route. */
export function keysOf(backend: Backend): BackendKeys {
  return {
    url: backend.url,
    anonKey: backend.anonKey,
    serviceRoleKey: backend.serviceRoleKey ?? null,
    keysRotatedAt: backend.keysRotatedAt ?? null,
  };
}

export async function getBackendKeys(backendId: string): Promise<BackendKeys> {
  return keysOf(await getBackend(backendId));
}

/** Deletes a backend; its database goes with it only when `deleteDatabase` is true. */
export async function deleteBackend(backendId: string, deleteDatabase: boolean): Promise<void> {
  await authed<unknown>("DELETE", `/backends/${seg(backendId)}`, {
    query: { deleteDatabase },
  });
}

/**
 * A backend's sign-in URLs (TGL-3607), from `V1BackendAuthSettings`: the Site
 * URL (where confirmation, magic-link and reset emails send people, and the
 * default redirect after sign-in) and the other URLs `redirectTo` may use.
 *
 *     GET   /v1/backends/{backendId}/auth/settings
 *     PATCH /v1/backends/{backendId}/auth/settings   { siteUrl?, redirectAllowList? }
 *
 * The API checks each URL (https, http only for localhost, no wildcard wide
 * enough to match other people's sites, no private hosts) and restarts the
 * backend's auth server with them.
 */
export interface BackendAuthUrls {
  siteUrl: string;
  redirectAllowList: string[];
}

function urlsOf(settings: Partial<BackendAuthUrls>): BackendAuthUrls {
  return { siteUrl: settings.siteUrl ?? "", redirectAllowList: [...(settings.redirectAllowList ?? [])] };
}

export async function getBackendAuthUrls(backendId: string): Promise<BackendAuthUrls> {
  return urlsOf(await authed<Partial<BackendAuthUrls>>("GET", `/backends/${seg(backendId)}/auth/settings`));
}

export async function setBackendAuthUrls(
  backendId: string,
  change: { siteUrl?: string | undefined; redirectAllowList?: string[] | undefined },
): Promise<BackendAuthUrls> {
  const body: { siteUrl?: string; redirectAllowList?: string[] } = {};
  if (change.siteUrl !== undefined) body.siteUrl = change.siteUrl;
  if (change.redirectAllowList !== undefined) body.redirectAllowList = change.redirectAllowList;
  return urlsOf(
    await authed<Partial<BackendAuthUrls>>("PATCH", `/backends/${seg(backendId)}/auth/settings`, { body }),
  );
}
