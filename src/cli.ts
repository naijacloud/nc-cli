#!/usr/bin/env node
/**
 * `naijacloud` entrypoint — argument parsing and dispatch.
 *
 * Installed under two names: `naijacloud` and the shorter `njc`. Both are the
 * same executable, so every command below works either way.
 *
 * Under `naijacloud mcp` stdout is owned by the MCP protocol, so this file
 * writes help, errors and diagnostics to stderr and keeps stdout for command
 * output only. The resource commands hold to the same split for a different
 * reason: their result goes to stdout so `--json` stays pipeable, and progress
 * and prompts go to stderr so they do not corrupt it.
 *
 * Command modules are imported lazily. `login` and `whoami` should not pay to
 * load zod, the archive machinery or the MCP SDK.
 */

import process from "node:process";

import { CLIENT_VERSION, DEFAULT_API_BASE_URL } from "./api/index.js";
import { TOKEN_ENV_VAR } from "./auth/credentials.js";
import { login, logout, whoami } from "./commands/auth.js";
import { ALIAS, PROGRAM, programName } from "./program-name.js";
import { isCancelled } from "./terminal.js";

/** Column where every description starts, matching the option lists below. */
const DESCRIPTION_COLUMN = 28;

/**
 * The command list, grouped.
 *
 * Grouped rather than flat because the surface has outgrown a single list: the
 * three sections are "get in", "ship something" and "inspect or change what is
 * already there", which is the order someone meets them in.
 */
const GROUPS: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
  [
    "Auth",
    [
      ["login [options]", "Authenticate and store credentials (mode 0600)"],
      ["logout", "End this computer's login"],
      ["whoami", "Show the authenticated account"],
    ],
  ],
  [
    "Ship",
    [
      ["launch [dir]", "Guided: project → environment → service"],
      ["deploy [dir]", "Build, upload and release a static site"],
      ["redeploy [service]", "Rebuild a repo-connected service from its branch"],
      ["init [dir]", "Write a naijacloud.json, without deploying"],
      ["init --cursor", "Write AI-tool rules for a Naijacloud Backend"],
      ["schema [--write]", "Print the naijacloud.json JSON Schema"],
    ],
  ],
  [
    "Explore",
    [
      ["project [name|id]", "Interactive: environments, services, actions"],
    ],
  ],
  [
    "Resources",
    [
      ["projects ls|show|create", "Projects, environments and their services"],
      ["environments ls|create|rm", "Environments inside a project"],
      ["services ls|show|create|resize", "Services this account can reach"],
      ["deployments ls|show|logs", "Deployment history and build output"],
      ["logs [service] [-f]", "A service's runtime logs; -f keeps following"],
      ["requests [service]", "A web service's recent requests and what it answered"],
      ["cancel <deployment>", "Stop an in-flight deployment"],
      ["rollback <deployment>", "Put an earlier deployment's image back live"],
      ["env ls|set|rm|import|pull", "Environment variables on a service"],
      ["domains ls|add|verify|rm", "Custom domains on a service"],
      ["db query|shell|tables", "SQL console; also describe, dump, export"],
      ["db migrate [dir]", "Apply .sql migrations in one transaction"],
    ],
  ],
  [
    "Functions",
    [
      ["functions deploy <name>", "Deploy one file or folder to an HTTPS URL"],
      ["functions list", "A project's functions, calls and errors"],
      ["functions logs <name>", "Where its logs are, and its build log"],
      ["functions delete <name>", "Delete a function and its URL"],
    ],
  ],
  [
    "Backends",
    [
      ["import supabase", "Check a Supabase project, then --apply to move it"],
      ["import supabase status <id>", "An import's report, steps and log"],
      ["import supabase retry <id>", "Retry one failed item: <id> <key>"],
      ["backend list|create", "A project's backends; create one"],
      ["backend keys|open|delete <b>", "Its keys, its dashboard page, or delete it"],
      ["backend urls <b>", "Sign-in Site URL and redirect URLs; change them"],
      ["backend site-url <b> <url>", "Set where sign-in sends people back to"],
    ],
  ],
  [
    "Enterprise",
    [
      ["plan show|set", "A project's plan: Standard or Enterprise"],
      ["addons ls|add|rm", "Nigerian Edge and image optimisation add-ons"],
      ["failover status|on|off|set", "An environment's regional failover"],
      ["failover switch|buckets", "Move regions; choose the buckets copied"],
      ["buckets ls|project|edge", "A bucket's project and its Nigerian Edge"],
    ],
  ],
  [
    "Argus",
    [
      ["argus sourcemaps upload", "Upload a build's source maps for a release"],
      ["argus deploys new", "Record a deploy, so errors show which release"],
      ["argus test", "Send a test event to check a DSN"],
      ["argus whoami", "Show which source an upload token belongs to"],
    ],
  ],
  [
    "Other",
    [
      ["mcp", "Run the MCP server over stdio"],
      ["--help", "Show this message; <command> --help for one"],
      ["--version", "Show the version"],
    ],
  ],
];

/**
 * Padded rather than hard-coded, so the descriptions stay in one column for
 * both `naijacloud` and the seven-characters-shorter `njc`.
 */
