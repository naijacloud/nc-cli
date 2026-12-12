/**
 * Who a request is for, when the MCP server is hosted rather than run locally.
 *
 * On a laptop the CLI has one user: the token comes from HOSTING_API_TOKEN or
 * ~/.naijacloud/config.json, and the API's address from HOSTING_API_BASE_URL.
 * The remote MCP server (TGL-3202) runs these same tools inside NaijaCloud's API
 * for many users at once, so neither can be process-wide. Each MCP request runs
 * inside a scope that carries its caller's token, and every API call made while
 * handling it reads from there instead.
 *
 * Inside a scope nothing touches the disk: no credentials file is read and no
 * device id is written. A hosted server must never fall back to a credential
 * that belongs to the machine it runs on.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
  /** The caller's bearer token, sent as `Authorization: Bearer <token>`. */
  token: string;
  /** The API's base URL, e.g. `http://127.0.0.1:4003`. No trailing slash. */
  baseUrl: string;
  /** Extra headers for every API call, e.g. the caller's address. */
  headers?: Record<string, string>;
  /** Replaces the CLI's user-agent, so the API can tell the clients apart. */
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestScope>();

/** Runs `fn` with every API call inside it made on behalf of `scope`. */
export function runInRequestScope<T>(scope: RequestScope, fn: () => T): T {
  return storage.run({ ...scope, baseUrl: scope.baseUrl.replace(/\/+$/, "") }, fn);
}

/** The scope of the request being handled, or undefined on a laptop. */
export function currentRequestScope(): RequestScope | undefined {
  return storage.getStore();
}
