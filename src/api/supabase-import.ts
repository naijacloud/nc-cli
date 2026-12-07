/**
 * Supabase import (workstream E): move a Supabase project — its Postgres,
 * auth users, storage and Edge Functions — onto a NaijaCloud backend.
 *
 * Every route the import uses is in this file, so a change to the control
 * plane's `/v1` contract is a change here and nowhere else:
 *
 *     POST /v1/supabase-imports                     create; checks the project (dry run)
 *     GET  /v1/supabase-imports/{importId}          read status, report, steps, log
 *     POST /v1/supabase-imports/{importId}/start    run the import
 *     POST /v1/supabase-imports/{importId}/retry    retry one failed item
 *
 * Creating an import only reads the Supabase project and writes nothing on
 * either side; it is `start` that moves anything.
 */

import { randomUUID } from "node:crypto";

import { authed } from "./transport.js";
import type { ServiceTier } from "./types.js";
import { seg } from "./v1.js";

export type SupabaseImportStatus =
  | "CHECKING"
  | "READY"
  | "CHECK_FAILED"
  | "IMPORTING"
  | "DONE"
  | "PARTIAL"
  | "FAILED";

export type SupabaseImportStepStatus = "PENDING" | "RUNNING" | "DONE" | "FAILED" | "SKIPPED";

export interface SupabaseImportTable {
  schema: string;
  name: string;
  rowEstimate: number;
  sizeBytes: number;
  rlsEnabled: boolean;
  policyCount: number;
}

export interface SupabaseImportBucket {
  name: string;
  public: boolean;
  objects: number;
  sizeBytes: number;
}

/** What the check found in the Supabase project. */
export interface SupabaseImportReport {
  checkedAt: string;
  postgresVersion: string | null;
  databaseSizeBytes: number | null;
  schemas: string[];
  tableCount: number;
  tables: SupabaseImportTable[];
  auth: { users: number; providers: { provider: string; users: number }[] } | null;
  storage: {
    buckets: SupabaseImportBucket[];
    objectCount: number;
    sizeBytes: number;
    /** True when the counts are estimates (a very large bucket was sampled). */
    estimated: boolean;
  } | null;
  functions: { detected: { name: string; source: string }[]; note: string };
  extensions: { name: string; version: string; supported: boolean }[];
  cantMove: { kind: string; detail: string }[];
  warnings: string[];
}

/** One unit of work: `backend`, `auth`, `schema`, `storage:<bucket>`, `function:<name>`, `env`, `rewrite-urls`. */
export interface SupabaseImportStep {
  key: string;
  label: string;
  status: SupabaseImportStepStatus;
  detail: string | null;
  error: string | null;
  attempts: number;
  finishedAt: string | null;
}

export interface SupabaseImport {
  id: string;
  projectId: string;
  environmentId: string;
  supabaseRef: string;
  status: SupabaseImportStatus;
  backendId: string | null;
  report: SupabaseImportReport | null;
  steps: SupabaseImportStep[];
  log: { at: string; message: string }[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A function's code, already uploaded through `POST /v1/function-uploads`. */
export interface SupabaseImportFunction {
  name: string;
  uploadId: string;
  entrypoint?: string | undefined;
}

/**
 * Creates the import and starts the check. The service-role key and the
 * connection string go in the body and nowhere else: never a query string,
 * never a header, never a file.
 */
export async function createSupabaseImport(input: {
  projectId: string;
  environmentId?: string | undefined;
  supabaseUrl: string;
  serviceRoleKey: string;
  connectionString: string;
  /** Keeps the project's keys and sessions working (optional). */
  jwtSecret?: string | undefined;
  /** A Supabase personal access token: carries settings and functions (optional). */
  supabaseAccessToken?: string | undefined;
}): Promise<SupabaseImport> {
  return await authed<SupabaseImport>("POST", "/supabase-imports", {
    body: input,
    idempotencyKey: `sbi-${randomUUID()}`,
  });
}

export async function getSupabaseImport(importId: string): Promise<SupabaseImport> {
  return await authed<SupabaseImport>("GET", `/supabase-imports/${seg(importId)}`);
}

/** Runs a checked import (status READY) into a new backend. */
export async function startSupabaseImport(
  importId: string,
  input: {
    name: string;
    region: string;
    tier: ServiceTier;
    rewriteStorageUrls?: boolean | undefined;
    envTargetServiceId?: string | undefined;
    functions?: SupabaseImportFunction[] | undefined;
  },
): Promise<SupabaseImport> {
  return await authed<SupabaseImport>("POST", `/supabase-imports/${seg(importId)}/start`, {
    body: input,
  });
}

/** Retries one failed step of a PARTIAL import, by its key (`storage:avatars`). */
export async function retrySupabaseImportItem(importId: string, itemKey: string): Promise<SupabaseImport> {
  return await authed<SupabaseImport>("POST", `/supabase-imports/${seg(importId)}/retry`, {
    body: { itemKey },
  });
}