function usage(program: string): string {
  const lines = GROUPS.map(
    ([title, commands]) =>
      `${title}\n` +
      commands
        .map(([command, description]) => `  ${command.padEnd(DESCRIPTION_COLUMN)} ${description}`)
        .join("\n"),
  ).join("\n\n");

  return `${program} — CLI and MCP server for NaijaCloud hosting

Usage
  ${program} <command> [options]

${lines}

Resource options
  --service <name|id>          Target service; defaults to naijacloud.json's
  --project <name|id>          Target project, where a command accepts one
  --json                       Machine-readable result on stdout (most commands)
  --yes                        Skip the confirmation prompt
  --limit <n>                  Cap how many rows are returned

  Services and projects are named or referenced by id. Where one name matches
  two services, qualify it as project/name, or add --project (and, for env,
  --env <environment>) to look for --service there only:
    ${program} env set GREETING --service functions-runtime --project shop

Launch options
  --dotenv <path>              Seed the new service from this .env
  --no-env-file                Do not look for or ask about a .env
  --no-wait                    Return once the first build is queued
  --tier <free|starter|pro|pro-max|pro-ultra>
                               Size of a web service or cron job (default free)

  Walks team → project → environment → service, creating each level that does
  not exist yet. A web service or cron job is built from a connected GitHub
  repository (for a public git URL or a Docker image, use \`services create\`
  --git or --image); a static site is built here and uploaded. For a service that
  needs configuration it offers the .env it finds, shows what is in it with the
  values masked, and passes it to \`createService\` — so the first build already
  has it, instead of failing and being fixed afterwards.

  A web service or cron job is created Free unless --tier names a size. Each
  account gets one free app; once it is in use, launch asks which paid size to
  use and shows its monthly price. It never picks a paid size for you.

  A free web service sleeps after 15 minutes without visitors and wakes on the
  next visit, in under a minute. Paid sizes never sleep.

Projects create options
  --team <name|id>             Team to own it; required if you have several
  --description <text>         Freeform description
  --display-name <text>        Human-facing name, when it differs from --name

Environments options
  --project <name|id>          Project to list in or create under (required)
  --yes                        Skip the confirmation on rm

  \`environments rm\` deletes every service in the environment with it, so the
  prompt names them. Spelled in full because \`env\` is variables, not this.

Services create options
  --env <project/environment>  Where it lives (required)
  One source (required):
  --repo <owner/repo>          GitHub repository, through the NaijaCloud GitHub
                               App (a github.com URL is accepted too)
  --git <https url>            Any public git repository; no GitHub App needed
  --image <reference>          A prebuilt public Docker image, run as-is
  --branch <name>              Branch to build (default: the repo's own)
  --type <web|worker|cron>     Kind of service (default web). A worker runs
                               all the time and serves no traffic (Celery,
                               Sidekiq): no port, no URL, --start and a paid
                               --tier required
  --schedule <cron>            Cron expression; required for --type cron
  --command <command>          Cron: the command run on each schedule (required
                               unless --image, which can run its own)
  --build <command>            Build command
  --start <command>            Start command (with --image: overrides the
                               image's command)
  --port <n>                   Port the service listens on
  --root-dir <path>            Subdirectory to build, for a monorepo
  --runtime-version <version>  Runtime version, when not the default
  --health-check <path>        HTTP path polled for health
  --region <key>               Region, when not the team's default
  --tier <free|starter|pro|pro-max|pro-ultra>
                               Size (default free; a worker has no Free size).
                               Prices: naijacloud.com/pricing
  --dotenv <path>              Seed the service with this .env
  --no-env-file                Do not look for a .env
  --no-wait                    Return once the first build is queued

  The three sources are the dashboard's: a repository the GitHub App can reach,
  any public git URL, or a Docker image. There is no upload-and-build path for a
  web service: local code is either a static site (\`deploy\`) or it is in a
  repository. A database is created from \`${program} project\` → environment →
  + New database.

  Without --tier the service is created Free. Each account gets one free app;
  once it is in use, create fails without creating anything and lists the paid
  sizes with their prices — pass one with --tier. A free web service sleeps
  after 15 minutes without visitors and wakes on the next visit; paid sizes
  never sleep.

  \`services resize <name|id> --tier <size>\` changes an existing service's size,
  as Settings → Size does in the dashboard: pro (1 GB), pro-max (2 GB),
  pro-ultra (4 GB). It is billed at the new size from now; an app or worker
  redeploys at once and a database restarts. Requires admin on the workspace.

Env options
  --reveal                     Print values, which are masked by default
  --scope <all|prod|uat|dev>   Scope to write (default: the service's
                               environment's; uat = preview)
  --secret                     Mark the variable as a secret on the platform

  Without --scope the variable is written at the scope the service's
  environment reads: DEV in an environment called dev, UAT in uat or a preview,
  PROD in prod. A dev environment never receives PROD-scoped variables, so
  defaulting to PROD there would write a variable the app never sees.

  \`env set KEY\` with no value reads it from a hidden prompt, or from stdin
  when piped — so a credential need not land in your shell history. A value
  that starts with -- goes after a lone --:
    ${program} env set NODE_OPTIONS --service api -- --max-old-space-size=4096

Env import options  (\`env import [file]\`)
  --env <project/environment>  Derive the scope from this environment
                               (default: the service's own)
  --scope <all|prod|uat|dev>   Scope to write, instead of deriving it
  --secret                     Mark every imported variable secret
  --yes                        Skip the preview and the confirmation

  Upserts: keys in the file are written, keys only on the service are left
  alone. Without --scope the scope follows the environment — DEV, UAT or PROD
  for an environment of that name, UAT for a preview, PROD otherwise — because
  a variable written to a scope the environment never reads looks like a
  success and behaves like a missing variable.
  Secrets are guessed from the key name and shown before anything is written.

  With no path it reads the .env in this directory. \`launch\` and
  \`services create\` are the opposite: without a terminal they never pick one up
  unless --dotenv names it, so a stray .env in a CI checkout cannot become
  configuration nobody asked for.

  It is --dotenv and not --env-file because Node owns that name from v20.6: it
  loads the file into its own environment and exits before this CLI starts if
  the path is missing. --env-file is still accepted where Node lets it through.

Env pull options  (\`env pull [file]\`)
  --yes, -y                    Write without asking (required without a terminal)
  --json                       Report the file and the keys written, not values

  Writes the service's variables to [file] (default .env.local) in dotenv
  format, for running the app here with the same configuration. Only the
  variables its environment receives are written. It lists the keys first and
  asks before writing, because the file holds secrets in plain text; it warns
  when the file exists (it is overwritten) and when git would commit it. The
  file is written with mode 0600.

Logs options
  --follow, -f                 Keep printing new lines until Ctrl-C
  --limit <n>                  Without --follow: how many recent lines (default
                               100, at most 500)
  --timestamps                 Prefix each line with when it was printed
  --json                       One JSON object per line (NDJSON)

  A web service's runtime output: what the running app prints, live from its
  container. A build's output is \`deployments logs <id>\`. With --follow it
  starts with the recent lines, reconnects on its own if the link drops, and
  never prints a line twice. Works with an nc_live_ API key too (it needs the
  Deploys scope); --follow then asks for new lines every two seconds.

Db options
  --max-rows <n>               Cap rows returned by a query
  --schema <name>              Schema for describe/export, when not the default
  --format <fmt>               dump: sql|archive · export: csv|json|sql
  --yes                        Skip the prompt on an irreversible statement

  \`db shell\` is a REPL; statements end with ';' and \\dt, \\d, \\q work.
  Queries run as the service's own database user and CAN WRITE. In a terminal,
  DROP, TRUNCATE, ALTER, GRANT/REVOKE and an UPDATE/DELETE with no WHERE are
  confirmed first, in any statement of the input; so is anything the check
  cannot read (an unclosed quote, a DO block). Without a terminal they run, as
  with psql -c; --yes skips the question.
  \`db dump\`/\`db export\` print an expiring download URL on stdout.

  \`db migrate [dir]\` applies the .sql files in [dir] (default: the first of
  naijacloud/migrations, supabase/migrations, migrations) in name order, to a
  Postgres database. Applied files are recorded in public._naijacloud_migrations
  and skipped next time; an applied file that was edited stops the run. All
  pending files run in one transaction, so a failure applies none of them.
  --dry-run                    List what would run; change nothing
  --split                      Allow several transactions when the files are
                               over 100,000 characters together
  \`db migrations [dir]\` lists applied and pending migrations.

Functions options
  --project <name|id>          Project the function belongs to (required)
  --env <environment>          Environment in the project (default: the
                               project's production environment, else prod,
                               else its oldest; list shows one at a time)
  --file <path>                deploy: a .ts/.js/.mjs file, or a folder
  --entry <file>               deploy: the folder's entry file (default index.ts,
                               then index.js, index.mjs)
  --tier <free|starter|pro|pro-max|pro-ultra>
                               deploy: size of the functions runtime, used on
                               the first deploy; without it the runtime is Free
                               while your workspace has its one free runtime
  --limit <n>                  logs: only the last n build log lines
  --yes                        delete: skip the confirmation
  --json                       Machine-readable result on stdout

  A function is a TypeScript or JavaScript file (or folder) exporting a fetch
  handler, Deno.serve or Node-style (export default async function handler(req)).
  A folder's package.json dependencies are installed at build time.

  Without --file, deploy looks for ./<name>.ts, then the Supabase layout
  ./supabase/functions/<name>/, then ./functions/<name>/ and ./<name>/. A file
  is deployed as index.<ext>. A folder is zipped with its package.json,
  deno.json and tsconfig.json, without node_modules, .git, .env files or other
  dotfiles. Code is limited to 20 MB per deploy.

  Names use lower-case letters, numbers and dashes, up to 40 characters. Each
  function gets https://<project>-fn.naijacloud.app/functions/v1/<name>, and
  reads the project's variables. A failed deploy leaves the previous version
  live. Live logs are in the dashboard; logs prints the newest build log.

Import options  (\`import supabase\`)
  --project <name|id>          Project to import into (asked in a terminal)
  --environment <name|id>      Environment in the project (default: the API's)
  --url <https://<ref>.supabase.co>
                               The Supabase project URL
  --service-role-key <key>     Its service-role key (or SUPABASE_SERVICE_ROLE_KEY)
  --db-url <string>            Its Session pooler connection string (or
                               SUPABASE_DB_URL), host *.pooler.supabase.com,
                               port 5432
  --jwt-secret <secret>        Optional: its JWT secret (or SUPABASE_JWT_SECRET).
                               Keeps the project's anon and service_role keys
                               and its users' sessions working after the move
  --access-token <sbp_…>       Optional: a Supabase access token (or
                               SUPABASE_ACCESS_TOKEN). Also carries the auth
                               settings, providers, hooks, email templates,
                               API settings and Edge Functions from Supabase
  --apply                      Run the import; without it this is a dry run
  --name <name>                apply: the new backend's name
  --region <key>               apply: its region (af-west, eu-west)
  --tier <free|dev|pro|pro-max|pro-ultra>
                               apply: its size (default free)
  --rewrite-storage-urls       apply: point stored Supabase Storage URLs at
                               the new storage
  --env-target <service>       apply: write SUPABASE_URL, SUPABASE_ANON_KEY,
                               SUPABASE_SERVICE_ROLE_KEY and DATABASE_URL to
                               this app
  --functions <dir>            apply: Edge Functions to bring (default
                               ./supabase/functions when it exists)
  --json                       Machine-readable result on stdout

  A dry run by default: it reads the Supabase project, changes nothing on
  either side, and prints what it found — tables with row estimates and
  policies, auth users and providers, storage, functions, extensions, and
  what cannot move. --apply then imports it, printing each step; an item that
  fails can be retried on its own with \`import supabase retry <id> <key>\`.
  The keys and the connection string are read from flags, the environment or
  a hidden prompt, and are never printed or saved. Supabase's direct host
  (db.<ref>.supabase.co) is IPv6-only and the Transaction pooler (port 6543)
  cannot copy a database, so both are refused before anything is sent.

Backend options
  --project <name|id>          The project (required for list and create, and
                               to find a backend by name)
  --environment <name|id>      create: environment (asked when there are several)
  --name <name>                create: backend name
  --region <key>               create: region (af-west, eu-west)
  --tier <free|dev|pro|pro-max|pro-ultra>
                               create: size (default free)
  --template <empty|paystack|flutterwave|whatsapp>
                               create: what it starts with (default empty)
  --site-url <url>             urls: set the Site URL (where sign-in, email
                               confirmation and password-reset links land)
  --redirect-urls <a,b>        urls: replace the redirect URLs ("" empties them)
  --add-redirect-url <url>     urls: add one redirect URL
  --remove-redirect-url <url>  urls: remove one redirect URL
  --show-secret                keys: also print the service-role key
  --delete-database            delete: delete its database too (kept otherwise)
  --yes                        delete: skip the confirmation
  --json                       Machine-readable result on stdout

  keys prints the URL and the anon key; the service-role key bypasses
  row-level security, so it is printed only with --show-secret or --json.

  Sign-in URLs must be https (http only for localhost) or an app link like
  myapp://callback. A * matches part of a name, like https://*.myapp.com/**,
  but never a whole site: https://*.com is refused. Changing them restarts
  the backend's auth server. Workspace admins only.

Argus options
  --release <version>          The release your app's SDK reports (or ARGUS_RELEASE)
  --url-prefix <prefix>        sourcemaps: where the files are served (default ~/)
  --dry-run                    sourcemaps: list what would be uploaded, send nothing
  --environment <name>         deploys: default ARGUS_ENVIRONMENT, then production
  --commit <sha>               deploys: the commit that was deployed
  --url <link>                 deploys: a link to the deploy
  --dsn <dsn>                  test: the DSN to check (or ARGUS_DSN / SENTRY_DSN)

  sourcemaps, deploys and whoami authenticate with an upload token in
  ARGUS_UPLOAD_TOKEN (argus_up_…), not your login, so they run in CI. Create one
  in Argus on the source, under Upload tokens; it can only upload maps and
  record deploys for that source. test needs only the DSN.

  Each .map under <dir> is named after its file: dist/assets/app.js.map from
  dist is ~/assets/app.js, which matches https://your-site/assets/app.js. Use
  the same --release as the SDK, or Argus cannot match the maps to errors.

Enterprise options
  --project <name|id>          plan, addons: the project (required)
  --env <project/environment>  failover: the environment (or a bare name with
                               --project)
  --service <name|id>          failover status/switch: one service's protection
  --buckets <a,b>              failover on: the buckets to copy (default: every
                               one of the project's buckets in its home region)
  --auto / --no-auto           failover set: move by itself once the serving
                               region has been down for 15 minutes (never
                               because it is slow)
  --slow-ms <500-60000>        failover set: p95 shown as slow in status
  --slow-window <60-3600>      failover set: ...for this many seconds
  --team <name|id>             buckets: the workspace (default: --project's, or
                               your only one). ls --project lists only the
                               buckets on that project
  --region <key>               buckets: the bucket's region, when not the
                               workspace default
  --env <project/environment>  buckets: take the region from this environment's
                               failover instead (home; edge: serving now)
  --none                       buckets project: take the bucket off any project
  --on / --off                 buckets edge: serve it through the Nigerian Edge
  --images / --no-images       buckets edge: resize images at /_img/w=<width>/
  --resize-cap <n>             buckets edge: most resizes a month (1000+)
  --traffic-cap-gb <n>         buckets edge: most edge traffic a month (0: none)
  --yes                        Skip the confirmation
  --json                       Machine-readable result on stdout

  Enterprise is ₦150,000 a month per project, taken from the wallet by the
  hour, and includes regional failover, the Nigerian Edge and image
  optimisation; on Standard the last two are add-ons. Only the workspace owner
  can change a plan or add-ons. \`plan set\`, \`addons add|rm\`, \`failover
  on|off\` and \`failover switch\` say what they cost or remove and ask first;
  without a terminal they need --yes.

  A bucket must be on the project (\`buckets project <bucket> <project>\`) for
  the project's failover to copy it. \`failover buckets rm\` stops copying and
  keeps both copies. \`buckets edge <bucket>\` shows the edge; with --on, --off
  or a cap it changes it; \`buckets edge <bucket> purge\` clears its cache.

Login options
  --no-browser                 Print the login link without opening a browser
  --email <email>              Log in with a password instead of the browser
  --password <password>        Password, instead of being prompted
  --token <token>              Store a token or an nc_live_ API key (CI)
  --code <code>                Two-factor code (or a recovery code), instead of
                               being prompted. API keys never need one.

Init options
  --name/--output/--index      Manifest values, instead of being prompted
  --spa / --no-spa             Serve the entry file for unmatched paths
  --env <project/environment>  Environment the site will be created in
  --yes                        Accept detected defaults instead of prompting
  --force                      Rewrite an existing naijacloud.json
  --cursor                     Instead of a manifest, write the rules AI tools
                               follow for a Naijacloud Backend:
                               .cursor/rules/naijacloud-backend.mdc and a
                               section of AGENTS.md (env vars, auth, storage,
                               row-level security, schema changes only through
                               migrations). --force replaces an edited rule.

Deploy options
  --name <name>                Site name (first deploy only)
  --output <dir>               Directory to deploy, overriding the manifest
  --index <file>               Entry file, when it is not index.html
  --spa / --no-spa             Serve the entry file for unmatched paths
  --prebuilt                   Skip the manifest's build command
  --new                        Create a new site, ignoring the manifest's serviceId
  --env <project/environment>  Environment to create the site in. Without it the
                               platform places the site itself.
  --yes                        Accept detected defaults instead of prompting
  --no-wait                    Return once queued, without waiting for the build
  --json                       Machine-readable result on stdout

  Configuration is read from naijacloud.json; the first deploy asks for what
  it needs and writes the file, so later runs take no arguments at all.

Redeploy options
  --no-wait                    Return once queued, without waiting for the build
  --json                       Machine-readable result on stdout

  Builds the service's own configured branch — there is no per-deploy branch
  or commit override. Waits by default, and exits non-zero if the build fails,
  so \`${program} redeploy api\` gates a CI job on its own.

Schema options
  --write [path]               Write a local copy and point naijacloud.json at
                               it, for editors that cannot reach the hosted
                               schema (default .naijacloud/schema.json)

Environment
  ${TOKEN_ENV_VAR}            Access token; overrides the stored credentials
  HOSTING_API_BASE_URL         API base URL (default ${DEFAULT_API_BASE_URL})
  HOSTING_API_TIMEOUT_MS       Per-request timeout in ms (default 30000)
  HOSTING_UPLOAD_TIMEOUT_MS    Upload timeout in ms (default 600000)
  NAIJACLOUD_DEPLOY_TIMEOUT_MS Deploy wait timeout in ms (default 900000)
  ARGUS_UPLOAD_TOKEN           Argus upload token (argus_up_…) for argus commands
  ARGUS_API_URL                Argus API (default https://argus-api.naijacloud.com)

Help and exit codes
  ${program} <command> --help  Help for one command (also: ${program} help <command>)

  0 success · 1 the command failed · 2 it was typed wrong (unknown option,
  missing value) · 130 cancelled at a prompt. -- ends the options.

Register with Claude Code
  claude mcp add --transport stdio naijacloud -- ${program} mcp

  Installed as both '${PROGRAM}' and '${ALIAS}'; the two are the same program.
`;
}

