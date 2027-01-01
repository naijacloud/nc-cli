/**
 * `naijacloud login` / `logout` / `whoami`.
 *
 * The credential file itself is owned by auth/credentials.ts; this module is
 * the user-facing half — prompting, validating against the API before anything
 * is written, and reporting where the token in play came from.
 */

import { hostname } from "node:os";
import process from "node:process";

import {
  DEFAULT_API_BASE_URL,
  NaijaCloudError,
  NotLoggedInError,
  apiBaseUrl,
  endCliLogin,
  exchangeForCliLogin,
  getCurrentUser,
  isCliToken,
  loginWithPassword,
  pollCliLogin,
  requestToken,
  startCliLogin,
  verifyTwoFactorSignIn,
} from "../api/index.js";
import type { User } from "../api/index.js";
import {
  CONFIG_FILE,
  TOKEN_ENV_VAR,
  deleteStoredCredentials,
  readStoredCredentials,
  writeStoredCredentials,
} from "../auth/credentials.js";
import type { StoredCredentials } from "../auth/credentials.js";
import { hasLocalBrowser, launchBrowser } from "../browser.js";
import { printJson } from "../output.js";
import { programName } from "../program-name.js";
import { isInteractive, promptLine, requireTty, write } from "../terminal.js";

/* -------------------------------------------------------------------------- */
/* Commands                                                                   */
/* -------------------------------------------------------------------------- */

export interface LoginOptions {
  email?: string;
  password?: string;
  /** Skip the password flow and store a token you already have. */
  token?: string;
  /**
   * The two-factor code (or a recovery code), for a non-interactive login on
   * an account with two-factor on. Prompted for in a terminal otherwise.
   */
  code?: string;
  /** Print the login link without opening a browser. */
  noBrowser?: boolean;
}

/** Wrong codes the interactive prompt allows before giving up. */
const CODE_TRIES = 3;

/**
 * Authenticates and stores the resulting access token.
 *
 * By default the login is approved in the browser, where the person signs in
 * however they normally do (password, Google or GitHub). --email or --password
 * signs in here instead. `--token` stores a credential already in hand — in CI
 * that is a workspace API key (`nc_live_…`, from Settings → API keys).
 */
export async function login(options: LoginOptions = {}): Promise<void> {
  const base = apiBaseUrl();

  let accessToken: string;

  if (options.token !== undefined) {
    accessToken = options.token.trim();
    if (!accessToken) {
      throw new Error("--token is empty. Pass the access token or nc_live_ API key as its value.");
    }
    write(`Validating token against ${base} ...\n`);
  } else {
    const withPassword =
      options.email !== undefined || options.password !== undefined || options.code !== undefined;
    accessToken = withPassword
      ? await passwordLogin(options)
      : ((await browserLogin(base, options)) ?? (await passwordLogin(options)));
  }

  // Validate immediately against `me` — nothing is written if this fails.
  let user: User;
  try {
    user = await getCurrentUser(accessToken);
  } catch (error) {
    // Only an authentication failure says anything about the token; a network
    // or server error must not be reported as "your token was rejected".
    if (options.token !== undefined && error instanceof NotLoggedInError) {
      throw new Error(
        "NaijaCloud did not accept the token passed to --token: it is wrong, revoked or expired. " +
          "Nothing was saved. Create a new API key in Settings → API keys, or run login without --token.",
      );
    }
    throw error;
  }

  const replaced = previousCredentials();
  writeStoredCredentials({
    accessToken,
    user: { id: user.id, email: user.email, name: displayName(user) },
    apiBaseUrl: base,
    savedAt: new Date().toISOString(),
  });

  process.stdout.write(`Logged in as ${user.email}\n`);
  write(`Token saved to ${CONFIG_FILE} (mode 0600).\n`);

  // The login this one replaces would otherwise stay listed in Settings with
  // nothing left that uses it.
  if (
    replaced &&
    isCliToken(replaced.accessToken) &&
    replaced.accessToken !== accessToken &&
    isForThisApi(replaced)
  ) {
    await endCliLogin(replaced.accessToken).catch(() => undefined);
  }
}

/** The saved login, or null when there is none or the file is damaged. */
function previousCredentials(): StoredCredentials | null {
  try {
    return readStoredCredentials();
  } catch {
    return null;
  }
}

