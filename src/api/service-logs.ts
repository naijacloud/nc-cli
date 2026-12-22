/**
 * A running service's logs over REST (`GET /v1/services/{id}/logs`): a page of
 * what its container printed, oldest line first. Works with a login session, a
 * workspace API key or a connected app, unlike the socket in logs-socket.ts,
 * which takes a login session only.
 */

import { seg } from "./v1.js";
import { authed } from "./transport.js";

/** The most lines one call returns (the API's own cap). */
export const SERVICE_LOGS_MAX = 500;

export interface ServiceLogLine {
  /** When the app printed it, to the nanosecond; the cursor for after/before. */
  timestamp: string;
  /** Exactly as printed, colour codes included. */
  line: string;
}

export interface ServiceLogPage {
  /** False when no container is running to read from. */
  running: boolean;
  /** False when the logs could not be read right now. */
  available: boolean;
  /** Whether the range holds older lines than the first one here. */
  hasMore: boolean;
  data: ServiceLogLine[];
}

export interface ServiceLogQuery {
  after?: string | undefined;
  before?: string | undefined;
  limit?: number | undefined;
}

export async function getServiceLogs(serviceId: string, q: ServiceLogQuery = {}): Promise<ServiceLogPage> {
  const query: Record<string, string | number> = {};
  if (q.after) query.after = q.after;
  if (q.before) query.before = q.before;
  if (q.limit !== undefined) query.limit = q.limit;
  return await authed<ServiceLogPage>("GET", `/services/${seg(serviceId)}/logs`, { query });
}

/** How many pages one catch-up reads back through before giving up on the rest. */
const CATCH_UP_PAGES = 20;

/**
 * Every line printed after `after`, oldest first. An app that printed more than
 * a page since then is read back a page at a time; `truncated` says when even
 * that was not enough.
 */
export async function getServiceLogsSince(
  serviceId: string,
  after: string,
): Promise<ServiceLogPage & { truncated: boolean }> {
  const newest = await getServiceLogs(serviceId, { after, limit: SERVICE_LOGS_MAX });
  const pages = [newest.data];
  let hasMore = newest.hasMore;
  while (hasMore && pages.length < CATCH_UP_PAGES) {
    const before = pages[0]?.[0]?.timestamp;
    if (!before) break;
    const older = await getServiceLogs(serviceId, { after, before, limit: SERVICE_LOGS_MAX });
    if (older.data.length === 0) {
      hasMore = older.hasMore || !older.available || !older.running;
      break;
    }
    pages.unshift(older.data);
    hasMore = older.hasMore;
  }
  return { ...newest, data: pages.flat(), truncated: hasMore };
}