const VERSION = CLIENT_VERSION;

interface ParsedArgs {
  flags: Map<string, string>;
  /** Arguments that are not flags or flag values, in order. */
  positionals: string[];
}

/**
 * A mistake in how the command was typed: an unknown or misspelt flag, a flag
 * missing its value, a stray argument. Exits 2, the convention for usage
 * errors, so a script can tell it apart from a command that ran and failed.
 */
class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** What one command accepts. */
interface CommandSpec {
  /** Flags that take no value. */
  booleans?: readonly string[];
  /** Flags that take a value. */
  values?: readonly string[];
  /** Value flags whose value may be omitted (`schema --write`). */
  optionalValues?: readonly string[];
  /** One-letter spellings of boolean flags (`-f` for `--follow`). */
  shorts?: Readonly<Record<string, string>>;
  /** The most positional arguments, subcommand included. */
  maxPositionals: number;
  /** First line(s) of `<command> --help`. */
  synopsis: string;
  /** Sections of the full help shown under it. */
  sections?: readonly string[];
}

const COMMANDS: Record<string, CommandSpec> = {
  login: {
    booleans: ["no-browser"],
    values: ["email", "password", "token", "code"],
    maxPositionals: 0,
    synopsis:
      "login [--no-browser] | [--email <email> [--password <password>] [--code <code>]]\n" +
      "      | [--token <token>]\n\n" +
      "  Opens NaijaCloud in your browser to approve the login, however you sign in\n" +
      "  there (password, Google or GitHub). On a server, open the printed link on any\n" +
      "  device. With --email it asks for your password here instead. You stay logged\n" +
      "  in until you log out, or do not use the CLI for 30 days.",
    sections: ["Login options"],
  },
  logout: {
    maxPositionals: 0,
    synopsis:
      "logout\n\n  Ends this computer's login and deletes it. Your browser and other computers\n" +
      "  stay signed in.",
  },
  whoami: { booleans: ["json"], maxPositionals: 0, synopsis: "whoami [--json]" },
  init: {
    booleans: ["spa", "no-spa", "yes", "force", "json", "cursor"],
    values: ["name", "output", "index", "env"],
    maxPositionals: 1,
    synopsis: "init [dir] [options]",
    sections: ["Init options"],
  },
  launch: {
    booleans: ["no-env-file", "wait", "no-wait"],
    values: ["dotenv", "env-file", "tier"],
    maxPositionals: 1,
    synopsis: "launch [dir] [options]",
    sections: ["Launch options"],
  },
  deploy: {
    booleans: ["spa", "no-spa", "prebuilt", "new", "yes", "wait", "no-wait", "json"],
    values: ["name", "output", "index", "env"],
    maxPositionals: 1,
    synopsis: "deploy [dir] [options]",
    sections: ["Deploy options"],
  },
  redeploy: {
    booleans: ["wait", "no-wait", "json"],
    values: ["service"],
    maxPositionals: 1,
    synopsis: "redeploy [service] [options]",
    sections: ["Redeploy options"],
  },
  project: {
    maxPositionals: 1,
    synopsis:
      "project [name|id]\n\n" +
      "  Interactive: browse a project's environments and services, and act on them,\n" +
      "  including + New service and + New database. Needs a terminal.",
  },
  projects: {
    booleans: ["json"],
    values: ["team", "description", "display-name"],
    maxPositionals: 2,
    synopsis: "projects ls | show <name|id> | create <name> [options]",
    sections: ["Resource options", "Projects create options"],
  },
  environments: {
    booleans: ["json", "yes"],
    values: ["project"],
    maxPositionals: 2,
    synopsis:
      "environments ls --project <p> | create <name> --project <p> | rm <project>/<name>",
    sections: ["Environments options"],
  },
  services: {
    booleans: ["json", "no-env-file", "wait", "no-wait", "secret"],
    values: [
      "project", "env", "repo", "git", "image", "branch", "type", "build", "start", "command",
      "port", "root-dir", "runtime-version", "schedule", "health-check", "region", "tier",
      "dotenv", "env-file", "scope",
    ],
    maxPositionals: 2,
    synopsis:
      "services ls [--project <p>] | show <name|id> | create <name> --env <project/environment> <source> [options] | resize <name|id> --tier <size>",
    sections: ["Resource options", "Services create options"],
  },
  deployments: {
    booleans: ["json", "yes"],
    values: ["service", "project", "limit"],
    maxPositionals: 2,
    synopsis: "deployments ls [--service <s>|--project <p>] | show <id> | logs <id> | cancel <id>",
    sections: ["Resource options"],
  },
  cancel: {
    booleans: ["json", "yes"],
    maxPositionals: 1,
    synopsis:
      "cancel <deployment-id> [--yes] [--json]\n\n" +
      "  Stops an in-flight deployment. To go back to an earlier version, use rollback.",
  },
  rollback: {
    booleans: ["json", "yes", "wait", "no-wait"],
    maxPositionals: 1,
    synopsis:
      "rollback <deployment-id> [--yes] [--no-wait] [--json]\n\n" +
      "  Releases the exact image an earlier successful deployment ran, without\n" +
      "  rebuilding. Find the id with `deployments ls --service <s>`. Waits for it to\n" +
      "  go live and exits non-zero if it does not.",
  },
  env: {
    booleans: ["json", "reveal", "secret", "yes"],
    values: ["service", "project", "scope", "env"],
    shorts: { y: "yes" },
    maxPositionals: 3,
    synopsis: "env ls | set KEY [VALUE] | rm KEY | import [file] | pull [file]   [--service <s>]",
    sections: ["Resource options", "Env options", "Env import options", "Env pull options"],
  },
  logs: {
    booleans: ["json", "follow", "timestamps"],
    values: ["service", "project", "limit"],
    shorts: { f: "follow" },
    maxPositionals: 1,
    synopsis:
      "logs [service] [--follow|-f] [--limit <n>] [--timestamps] [--json]\n\n" +
      "  A web service's runtime logs. Without a service, the one naijacloud.json names.",
    sections: ["Logs options"],
  },
  requests: {
    booleans: ["json"],
    values: ["service", "project", "since", "path", "route", "method", "status", "limit"],
    maxPositionals: 1,
    synopsis:
      "requests [service] [--path <prefix>] [--method <m>] [--status 2xx|3xx|4xx|404|5xx]\n" +
      "         [--since 30m|1h|6h|24h|7d|30d] [--limit <n>] [--json]\n\n" +
      "  A web service's recent requests, newest first, any status: did a webhook or a\n" +
      "  call reach the app, and what did it answer. --path matches paths that start\n" +
      "  with it; --route matches a folded route exactly (/orders/:id). Default: the\n" +
      "  last 24 hours, 50 requests (at most 200). Works with an API key.",
  },
  domains: {
    booleans: ["json", "yes"],
    values: ["service", "project"],
    maxPositionals: 2,
    synopsis:
      "domains ls | add <domain> | verify <domain> | rm <domain>   [--service <s>]\n\n" +
      "  add prints the DNS records to create. verify exits 1 until the domain is ACTIVE.",
    sections: ["Resource options"],
  },
  db: {
    booleans: ["json", "yes", "dry-run", "split"],
    values: ["service", "max-rows", "schema", "format"],
    maxPositionals: 2,
    synopsis:
      "db query <sql> | shell | tables | describe <table> | dump | export <table>   [--service <s>]\n" +
      "     | migrate [dir] [--dry-run] | migrations [dir]",
    sections: ["Resource options", "Db options"],
  },
  functions: {
    booleans: ["json", "yes"],
    values: ["project", "env", "file", "entry", "limit", "tier"],
    maxPositionals: 2,
    synopsis:
      "functions deploy <name> | list | logs <name> | delete <name>   --project <p>\n\n" +
      "  One TypeScript or JavaScript file or folder, one HTTPS URL.",
    sections: ["Functions options"],
  },
  import: {
    booleans: ["json", "apply", "rewrite-storage-urls"],
    values: [
      "project",
      "environment",
      "url",
      "service-role-key",
      "db-url",
      "jwt-secret",
      "access-token",
      "name",
      "region",
      "tier",
      "env-target",
      "functions",
    ],
    maxPositionals: 4,
    synopsis:
      "import supabase [--apply] | supabase status <importId> | supabase retry <importId> <itemKey>\n\n" +
      "  Moves a Supabase project onto a NaijaCloud backend. A dry run unless --apply.",
    sections: ["Import options"],
  },
  backend: {
    booleans: ["json", "yes", "show-secret", "delete-database"],
    values: [
      "project",
      "environment",
      "name",
      "region",
      "tier",
      "template",
      "site-url",
      "redirect-urls",
      "add-redirect-url",
      "remove-redirect-url",
    ],
    maxPositionals: 3,
    synopsis:
      "backend list | create | keys <backend> | open <backend> | delete <backend>\n" +
      "        | urls <backend> [--site-url <url>] [--add-redirect-url <url>] | site-url <backend> <url>   --project <p>",
    sections: ["Backend options"],
  },
  plan: {
    booleans: ["json", "yes"],
    values: ["project"],
    maxPositionals: 2,
    synopsis:
      "plan show | set <standard|enterprise>   --project <p>\n\n" +
      "  Enterprise is ₦150,000 a month from the wallet, by the hour. Owner only.",
    sections: ["Enterprise options"],
  },
  addons: {
    booleans: ["json", "yes"],
    values: ["project"],
    maxPositionals: 2,
    synopsis: "addons ls | add <nigerian-edge|image-optimisation> | rm <addon>   --project <p>",
    sections: ["Enterprise options"],
  },
  failover: {
    booleans: ["json", "yes", "auto", "no-auto"],
    values: ["env", "project", "service", "buckets", "slow-ms", "slow-window"],
    maxPositionals: 3,
    synopsis:
      "failover status | on [--buckets a,b] | off | set | buckets add|rm <bucket>   --env <project/environment>\n\n" +
      "  status and switch take --service <s> instead, for one service's protection.",
    sections: ["Enterprise options"],
  },
  buckets: {
    booleans: ["json", "none", "on", "off", "images", "no-images"],
    values: ["team", "project", "region", "env", "resize-cap", "traffic-cap-gb"],
    maxPositionals: 3,
    synopsis:
      "buckets ls | project <bucket> <project|--none> | edge <bucket> [--on|--off] [options] | edge <bucket> purge",
    sections: ["Enterprise options"],
  },
  argus: {
    booleans: ["json", "dry-run"],
    values: ["release", "url-prefix", "environment", "commit", "url", "dsn"],
    maxPositionals: 3,
    synopsis:
      "argus sourcemaps upload <dir> | deploys new | test | whoami   [--release <v>]\n\n" +
      "  Source maps and deploy markers for Argus, from a build or CI job.",
    sections: ["Argus options"],
  },
  schema: {
    values: ["write"],
    optionalValues: ["write"],
    maxPositionals: 0,
    synopsis: "schema [--write [path]]",
    sections: ["Schema options"],
  },
  mcp: {
    maxPositionals: 0,
    synopsis: "mcp\n\n  Runs the MCP server over stdio, for AI agents.",
    sections: ["Register with Claude Code"],
  },
};
COMMANDS["envs"] = COMMANDS["environments"] as CommandSpec;
COMMANDS["backends"] = COMMANDS["backend"] as CommandSpec;

