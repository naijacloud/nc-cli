/**
 * NaijaCloud Backends: a Postgres database with auth, storage and keys, the
 * shape a Supabase app expects.
 *
 * PROVISIONAL. These `/v1` routes are being built in the control plane by
 * another workstream and are not final; every path the CLI uses for them is
 * in this file so they can be adjusted in one place:
 *
 *     GET    /v1/projects/{projectId}/backends
 *     POST   /v1/backends
 *     GET    /v1/backends/{backendId}
 *     GET    /v1/backends/{backendId}/keys
 *     DELETE /v1/backends/{backendId}?deleteDatabase=true|false
 */

import { randomUUID } from "node:crypto";

import { authed, authedList } from "./transport.js";
import type { ServiceTier } from "./types.js";
import { seg } from "./v1.js";

/** What a new backend starts with. */
export type BackendTemplate = "EMPTY" | "PAYSTACK" | "FLUTTERWAVE" | "WHATSAPP";

export const BACKEND_TEMPLATES: readonly BackendTemplate[] = ["EMPTY", "PAYSTACK", "FLUTTERWAVE", "WHATSAPP"];

export interface Backend {
  id: string;
  name: string;
  /** The API URL a Supabase client is pointed at. */
  url: string;
  state: string;
  template: BackendTemplate | string;
  region: string | null;
  tier: ServiceTier | string | null;
  databaseId: string | null;
  /** Public by design: it is what a browser app ships with. */
  anonKey: string | null;
  createdAt: string;
}

export interface BackendKeys {
  url: string;
  anonKey: string;
  /** Bypasses row-level security. Server-side only. */
  serviceRoleKey: string;
  jwtSecret?: string | undefined;
}

export async function listBackends(projectId: string): Promise<Backend[]> {
  return await authedList<Backend>(`/projects/${seg(projectId)}/backends`);
}

export async function createBackend(input: {
  projectId: string;
  environmentId: string;
  name: string;
  region: string;
  tier: ServiceTier;
  template: BackendTemplate;
}): Promise<Backend> {
  return await authed<Backend>("POST", "/backends", {
    body: input,
    idempotencyKey: `be-${randomUUID()}`,
  });
}

export async function getBackend(backendId: string): Promise<Backend> {
  return await authed<Backend>("GET", `/backends/${seg(backendId)}`);
}

export async function getBackendKeys(backendId: string): Promise<BackendKeys> {
  return await authed<BackendKeys>("GET", `/backends/${seg(backendId)}/keys`);
}

/** Deletes a backend; its database goes with it only when `deleteDatabase` is true. */
export async function deleteBackend(backendId: string, deleteDatabase: boolean): Promise<void> {
  await authed<unknown>("DELETE", `/backends/${seg(backendId)}`, {
    query: { deleteDatabase },
  });
}