/** A saved token is only ever sent to the API it was issued by (TGL-1174). */
function isForThisApi(saved: StoredCredentials): boolean {
  try {
    const issuedFor = saved.apiBaseUrl?.trim() || DEFAULT_API_BASE_URL;
    return new URL(issuedFor).origin === new URL(apiBaseUrl()).origin;
  } catch {
    return false;
  }
}

/** What this computer is called in Settings. */
function deviceName(): string {
  return hostname().replace(/\.local$/i, "") || "A command line";
}

/** Whether `error` is the API not having the browser login yet. */
function notSupported(error: unknown): boolean {
  return error instanceof NaijaCloudError && error.code === "API_MISMATCH";
}

/** Whether asking again may work: no answer, a busy API, or a fault there. */
function isPassing(error: unknown): boolean {
  if (!(error instanceof NaijaCloudError)) return false;
  return error.statusCode === undefined
    ? error.code === undefined
    : error.statusCode === 429 || error.statusCode >= 500 || error.code === "CONNECTION_DROPPED";
}

/**
 * Login by approving it in the browser. Needs no terminal to type in, so it
 * also works for an agent, or over SSH by opening the link on another device.
 * Null when this API does not offer it and the password way can be used.
 */
async function browserLogin(base: string, options: LoginOptions): Promise<string | null> {
  const program = programName();
  if (process.env["CI"]) {
    throw new Error(
      "Logging in needs someone to approve it in a browser, which CI does not have. " +
        "Use a workspace API key from Settings → API keys instead:\n" +
        `  ${program} login --token '<nc_live_ API key>'\n` +
        `  or set ${TOKEN_ENV_VAR} to the key`,
    );
  }

  let started: Awaited<ReturnType<typeof startCliLogin>>;
  try {
    started = await startCliLogin(deviceName());
  } catch (error) {
    if (notSupported(error) && isInteractive()) return null;
    throw error;
  }

  const link = new URL(started.verificationUrl);
  if (link.protocol !== "https:" && link.protocol !== "http:") {
    throw new Error("NaijaCloud answered with a login link that is not a web address. Try again.");
  }
  write(
    `Log in to ${base}\n\n` +
      `  Open:  ${link.href}\n` +
      `  Code:  ${started.userCode}\n\n` +
      "Check that the page shows the same code, then approve.\n",
  );
  if (!options.noBrowser && hasLocalBrowser()) launchBrowser(link.href);
  write("Waiting for you to approve it in the browser ...\n");

  const deadline = Date.now() + started.expiresIn * 1_000;
  const pause = Math.max(1, started.interval) * 1_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pause));
    let answer: Awaited<ReturnType<typeof pollCliLogin>>;
    try {
      answer = await pollCliLogin(started.deviceCode);
    } catch (error) {
      if (isPassing(error)) continue;
      throw error;
    }
    if (answer.status === "APPROVED") return answer.accessToken;
    if (answer.status === "DENIED") {
      throw new Error("The login was not approved in the browser. Nothing was saved.");
    }
    if (answer.status === "EXPIRED") break;
  }
  throw new Error(`The login link expired before it was approved. Run '${program} login' again.`);
}

/** Login with an email and password typed or passed here. */
async function passwordLogin(options: LoginOptions): Promise<string> {
  if (options.email === undefined || options.password === undefined) {
    requireTty("Logging in with a password", [
      `${programName()} login --email you@example.com --password '<password>'`,
      `${programName()} login --token '<access-token>'`,
    ]);
  }

  const email = options.email ?? (await promptLine("NaijaCloud email: "));
  const password =
    options.password ?? (await promptLine("Password (hidden): ", { hidden: true }));

  if (!email.trim()) throw new Error("Email is required.");
  if (!password) throw new Error("Password is required.");

  write(`Signing in to ${apiBaseUrl()} ...\n`);
  const payload = await loginWithPassword(email.trim(), password);
  let session: string;
  if (payload.twoFactor) {
    session = await answerTwoFactor(payload.twoFactor.pendingToken, options.code);
  } else if (payload.accessToken) {
    session = payload.accessToken;
  } else {
    throw new Error("Login did not return a session. Try again.");
  }

  try {
    return await exchangeForCliLogin(session, deviceName());
  } catch (error) {
    // An API without it: the session works, for as long as sessions last.
    if (notSupported(error)) return session;
    throw error;
  }
}