/** Edit distance, for "did you mean". */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j] as number;
      row[j] = Math.min(
        (row[j] as number) + 1,
        (row[j - 1] as number) + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = current;
    }
  }
  return row[b.length] as number;
}

function suggestion(name: string, known: readonly string[]): string {
  const best = known
    .map((candidate) => ({ candidate, score: distance(name, candidate) }))
    .sort((x, y) => x.score - y.score)[0];
  return best && best.score <= Math.max(2, Math.floor(name.length / 3))
    ? ` (did you mean --${best.candidate}?)`
    : "";
}

/**
 * Parses one command's arguments against what it accepts (TGL-1170).
 *
 *  - `--flag value` / `--flag=value`. A value flag with no value is an error,
 *    so a bare `--service` can never fall back to naijacloud.json's service.
 *  - An unknown flag is an error with a suggestion, never silently dropped:
 *    a misspelt `--servcie api` used to act on the linked service instead.
 *  - `-h` / `--help` anywhere means help; the caller prints it and stops.
 *  - `--` ends the options: everything after it is an argument, so
 *    `env set NODE_OPTIONS -- --max-old-space-size=4096` works.
 *  - Any other `-x` is an error rather than a positional, so `deploy -h`-style
 *    typos cannot become a directory or a project name.
 *  - A token with whitespace in it is an argument even if it starts with `--`
 *    (`db query "-- note\nSELECT 1"`), because no flag name has a space.
 */
