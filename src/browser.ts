import { spawn } from "node:child_process";
import process from "node:process";

/** Starts the default browser on `url`; false when it could not be started. */
export function launchBrowser(url: string): boolean {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a browser opened here would appear in front of the person: not in
 * CI, not over SSH, and not on a Linux machine without a screen.
 */
export function hasLocalBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env["CI"] || env["SSH_CONNECTION"] || env["SSH_TTY"]) return false;
  if (process.platform === "darwin" || process.platform === "win32") return true;
  return Boolean(env["DISPLAY"] || env["WAYLAND_DISPLAY"]);
}
