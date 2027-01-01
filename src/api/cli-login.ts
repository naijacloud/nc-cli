/**
 * The command line's own login: approved in the browser, and kept for as long
 * as it is used. Served beside `/v1`, not in it, because only this CLI uses it.
 */

import { execute } from "./transport.js";

/** What a CLI login's token starts with. */
const CLI_TOKEN_PREFIX = "nc_cli_";

export function isCliToken(token: string): boolean {
  return token.startsWith(CLI_TOKEN_PREFIX);
}

export interface CliLoginStarted {
  /** Secret: whoever holds it receives the login once it is approved. */
  deviceCode: string;
  /** Shown here and in the browser, for the person to compare. */
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export type CliLoginPoll =
  | { status: "PENDING" | "DENIED" | "EXPIRED" }
  | { status: "APPROVED"; accessToken: string };

export function startCliLogin(deviceName: string): Promise<CliLoginStarted> {
  return execute("POST", "/cli/login/start", undefined, { body: { deviceName }, root: true });
}

export function pollCliLogin(deviceCode: string): Promise<CliLoginPoll> {
  return execute("POST", "/cli/login/poll", undefined, { body: { deviceCode }, root: true });
}

/** Swaps the session a password login just made for a login that stays. */
export async function exchangeForCliLogin(session: string, deviceName: string): Promise<string> {
  const { accessToken } = await execute<{ accessToken: string }>(
    "POST",
    "/cli/login/exchange",
    session,
    { body: { deviceName }, root: true },
  );
  return accessToken;
}

/** Ends this login on NaijaCloud. False when it had already ended. */
export async function endCliLogin(token: string): Promise<boolean> {
  const { ended } = await execute<{ ended: boolean }>("POST", "/cli/login/end", token, {
    root: true,
  });
  return ended;
}