function parseArgs(
  command: string,
  args: string[],
  spec: CommandSpec,
): ParsedArgs & { help: boolean } {
  const booleans = new Set(spec.booleans ?? []);
  const values = new Set(spec.values ?? []);
  const optional = new Set(spec.optionalValues ?? []);
  const known = [...booleans, ...values];
  const flags = new Map<string, string>();
  const positionals: string[] = [];
  let help = false;
  let optionsEnded = false;
  const hint = `Run '${programName()} ${command} --help' for usage.`;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;

    if (optionsEnded || arg === "-" || /\s/.test(arg) || /^-\d/.test(arg)) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      optionsEnded = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const short = spec.shorts?.[arg.slice(1)];
    if (short !== undefined && /^-[A-Za-z]$/.test(arg)) {
      flags.set(short, "");
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new UsageError(
        `Unknown option ${arg}. Options are spelled with two dashes; to pass an argument ` +
          `that starts with -, put it after --. ${hint}`,
      );
    }

    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (!booleans.has(name) && !values.has(name)) {
      throw new UsageError(
        `Unknown option --${name} for ${command}${suggestion(name, known)}. ${hint}`,
      );
    }

    if (booleans.has(name)) {
      if (equals !== -1) throw new UsageError(`--${name} takes no value. ${hint}`);
      flags.set(name, "");
      continue;
    }

    if (equals !== -1) {
      flags.set(name, arg.slice(equals + 1));
      continue;
    }
    const next = args[index + 1];
    if (next !== undefined && (!next.startsWith("--") || /\s/.test(next))) {
      flags.set(name, next);
      index += 1;
    } else if (optional.has(name)) {
      flags.set(name, "");
    } else {
      throw new UsageError(
        `--${name} needs a value. For a value that starts with --, write --${name}=<value>. ${hint}`,
      );
    }
  }

  if (!help && positionals.length > spec.maxPositionals) {
    const extra = positionals[spec.maxPositionals];
    throw new UsageError(
      `Unexpected argument '${extra}' for ${command}. Quote a value that has spaces in it. ${hint}`,
    );
  }

  return { flags, positionals, help };
}

/** One titled block of the full help, or "" when there is no such block. */
function helpSection(text: string, title: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line === title || line.startsWith(`${title}  `));
  if (start === -1) return "";
  let end = start + 1;
  while (end < lines.length && (lines[end] === "" || /^\s/.test(lines[end] as string))) end += 1;
  return lines.slice(start, end).join("\n").trimEnd();
}

/** `<command> --help`: its synopsis and the parts of the full help that apply. */
function commandHelp(program: string, command: string): string {
  const spec = COMMANDS[command] as CommandSpec;
  const full = usage(program);
  const sections = (spec.sections ?? [])
    .map((title) => helpSection(full, title))
    .filter((section) => section !== "");
  return (
    `Usage\n  ${program} ${spec.synopsis}\n` +
    (sections.length > 0 ? `\n${sections.join("\n\n")}\n` : "") +
    `\nRun '${program} --help' for every command.\n`
  );
}

/**
 * Reads a `--x` / `--no-x` pair as a tri-state: explicitly on, explicitly off,
 * or unspecified so a lower-priority source (manifest, detection) decides.
 */
function tristate(flags: Map<string, string>, name: string): boolean | undefined {
  if (flags.has(`no-${name}`)) return false;
  if (flags.has(name)) return true;
  return undefined;
}

/** An optional flag value, with empty treated as absent. */
function value(flags: Map<string, string>, name: string): string | undefined {
  return flags.get(name) || undefined;
}

/**
 * The `.env` to seed a new service from.
 *
 * Spelled `--dotenv` because **Node itself owns `--env-file`** from v20.6: it
 * scans for the flag even after the script path, loads that file into
 * `process.env`, and — when the path does not exist — exits with code 9 before
 * a single line of this CLI runs. Neither behaviour is ours to intercept, so the
 * flag that always works has a name Node does not take.
 *
 * `--env-file` is still accepted, because it is the name people reach for and it
 * does work when the file exists. `--dotenv` wins if both are given.
 */
function dotenvFlag(flags: Map<string, string>): string | undefined {
  return value(flags, "dotenv") ?? value(flags, "env-file");
}

/** A positive integer flag, rejected loudly rather than silently ignored. */
function count(flags: Map<string, string>, name: string): number | undefined {
  const raw = flags.get(name);
  if (raw === undefined || raw === "") return undefined;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive whole number, not '${raw}'.`);
  }
  return parsed;
}

/** A number flag that may be 0 or fractional (`--traffic-cap-gb 0`). */
function amount(flags: Map<string, string>, name: string): number | undefined {
  const raw = flags.get(name);
  if (raw === undefined || raw === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a number, not '${raw}'.`);
  }
  return parsed;
}

/**
 * Requires the argument a subcommand cannot run without, naming what it wanted.
 * The message is the only place a user finds the shape of the command without
 * going back to `--help`.
 */
function required(
  argument: string | undefined,
  what: string,
  example: string,
): string {
  if (argument === undefined || argument === "") {
    throw new UsageError(`${what} is required.\n  ${programName()} ${example}`);
  }
  return argument;
}