/**
 * The second step of a password login on an account with two-factor on.
 *
 * `--code` is used once, as given, for scripts. In a terminal the code is
 * prompted for, with a few tries for a mistyped code. API keys and `--token`
 * never reach this: they are not a sign-in, so two-factor does not apply.
 */
async function answerTwoFactor(pendingToken: string, given?: string): Promise<string> {
  if (given !== undefined) {
    const { accessToken } = await verifyTwoFactorSignIn(pendingToken, given.trim());
    return accessToken;
  }
  requireTty("This account uses two-factor authentication, so login", [
    `${programName()} login --email you@example.com --password '<password>' --code <6-digit code>`,
    `${programName()} login --token '<nc_live_ API key>'`,
  ]);
  write("This account uses two-factor authentication.\n");
  for (let attempt = 1; ; attempt++) {
    const code = (
      await promptLine("Authenticator code (or a recovery code): ")
    ).trim();
    if (!code) {
      if (attempt >= CODE_TRIES) throw new Error("A two-factor code is required.");
      continue;
    }
    try {
      const { accessToken } = await verifyTwoFactorSignIn(pendingToken, code);
      return accessToken;
    } catch (error) {
      // Only a wrong code is worth another try; a lockout or a timed-out
      // sign-in will not get better by typing again.
      const wrong =
        error instanceof NaijaCloudError &&
        error.code !== "UNAUTHENTICATED" &&
        /isn.t right/i.test(error.message);
      if (!wrong || attempt >= CODE_TRIES) throw error;
      write(`${error.message}\n`);
    }
  }
}

export async function logout(): Promise<void> {
  const saved = previousCredentials();
  const existed = deleteStoredCredentials();
  if (!existed) {
    process.stdout.write("Not logged in — nothing to remove.\n");
  } else {
    process.stdout.write(`Logged out. Removed ${CONFIG_FILE}\n`);
    if (saved) await endSavedLogin(saved);
  }

  if (process.env[TOKEN_ENV_VAR]) {
    write(
      `Note: ${TOKEN_ENV_VAR} is still set in this environment and will keep ` +
        "taking precedence over the credential file.\n",
    );
  }
}

/** Ends the login on NaijaCloud too, so a copy of the file is worth nothing. */
async function endSavedLogin(saved: StoredCredentials): Promise<void> {
  if (/^nc_(live|test)_/.test(saved.accessToken)) {
    write("The API key itself keeps working until you revoke it in Settings → API keys.\n");
    return;
  }
  const byHand =
    "It was removed from this computer, but could not be ended on NaijaCloud. " +
    "To end it there, sign it out in Settings → Your account.\n";
  if (!isForThisApi(saved)) {
    write(byHand);
    return;
  }
  try {
    await endCliLogin(saved.accessToken);
  } catch {
    write(byHand);
  }
}

export async function whoami(options: { json?: boolean } = {}): Promise<void> {
  // The same gate every request goes through: a saved login is only shown
  // to the API it was issued by (TGL-1174).
  const resolved = requestToken();
  if (!resolved) {
    if (options.json) {
      printJson({ loggedIn: false });
      process.exitCode = 1;
      return;
    }
    // The CLI's own `whoami`, so it can name the invoked command. The
    // equivalent in src/api/transport.ts stays canonical: the MCP server shares
    // it, and there is no invoked name behind a tool call.
    process.stdout.write(`Not logged in. Run '${programName()} login' first.\n`);
    process.exitCode = 1;
    return;
  }

  const user = await getCurrentUser(resolved.token);
  const origin = resolved.source === "env" ? `${TOKEN_ENV_VAR} env var` : CONFIG_FILE;

  const name = displayName(user);
  if (options.json) {
    printJson({
      loggedIn: true,
      id: user.id,
      email: user.email,
      name,
      status: user.status,
      apiBaseUrl: apiBaseUrl(),
      tokenSource: resolved.source,
    });
    return;
  }
  process.stdout.write(
    [
      `${user.email}${name ? ` (${name})` : ""}`,
      `  user id:  ${user.id}`,
      `  status:   ${user.status}`,
      `  api:      ${apiBaseUrl()}`,
      `  token:    from ${origin}`,
      "",
    ].join("\n"),
  );
}

function displayName(user: User): string | null {
  if (user.name) return user.name;
  const parts = [user.firstName, user.lastName].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}
