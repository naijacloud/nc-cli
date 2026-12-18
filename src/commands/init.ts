/**
 * `naijacloud init` — write a `naijacloud.json` without deploying.
 *
 * Nobody strictly needs this: a first `naijacloud deploy` asks the same
 * questions and writes the same file. It exists for the cases where writing the
 * config and shipping the site are separate acts — setting a repo up for CI
 * before the build works, reviewing the manifest in a pull request, or
 * committing the file from a machine that has no credentials.
 *
 * The one thing it deliberately cannot do is invent a `serviceId`: that only
 * exists once a deploy has actually created a site, so the manifest this writes
 * is always "create a new site on the next deploy" — unless one is already
 * there, in which case it is carried over untouched.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

import { askManifestBasics } from "../deploy-static/configure.js";
import { askEnvironment } from "../deploy-static/target.js";
import {
  MANIFEST_FILENAME,
  MANIFEST_VERSION,
  detectLocal,
  readManifest,
  writeManifest,
} from "../deploy-static/manifest.js";
import type { Manifest } from "../deploy-static/manifest.js";
import { CURSOR_RULE, withAgentsSection } from "../ai-rules.js";
import { programName } from "../program-name.js";
import { resolveEnvironmentId } from "./resolve.js";
import { CancelledError, isInteractive, requireTty, write } from "../terminal.js";
import { refreshLinkedLocalSchema, remoteSchemaUrl } from "./schema.js";

export interface InitOptions {
  /** Positional argument: directory to initialise. Defaults to the cwd. */
  dir: string | undefined;
  name: string | undefined;
  output: string | undefined;
  index: string | undefined;
  spa: boolean | undefined;
  /** Accept every detected default instead of prompting. */
  yes: boolean;
  /** Rewrite an existing manifest. */
  force: boolean;
  /** Environment the site will be created in, as an id or `project/environment`. */
  env: string | undefined;
  json: boolean;
  /** Write the AI-tool rules for a Naijacloud Backend instead of a manifest. */
  cursor?: boolean;
}

export const CURSOR_RULE_PATH = ".cursor/rules/naijacloud-backend.mdc";

/**
 * `init --cursor`: tells AI coding tools how to use a Naijacloud Backend
 * (TGL-1527). Writes the Cursor rule, and adds or refreshes a marked section
 * of AGENTS.md, which other tools read. No login, no network.
 *
 * The rule file is ours, but a user may have edited it, so a different file
 * already there is only replaced with --force. The AGENTS.md section sits
 * between markers and is always refreshed; the rest of the file is untouched.
 */
export function initAiRules(root: string, options: { force: boolean; json: boolean }): void {
  const rulePath = join(root, CURSOR_RULE_PATH);
  const agentsPath = join(root, "AGENTS.md");
  const written: string[] = [];

  const current = existsSync(rulePath) ? readFileSync(rulePath, "utf8") : null;
  if (current !== null && current !== CURSOR_RULE && !options.force) {
    throw new Error(
      `${relative(process.cwd(), rulePath) || CURSOR_RULE_PATH} already exists and differs. ` +
        "Re-run with --force to replace it.",
    );
  }
  if (current !== CURSOR_RULE) {
    mkdirSync(dirname(rulePath), { recursive: true });
    writeFileSync(rulePath, CURSOR_RULE);
    written.push(rulePath);
  }

  const agents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : null;
  const nextAgents = withAgentsSection(agents);
  if (nextAgents !== agents) {
    writeFileSync(agentsPath, nextAgents);
    written.push(agentsPath);
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, written, rule: rulePath, agents: agentsPath }, null, 2)}\n`);
    return;
  }
  for (const path of written) process.stdout.write(`${path}\n`);
  write(
    written.length === 0
      ? "The Naijacloud Backend rules are already up to date.\n"
      : `Wrote the Naijacloud Backend rules for AI tools (${written.length} file${written.length === 1 ? "" : "s"}). ` +
          `Schema changes go through \`${programName()} db migrate\` or the run_migrations MCP tool.\n`,
  );
}

export async function init(options: InitOptions): Promise<void> {
  const root = resolve(process.cwd(), options.dir ?? ".");
  if (options.cursor) {
    initAiRules(root, { force: options.force, json: options.json });
    return;
  }
  const manifestPath = join(root, MANIFEST_FILENAME);

  // Only the manifest in *this* directory counts. Unlike deploy, init does not
  // walk up: initialising a subdirectory that inherits a parent's manifest is a
  // reasonable thing to want, and silently editing the parent would not be.
  const existing = existsSync(manifestPath) ? readManifest(manifestPath) : null;

  if (existing && !options.force) {
    throw new Error(
      `${relative(process.cwd(), manifestPath) || MANIFEST_FILENAME} already exists. ` +
        "Edit it directly, or re-run with --force to rewrite it.",
    );
  }

  const interactive = !options.yes && isInteractive();
  if (!interactive && !options.yes) {
    requireTty("Writing a manifest", [
      `${programName()} init --name <name> --output <dir> --yes`,
    ]);
  }

  const detected = detectLocal(root);

  if (interactive) {
    write(
      existing
        ? `Rewriting ${MANIFEST_FILENAME} — current values are the defaults.\n\n`
        : `Setting up ${MANIFEST_FILENAME} in ${relative(process.cwd(), root) || "."}\n\n`,
    );
  }

  // An existing manifest's values become the *defaults* rather than settled
  // answers, so `--force` is an edit with everything pre-filled — not a reset,
  // and not a set of questions that skip themselves. Only flags settle a value
  // outright.
  const previous: Manifest = existing?.manifest ?? {};
  const answers = await askManifestBasics(
    {
      name: previous.name ?? detected.name,
      build: previous.build ?? detected.build,
      output: previous.output ?? detected.output,
      spa: previous.spa ?? detected.spa,
      framework: detected.framework,
    },
    {
      interactive,
      name: options.name,
      output: options.output,
      spa: options.spa,
      askBuild: true,
    },
  );

  // Same question the first deploy asks, so the two cannot drift. An explicit
  // --env is resolved eagerly, which turns a typo'd environment into an error
  // here rather than at the first deploy.
  const settled =
    options.env !== undefined
      ? await resolveEnvironmentId(options.env)
      : previous.environmentId;
  const target = await askEnvironment({ interactive, settled });
  if (target.cancelled) throw new CancelledError();

  const manifest: Manifest = { ...previous };
  manifest.$schema = previous.$schema ?? remoteSchemaUrl();
  manifest.version = previous.version ?? MANIFEST_VERSION;
  manifest.name = answers.name;
  manifest.output = answers.output;
  manifest.spa = answers.spa;
  if (answers.build !== undefined) manifest.build = answers.build;
  else delete manifest.build;

  if (target.environmentId !== undefined) manifest.environmentId = target.environmentId;

  const index = options.index ?? previous.index;
  if (index !== undefined) manifest.index = index;

  writeManifest(manifestPath, manifest);
  refreshLinkedLocalSchema(root, manifest);

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, manifest: manifestPath, values: manifest }, null, 2)}\n`,
    );
    return;
  }

  if (interactive) write("\n");
  process.stdout.write(`${manifestPath}\n`);
  write(
    `Wrote ${MANIFEST_FILENAME}\n` +
      (manifest.serviceId === undefined
        ? `Run \`${programName()} deploy\` to create the site; the id it returns is written back here.\n`
        : `Run \`${programName()} deploy\` to update the existing site.\n`),
  );
}