/** Rejects an unknown or missing subcommand, listing the ones that exist. */
function unknownSubcommand(command: string, subcommand: string | undefined, valid: string[]): Error {
  const listed = valid.join(", ");
  return new UsageError(
    subcommand === undefined
      ? `${command} needs a subcommand: ${listed}.\n  ${programName()} ${command} ${valid[0]}`
      : `Unknown ${command} subcommand '${subcommand}'. Use one of: ${listed}.`,
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const program = programName();

  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    // `help <command>` is that command's help.
    const topic = command === "help" ? rest[0] : undefined;
    if (topic !== undefined && COMMANDS[topic]) {
      process.stdout.write(commandHelp(program, topic));
      return;
    }
    // Asked-for help is the result, so stdout; a bare invocation is a mistake.
    (command === undefined ? process.stderr : process.stdout).write(usage(program));
    process.exitCode = command === undefined ? 2 : 0;
    return;
  }

  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const spec = COMMANDS[command];
  if (spec === undefined) {
    throw new UsageError(
      `Unknown command: ${command}${commandSuggestion(command)}. Run '${program} --help' for the list.`,
    );
  }
  const parsed = parseArgs(command, rest, spec);
  if (parsed.help) {
    process.stdout.write(commandHelp(program, command));
    return;
  }

  switch (command) {
    case "login": {
      const { flags } = parsed;
      const options: Parameters<typeof login>[0] = {};

      const email = flags.get("email");
      const password = flags.get("password");
      const token = flags.get("token");
      const code = flags.get("code");
      if (email) options.email = email;
      if (code) options.code = code;
      if (password) options.password = password;
      if (token !== undefined) options.token = token;
      if (flags.has("no-browser")) options.noBrowser = true;

      await login(options);
      return;
    }

    case "logout":
      await logout();
      return;

    case "whoami": {
      const { flags } = parsed;
      await whoami({ json: flags.has("json") });
      return;
    }

    case "init": {
      const { flags, positionals } = parsed;
      const { init } = await import("./commands/init.js");

      await init({
        dir: positionals[0],
        name: flags.get("name") || undefined,
        output: flags.get("output") || undefined,
        index: flags.get("index") || undefined,
        spa: tristate(flags, "spa"),
        env: value(flags, "env"),
        yes: flags.has("yes"),
        force: flags.has("force"),
        json: flags.has("json"),
        cursor: flags.has("cursor"),
      });
      return;
    }

    case "launch": {
      const { flags, positionals } = parsed;
      const { launch } = await import("./commands/launch.js");

      await launch({
        dir: positionals[0],
        envFile: dotenvFlag(flags),
        noEnvFile: flags.has("no-env-file"),
        wait: tristate(flags, "wait") ?? true,
        tier: value(flags, "tier"),
      });
      return;
    }

    case "deploy": {
      const { flags, positionals } = parsed;
      // Imported lazily so the auth commands never pay to load zod and the
      // archive machinery.
      const { deploy } = await import("./commands/deploy.js");

      await deploy({
        dir: positionals[0],
        name: flags.get("name") || undefined,
        output: flags.get("output") || undefined,
        index: flags.get("index") || undefined,
        spa: tristate(flags, "spa"),
        prebuilt: flags.has("prebuilt"),
        createNew: flags.has("new"),
        env: value(flags, "env"),
        yes: flags.has("yes"),
        json: flags.has("json"),
        wait: tristate(flags, "wait") ?? true,
      });
      return;
    }

    case "redeploy": {
      const { flags, positionals } = parsed;
      const { redeploy } = await import("./commands/deployments.js");

      await redeploy({
        // Positional or --service, so both `redeploy api` and
        // `redeploy --service api` work; neither means "whatever this
        // directory is linked to".
        service: positionals[0] ?? value(flags, "service"),
        wait: tristate(flags, "wait") ?? true,
        json: flags.has("json"),
      });
      return;
    }

    // Singular `project` is the interactive view; plural `projects` is the
    // scriptable listing. The two are different jobs, not two spellings.
    case "project": {
      const { positionals } = parsed;
      const { projectCommand } = await import("./commands/project.js");

      await projectCommand({ reference: positionals[0] });
      return;
    }

    case "projects": {
      const { flags, positionals } = parsed;
      const { projectsCreate, projectsList, projectsShow } = await import(
        "./commands/projects.js"
      );
      const options = { json: flags.has("json") };

      switch (positionals[0]) {
        case "ls":
        case "list":
          await projectsList(options);
          return;
        case "show":
          await projectsShow(
            required(positionals[1], "A project", "projects show <name|id>"),
            options,
          );
          return;
        case "create":
          await projectsCreate(
            required(positionals[1], "A project name", "projects create <name>"),
            {
              ...options,
              team: value(flags, "team"),
              description: value(flags, "description"),
              displayName: value(flags, "display-name"),
            },
          );
          return;
        default:
          throw unknownSubcommand("projects", positionals[0], ["ls", "show", "create"]);
      }
    }

    // Spelled in full, because `env` in this CLI is environment *variables*.
    // The two are different resources and the six extra characters are cheaper
    // than the collision.
    case "environments":
    case "envs": {
      const { flags, positionals } = parsed;
      const { environmentsCreate, environmentsList, environmentsRemove } = await import(
        "./commands/environments.js"
      );
      const json = flags.has("json");
      const project = value(flags, "project");

      switch (positionals[0]) {
        case "ls":
        case "list":
          await environmentsList({ project, json });
          return;
        case "create":
          await environmentsCreate(
            required(positionals[1], "An environment name", "environments create <name> --project <p>"),
            { project, json },
          );
          return;
        case "rm":
        case "remove":
          await environmentsRemove(
            required(positionals[1], "An environment", "environments rm <project>/<name>"),
            { yes: flags.has("yes"), json },
          );
          return;
        default:
          throw unknownSubcommand("environments", positionals[0], ["ls", "create", "rm"]);
      }
    }

    case "services": {
      const { flags, positionals } = parsed;
      const { servicesCreate, servicesList, servicesResize, servicesShow } = await import(
        "./commands/services.js"
      );
      const options = { json: flags.has("json"), project: value(flags, "project") };

      switch (positionals[0]) {
        case "ls":
        case "list":
          await servicesList(options);
          return;
        case "show":
          await servicesShow(
            required(positionals[1], "A service", "services show <name|id>"),
            options,
          );
          return;
        case "create":
          await servicesCreate(
            required(
              positionals[1],
              "A service name",
              "services create <name> --env <project>/<environment> --repo owner/repo|--git <url>|--image <ref>",
            ),
            {
              env: value(flags, "env"),
              repo: value(flags, "repo"),
              git: value(flags, "git"),
              image: value(flags, "image"),
              command: value(flags, "command"),
              branch: value(flags, "branch"),
              type: value(flags, "type"),
              build: value(flags, "build"),
              start: value(flags, "start"),
              port: value(flags, "port"),
              rootDir: value(flags, "root-dir"),
              runtimeVersion: value(flags, "runtime-version"),
              schedule: value(flags, "schedule"),
              healthCheck: value(flags, "health-check"),
              region: value(flags, "region"),
              tier: value(flags, "tier"),
              envFile: dotenvFlag(flags),
              noEnvFile: flags.has("no-env-file"),
              scope: value(flags, "scope"),
              secret: flags.has("secret"),
              wait: tristate(flags, "wait") ?? true,
              json: flags.has("json"),
            },
          );
          return;
        case "resize":
        case "size":
          await servicesResize(
            required(positionals[1], "A service", "services resize <name|id> --tier <size>"),
            { tier: value(flags, "tier"), json: flags.has("json") },
          );
          return;
        default:
          throw unknownSubcommand("services", positionals[0], ["ls", "show", "create", "resize"]);
      }
    }

    case "deployments": {
      const { flags, positionals } = parsed;
      const { deploymentsCancel, deploymentsList, deploymentsLogs, deploymentsShow } =
        await import("./commands/deployments.js");
      const json = flags.has("json");

      switch (positionals[0]) {
        case "ls":
        case "list":
          await deploymentsList({
            service: value(flags, "service"),
            project: value(flags, "project"),
            limit: count(flags, "limit"),
            json,
          });
          return;
        case "show":
          await deploymentsShow(
            required(positionals[1], "A deployment id", "deployments show <id>"),
            json,
          );
          return;
        case "logs":
          await deploymentsLogs(
            required(positionals[1], "A deployment id", "deployments logs <id>"),
            { limit: count(flags, "limit"), json },
          );
          return;
        case "cancel":
          await deploymentsCancel(
            required(positionals[1], "A deployment id", "deployments cancel <id>"),
            { yes: flags.has("yes"), json },
          );
          return;
        default:
          throw unknownSubcommand("deployments", positionals[0], ["ls", "show", "logs", "cancel"]);
      }
    }

    // Top-level alias. Cancelling is urgent by nature — a build is burning
    // minutes while you look up the subcommand — so it gets the short spelling.
    case "cancel": {
      const { flags, positionals } = parsed;
      const { deploymentsCancel } = await import("./commands/deployments.js");

      await deploymentsCancel(required(positionals[0], "A deployment id", "cancel <id>"), {
        yes: flags.has("yes"),
        json: flags.has("json"),
      });
      return;
    }

    case "rollback": {
      const { flags, positionals } = parsed;
      const { rollback } = await import("./commands/deployments.js");
      await rollback(required(positionals[0], "A deployment id", "rollback <deployment-id>"), {
        yes: flags.has("yes"),
        json: flags.has("json"),
        wait: tristate(flags, "wait") ?? true,
      });
      return;
    }

    case "env": {
      const { flags, positionals } = parsed;
      const { envList, envRemove, envSet } = await import("./commands/env.js");
      const service = value(flags, "service");
      const json = flags.has("json");

      switch (positionals[0]) {
        case "ls":
        case "list":
          await envList({
            service,
            project: value(flags, "project"),
            env: value(flags, "env"),
            reveal: flags.has("reveal"),
            json,
          });
          return;
        case "set":
          await envSet(
            required(positionals[1], "A variable name", "env set KEY [VALUE]"),
            // Absent on purpose is a supported case: envSet then reads the
            // value from a hidden prompt or from stdin.
            positionals[2],
            {
              service,
              project: value(flags, "project"),
              env: value(flags, "env"),
              scope: value(flags, "scope"),
              secret: flags.has("secret"),
              json,
            },
          );
          return;
        case "rm":
        case "remove":
          await envRemove(required(positionals[1], "A variable name", "env rm KEY"), {
            service,
            project: value(flags, "project"),
            env: value(flags, "env"),
            yes: flags.has("yes"),
            json,
          });
          return;
        case "import": {
          const { envImport } = await import("./commands/env-import.js");
          await envImport(positionals[1], {
            service,
            project: value(flags, "project"),
            env: value(flags, "env"),
            scope: value(flags, "scope"),
            secret: flags.has("secret"),
            yes: flags.has("yes"),
            json,
          });
          return;
        }
        case "pull": {
          if (positionals[2] !== undefined) {
            throw new UsageError(
              `Unexpected argument '${positionals[2]}' for env pull. It takes one file.\n` +
                `  ${programName()} env pull [file] --service <name|id>`,
            );
          }
          const { envPull } = await import("./commands/env.js");
          await envPull(positionals[1], {
            service,
            project: value(flags, "project"),
            env: value(flags, "env"),
            yes: flags.has("yes"),
            json,
          });
          return;
        }
        default:
          throw unknownSubcommand("env", positionals[0], ["ls", "set", "rm", "import", "pull"]);
      }
    }

    case "logs": {
      const { flags, positionals } = parsed;
      const { logs } = await import("./commands/logs.js");
      const named = positionals[0];
      const flagged = value(flags, "service");
      if (named !== undefined && flagged !== undefined && named !== flagged) {
        throw new UsageError(`Name the service once: '${named}' or --service ${flagged}, not both.`);
      }
      await logs({
        service: named ?? flagged,
        project: value(flags, "project"),
        follow: flags.has("follow"),
        limit: count(flags, "limit"),
        timestamps: flags.has("timestamps"),
        json: flags.has("json"),
      });
      return;
    }

    case "requests": {
      const { flags, positionals } = parsed;
      const { requests } = await import("./commands/requests.js");
      const named = positionals[0];
      const flagged = value(flags, "service");
      if (named !== undefined && flagged !== undefined && named !== flagged) {
        throw new UsageError(`Name the service once: '${named}' or --service ${flagged}, not both.`);
      }
      await requests({
        service: named ?? flagged,
        project: value(flags, "project"),
        since: value(flags, "since"),
        path: value(flags, "path"),
        route: value(flags, "route"),
        method: value(flags, "method"),
        status: value(flags, "status"),
        limit: count(flags, "limit"),
        json: flags.has("json"),
      });
      return;
    }

    case "domains": {
      const { flags, positionals } = parsed;
      const { domainsAdd, domainsList, domainsRemove, domainsVerify } = await import(
        "./commands/domains.js"
      );
      const service = value(flags, "service");
      const json = flags.has("json");

      switch (positionals[0]) {
        case "ls":
        case "list":
          await domainsList({ service, project: value(flags, "project"), json });
          return;
        case "add":
          await domainsAdd(
            required(positionals[1], "A domain", "domains add app.example.com"),
            { service, project: value(flags, "project"), json },
          );
          return;
        case "verify":
          await domainsVerify(
            required(positionals[1], "A domain", "domains verify app.example.com"),
            { service, project: value(flags, "project"), json },
          );
          return;
        case "rm":
        case "remove":
          await domainsRemove(
            required(positionals[1], "A domain", "domains rm app.example.com"),
            { service, project: value(flags, "project"), json, yes: flags.has("yes") },
          );
          return;
        default:
          throw unknownSubcommand("domains", positionals[0], ["ls", "add", "verify", "rm"]);
      }
    }

    case "plan": {
      const { flags, positionals } = parsed;
      const { planSet, planShow } = await import("./commands/plan.js");
      const options = { project: value(flags, "project"), json: flags.has("json") };

      switch (positionals[0]) {
        case "show":
          await planShow(options);
          return;
        case "set":
          await planSet(
            required(positionals[1], "A plan", "plan set enterprise --project <p>"),
            { ...options, yes: flags.has("yes") },
          );
          return;
        default:
          throw unknownSubcommand("plan", positionals[0], ["show", "set"]);
      }
    }

    case "addons": {
      const { flags, positionals } = parsed;
      const { addonsAdd, addonsList, addonsRemove } = await import("./commands/plan.js");
      const options = { project: value(flags, "project"), json: flags.has("json"), yes: flags.has("yes") };

      switch (positionals[0]) {
        case "ls":
        case "list":
          await addonsList(options);
          return;
        case "add":
          await addonsAdd(required(positionals[1], "An add-on", "addons add nigerian-edge --project <p>"), options);
          return;
        case "rm":
        case "remove":
          await addonsRemove(required(positionals[1], "An add-on", "addons rm nigerian-edge --project <p>"), options);
          return;
        default:
          throw unknownSubcommand("addons", positionals[0], ["ls", "add", "rm"]);
      }
    }

    case "failover": {
      const { flags, positionals } = parsed;
      const failover = await import("./commands/failover.js");
      const options = { env: value(flags, "env"), project: value(flags, "project"), json: flags.has("json") };
      const yes = flags.has("yes");

      switch (positionals[0]) {
        case "status":
          await failover.failoverStatus({ ...options, service: value(flags, "service") });
          return;
        case "on":
          await failover.failoverOn({ ...options, buckets: failover.parseBucketList(value(flags, "buckets")), yes });
          return;
        case "off":
          await failover.failoverOff({ ...options, yes });
          return;
        case "set":
          await failover.failoverSet({
            ...options,
            auto: tristate(flags, "auto"),
            slowMs: count(flags, "slow-ms"),
            slowWindow: count(flags, "slow-window"),
          });
          return;
        case "switch":
          await failover.failoverSwitch({ ...options, service: value(flags, "service"), yes });
          return;
        case "buckets": {
          const example = "failover buckets add <bucket> --env <project>/<environment>";
          switch (positionals[1]) {
            case "add":
              await failover.failoverBucketAdd(required(positionals[2], "A bucket", example), options);
              return;
            case "rm":
            case "remove":
              await failover.failoverBucketRemove(
                required(positionals[2], "A bucket", "failover buckets rm <bucket> --env <project>/<environment>"),
                options,
              );
              return;
            default:
              throw unknownSubcommand("failover buckets", positionals[1], ["add", "rm"]);
          }
        }
        default:
          throw unknownSubcommand("failover", positionals[0], ["status", "on", "off", "set", "switch", "buckets"]);
      }
    }

    case "buckets": {
      const { flags, positionals } = parsed;
      const { bucketsEdge, bucketsEdgePurge, bucketsList, bucketsProject } = await import(
        "./commands/buckets.js"
      );
      const options = {
        team: value(flags, "team"),
        project: value(flags, "project"),
        region: value(flags, "region"),
        env: value(flags, "env"),
        json: flags.has("json"),
      };

      switch (positionals[0]) {
        case "ls":
        case "list":
          await bucketsList(options);
          return;
        case "project":
          await bucketsProject(
            required(positionals[1], "A bucket", "buckets project <bucket> <project>"),
            positionals[2],
            { ...options, none: flags.has("none") },
          );
          return;
        case "edge": {
          const bucket = required(positionals[1], "A bucket", "buckets edge <bucket>");
          if (positionals[2] === "purge") {
            await bucketsEdgePurge(bucket, options);
            return;
          }
          if (positionals[2] !== undefined) {
            throw new UsageError(
              `Unknown buckets edge action '${positionals[2]}'. Use purge, or flags to change the edge.`,
            );
          }
          if (flags.has("on") && flags.has("off")) throw new UsageError("Pass --on or --off, not both.");
          await bucketsEdge(bucket, {
            ...options,
            edge: flags.has("off") ? false : flags.has("on") ? true : undefined,
            images: tristate(flags, "images"),
            resizeCap: count(flags, "resize-cap"),
            trafficCapGb: amount(flags, "traffic-cap-gb"),
          });
          return;
        }
        default:
          throw unknownSubcommand("buckets", positionals[0], ["ls", "project", "edge"]);
      }
    }

    case "db": {
      const { flags, positionals } = parsed;
      const { dbDescribe, dbDump, dbExport, dbQuery, dbShell, dbTables } = await import(
        "./commands/db.js"
      );
      if (positionals[0] === "migrate" || positionals[0] === "migrations") {
        const { dbMigrate, dbMigrations } = await import("./commands/migrate.js");
        const migrateOptions = {
          service: value(flags, "service"),
          json: flags.has("json"),
          yes: flags.has("yes"),
          dryRun: flags.has("dry-run"),
          split: flags.has("split"),
        };
        await (positionals[0] === "migrate" ? dbMigrate : dbMigrations)(positionals[1], migrateOptions);
        return;
      }
      const options = {
        service: value(flags, "service"),
        json: flags.has("json"),
        maxRows: count(flags, "max-rows"),
        schema: value(flags, "schema"),
        format: value(flags, "format"),
        yes: flags.has("yes"),
      };

      switch (positionals[0]) {
        case "query":
          await dbQuery(
            required(positionals[1], "A statement", 'db query "SELECT 1"'),
            options,
          );
          return;
        case "shell":
          await dbShell(options);
          return;
        case "tables":
          await dbTables(options);
          return;
        case "describe":
          await dbDescribe(
            required(positionals[1], "A table", "db describe <table>"),
            options,
          );
          return;
        case "dump":
          await dbDump(options);
          return;
        case "export":
          await dbExport(
            required(positionals[1], "A table", "db export <table>"),
            options,
          );
          return;
        default:
          throw unknownSubcommand("db", positionals[0], [
            "query",
            "shell",
            "tables",
            "describe",
            "dump",
            "export",
            "migrate",
            "migrations",
          ]);
      }
    }

    case "functions": {
      const { flags, positionals } = parsed;
      const { functionsDelete, functionsDeploy, functionsList, functionsLogs } = await import(
        "./commands/functions.js"
      );
      const json = flags.has("json");
      const env = value(flags, "env");
      const project = (example: string): string =>
        required(value(flags, "project"), "--project", example);

      switch (positionals[0]) {
        case "deploy": {
          const name = required(positionals[1], "A function name", "functions deploy <name> --project <p>");
          await functionsDeploy(name, {
            project: project(`functions deploy ${name} --project <p>`),
            env,
            file: value(flags, "file"),
            entry: value(flags, "entry"),
            tier: value(flags, "tier"),
            json,
            args: rest,
          });
          return;
        }
        case "ls":
        case "list":
          await functionsList({ project: project("functions list --project <p>"), env, json });
          return;
        case "logs": {
          const name = required(positionals[1], "A function name", "functions logs <name> --project <p>");
          await functionsLogs(name, {
            project: project(`functions logs ${name} --project <p>`),
            env,
            limit: count(flags, "limit"),
            json,
          });
          return;
        }
        case "delete":
        case "rm": {
          const name = required(positionals[1], "A function name", "functions delete <name> --project <p>");
          await functionsDelete(name, {
            project: project(`functions delete ${name} --project <p>`),
            env,
            yes: flags.has("yes"),
            json,
          });
          return;
        }
        default:
          throw unknownSubcommand("functions", positionals[0], ["deploy", "list", "logs", "delete"]);
      }
    }

    case "import": {
      const { flags, positionals } = parsed;
      if (positionals[0] !== "supabase") throw unknownSubcommand("import", positionals[0], ["supabase"]);
      const supabase = await import("./commands/supabase-import.js");
      const json = flags.has("json");
      switch (positionals[1]) {
        case undefined:
          await supabase.importSupabase({
            project: value(flags, "project"),
            environment: value(flags, "environment"),
            url: value(flags, "url"),
            serviceRoleKey: value(flags, "service-role-key"),
            dbUrl: value(flags, "db-url"),
            jwtSecret: value(flags, "jwt-secret"),
            accessToken: value(flags, "access-token"),
            apply: flags.has("apply"),
            name: value(flags, "name"),
            region: value(flags, "region"),
            tier: value(flags, "tier"),
            rewriteStorageUrls: flags.has("rewrite-storage-urls"),
            envTarget: value(flags, "env-target"),
            functions: value(flags, "functions"),
            json,
            cwd: process.cwd(),
          });
          return;
        case "status":
          await supabase.importSupabaseStatus(
            required(positionals[2], "An import id", "import supabase status <importId>"),
            { json },
          );
          return;
        case "retry":
          await supabase.importSupabaseRetry(
            required(positionals[2], "An import id", "import supabase retry <importId> <itemKey>"),
            required(positionals[3], "An item key", "import supabase retry <importId> <itemKey>"),
            { json },
          );
          return;
        default:
          throw unknownSubcommand("import supabase", positionals[1], ["status", "retry"]);
      }
    }

    case "backend":
    case "backends": {
      const { flags, positionals } = parsed;
      const backends = await import("./commands/backends.js");
      const json = flags.has("json");
      const project = value(flags, "project");
      const backend = (verb: string): string =>
        required(positionals[1], "A backend", `backend ${verb} <name|id> --project <p>`);

      switch (positionals[0]) {
        case "ls":
        case "list":
          await backends.backendList({
            project: required(project, "--project", "backend list --project <p>"),
            json,
          });
          return;
        case "create":
          await backends.backendCreate({
            project: required(project, "--project", "backend create --project <p> --name <n> [--region <r>]"),
            environment: value(flags, "environment"),
            name: value(flags, "name"),
            region: value(flags, "region"),
            tier: value(flags, "tier"),
            template: value(flags, "template"),
            json,
          });
          return;
        case "keys":
          await backends.backendKeys(backend("keys"), { project, showSecret: flags.has("show-secret"), json });
          return;
        case "open":
          await backends.backendOpen(backend("open"), { project, json });
          return;
        case "delete":
        case "rm":
          await backends.backendDelete(backend("delete"), {
            project,
            yes: flags.has("yes"),
            deleteDatabase: flags.has("delete-database"),
            json,
          });
          return;
        case "urls":
          await backends.backendUrls(backend("urls"), {
            project,
            siteUrl: value(flags, "site-url"),
            redirectUrls: flags.get("redirect-urls"),
            addRedirectUrl: value(flags, "add-redirect-url"),
            removeRedirectUrl: value(flags, "remove-redirect-url"),
            json,
          });
          return;
        case "site-url":
          await backends.backendUrls(backend("site-url"), {
            project,
            siteUrl: required(positionals[2], "A URL", "backend site-url <name|id> <url> --project <p>"),
            redirectUrls: undefined,
            addRedirectUrl: undefined,
            removeRedirectUrl: undefined,
            json,
          });
          return;
        default:
          throw unknownSubcommand("backend", positionals[0], [
            "list",
            "create",
            "keys",
            "open",
            "delete",
            "urls",
            "site-url",
          ]);
      }
    }

    case "argus": {
      const { flags, positionals } = parsed;
      const { argusDeploysNew, argusSourcemapsUpload, argusTest, argusWhoami } = await import(
        "./commands/argus.js"
      );
      const json = flags.has("json");
      const release = value(flags, "release");

      switch (positionals[0]) {
        case "sourcemaps":
          if (positionals[1] !== "upload") {
            throw unknownSubcommand("argus sourcemaps", positionals[1], ["upload"]);
          }
          await argusSourcemapsUpload(
            required(positionals[2], "A folder", "argus sourcemaps upload ./dist --release 1.4.2"),
            { release, urlPrefix: value(flags, "url-prefix"), dryRun: flags.has("dry-run"), json },
          );
          return;
        case "deploys":
          if (positionals[1] !== "new") {
            throw unknownSubcommand("argus deploys", positionals[1], ["new"]);
          }
          await argusDeploysNew({
            release,
            environment: value(flags, "environment"),
            commit: value(flags, "commit"),
            url: value(flags, "url"),
            json,
          });
          return;
        case "test":
          await argusTest({ dsn: value(flags, "dsn"), json });
          return;
        case "whoami":
          await argusWhoami(json);
          return;
        default:
          throw unknownSubcommand("argus", positionals[0], ["sourcemaps", "deploys", "test", "whoami"]);
      }
    }

    case "schema": {
      const { flags } = parsed;
      const { schemaCommand } = await import("./commands/schema.js");
      schemaCommand({ write: flags.get("write") });
      return;
    }

    case "mcp": {
      // Imported lazily so `login`/`logout`/`whoami` never pay to load the MCP SDK.
      const { startMcpServer } = await import("./mcp/server.js");
      await startMcpServer();
      // The stdio transport keeps the process alive; returning here is correct.
      return;
    }

    default:
      throw new UsageError(`Unknown command: ${command}. Run '${program} --help' for the list.`);
  }
}

/** "did you mean" for a mistyped command. */
function commandSuggestion(command: string): string {
  const best = Object.keys(COMMANDS)
    .map((candidate) => ({ candidate, score: distance(command, candidate) }))
    .sort((x, y) => x.score - y.score)[0];
  return best && best.score <= 2 ? ` (did you mean ${best.candidate}?)` : "";
}

/** Resolves once everything already written to `stream` has been handed to the OS. */
function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => stream.write("", () => resolve()));
}

main()
  .catch((error: unknown) => {
    // Backing out of a prompt is an answer, not a failure: nothing to report.
    // Still non-zero (130, as for an interrupted command) so a wrapper script can
    // tell a finished run from an abandoned one.
    if (isCancelled(error)) {
      process.exitCode = 130;
      return;
    }
    // Already printed in the command's own form (functions deploy's ✗ steps).
    if (error instanceof Error && (error as { reported?: unknown }).reported === true) {
      process.exitCode = 1;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  })
  .then(async () => {
    // `mcp` is the one command whose work goes on after main() returns.
    if (process.argv[2] === "mcp") return;
    // Every other command is done, so exit instead of waiting for the event
    // loop to empty. `redeploy` once printed RUNNING and the URL and then sat
    // for ten minutes on something still holding the loop open (TGL-2020),
    // which hangs a CI job that gates on it. Flush first: on macOS a pipe is
    // written asynchronously, and exiting early would cut off --json output.
    await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
    process.exit();
  });
