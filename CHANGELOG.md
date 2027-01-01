# Changelog

All notable changes to `@naijacloud/cli` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Releases before 1.2.0
are described by their GitHub release notes.

## [Unreleased]

### Added

- `login` opens NaijaCloud in your browser to approve the login, so accounts
  that sign in with Google or GitHub can use the CLI. On a server, open the
  printed link on any device; `--no-browser` only prints it. `--email` still
  logs in with a password, and `--token` with an API key.

### Changed

- A login no longer ends after 7 days. It lasts for as long as you use it, and
  ends after 30 days without use. Logins are listed in Settings → Your account,
  where each can be signed out on its own.
- `logout` ends the login on NaijaCloud instead of only deleting the file. Other
  computers and your browser stay signed in.

## [1.18.0] - 2026-12-22

### Added

- MCP tool `get_service_logs`: what a running service prints, on the local and
  the hosted server. Agents could only read a deployment's build and startup
  before. Poll with `after` to watch for new lines.
- `logs` and `logs -f` work with an `nc_live_` API key (with the Deploys
  scope). With a key, `-f` asks for new lines every two seconds.

## [1.17.0] - 2026-12-21

### Added

- `backend urls` and `backend site-url` (TGL-3607): show and set where a
  Backend's sign-in sends people back to, its Site URL and redirect URLs.

## [1.16.0] - 2026-12-19

### Added

- `db migrate [dir]` and the MCP tool `run_migrations` (TGL-1527): apply `.sql`
  migration files to a Postgres database or a backend's database. Pending files
  run in one transaction through the database console, so a failure applies
  none of them and names the file that failed. Applied files are recorded in
  `public._naijacloud_migrations` (name, checksum, applied_at) and skipped next
  time; an applied file whose contents changed stops the run. `--dry-run` /
  `dry_run` lists what would run. `--split` / `split` allows several
  transactions when the files are over the 100,000-character request limit.
  Also `db migrations [dir]` and the MCP tool `list_migrations`.
- `init --cursor`: writes `.cursor/rules/naijacloud-backend.mdc` and a section of
  `AGENTS.md` telling AI coding tools how to use a Naijacloud Backend (its
  environment variables, auth, storage, row-level security, and schema changes
  only through migrations). The rule is also in `templates/cursor/`.
- Every API request says which client sent it: `X-NC-Client: njc-cli/<v>`,
  `njc-mcp/<v>` from `njc mcp`, `njc-mcp-remote/<v>` from the hosted server.
- `server.json` and `mcpName` for the official MCP registry.

## [1.15.0] - 2026-12-12

### Added

- `@naijacloud/cli/mcp/remote`: the MCP server as a library, for NaijaCloud to
  host at `https://mcp.naijacloud.com/mcp` (TGL-3202). Each request runs as its
  own caller: the token and API address come with the request, and no
  credentials file or device id on the host is read or written. Every tool is
  offered except `deploy_function`, which reads local files.

## [1.14.0] - 2026-12-07

### Added

- `import supabase`: move a Supabase project (Postgres, auth users, storage,
  Edge Functions) onto a NaijaCloud backend. A dry run by default that prints
  what it found — tables with row estimates and policies, auth users and
  providers, storage, functions, extensions, what cannot move — and `--apply`
  imports it (`--name`, `--region`, `--tier`, `--rewrite-storage-urls`,
  `--env-target`, `--functions`), printing each step. The direct host and the
  Transaction pooler are refused before anything is sent. Also `import
  supabase status <id>` and `import supabase retry <id> <itemKey>`. Needs an
  API with `/v1/supabase-imports`.
- `import supabase --jwt-secret` (or `SUPABASE_JWT_SECRET`) keeps the project's
  anon and service_role keys and its users' sessions working after the move;
  `--access-token` (or `SUPABASE_ACCESS_TOKEN`, a Supabase `sbp_` token) also
  carries the auth settings, providers, hooks, email templates, API settings
  and Edge Functions. Both are optional, read from the flag or the
  environment, sent once and never printed. The MCP dry-run tool takes them
  too.
- `backend list|create|keys|open|delete`. `--region` and `--tier` are
  optional (the API picks defaults). The keys come with the backend; the
  service-role key is printed only with `--show-secret` or `--json`, and only
  a workspace admin can read it. Needs an API with `/v1/backends`.
- MCP tools `create_backend` (needs `confirm: true`), `get_backend_keys` and
  `import_supabase_dry_run` (never starts an import).

## [1.13.0] - 2026-11-30

### Added

- `services resize <name|id> --tier <starter|pro|pro-max|pro-ultra>` (alias
  `services size`): change an existing service's size, as Settings → Size
  does in the dashboard. Billed at the new size from now; an app or worker
  redeploys at once and a database restarts. Needs an API with
  `PUT /v1/services/{id}/size`.
- MCP tool `resize_service` (needs `confirm: true`; without it, it returns
  the new size's price and changes nothing).

### Changed

- Failover help and MCP text: automatic failover moves only after the serving
  region has been down for 15 minutes, never because it is slow. `--slow-ms`
  and `--slow-window` now only set what `failover status` shows as slow.

## [1.12.0] - 2026-11-30

### Added

- Enterprise projects from the CLI (TGL-3188). Needs an API with the
  Enterprise `/v1` routes.
  - `plan show|set <standard|enterprise> --project <p>`: a project's plan.
    Enterprise is ₦150,000 a month from the wallet, by the hour; `set` says
    so and asks first.
  - `addons ls|add|rm <nigerian-edge|image-optimisation> --project <p>`.
  - `failover status|on|off|set --env <project/environment>`: an
    environment's regional failover — its cost and blockers, which buckets
    are copied, `on --buckets a,b`, and `set --auto/--no-auto --slow-ms
    --slow-window`. `failover buckets add|rm <bucket>` copies one more bucket
    or stops copying one (both copies kept). `failover status|switch
    --service <s>` shows one service's protection and starts a planned
    switch or fail-back.
  - `buckets ls`, `buckets project <bucket> <project|--none>` (put a bucket
    on a project's bill, so its failover can copy it) and `buckets edge
    <bucket> [--on|--off] [--images|--no-images] [--resize-cap n]
    [--traffic-cap-gb n] | purge` (its Nigerian Edge). `--team` and
    `--region` pick the workspace and region.
  - `plan set`, `addons add|rm`, `failover on|off` and `failover switch` ask
    first and, without a terminal, refuse unless given `--yes`.
- MCP tools for the same: `get_project_plan`, `set_project_plan`,
  `list_project_addons`, `add_project_addon`, `remove_project_addon`,
  `get_failover`, `get_service_failover`, `turn_on_failover`,
  `turn_off_failover`, `update_failover_settings`, `switch_failover_region`,
  `add_failover_bucket`, `remove_failover_bucket`, `list_buckets`,
  `set_bucket_project`, `get_bucket_edge`, `set_bucket_edge` and
  `purge_bucket_edge`. The ones that start a fee, delete a standby or move
  regions need `confirm: true`, and without it return the cost instead.
  The bucket tools take `environmentId` to default the region from that
  environment's failover; `list_buckets` returns each bucket's `projectId` and
  filters on `projectId`.
- `buckets ls` shows each bucket's project, and `--project` lists only that
  project's buckets. `buckets` commands take `--env <project/environment>` to
  default `--region` from its failover: the home region for `ls` and
  `project`, the region serving now for `edge`.
- `plan set standard` (and `set_project_plan` without `confirm`) warns that
  the project's bucket edge addresses stop serving unless it has the Nigerian
  Edge add-on, and that a failover already on keeps running but cannot be
  turned on again once off.
- `failover status` shows region keys (`af-west`) next to region names.

## [1.11.0] - 2026-11-28

### Added

- `requests [service]`: a web service's recent requests, newest first, any
  status — method, status, time taken and path. Filter with `--path <prefix>`,
  `--route <route>`, `--method`, `--status 2xx|3xx|4xx|404|5xx`,
  `--since 30m|1h|6h|24h|7d|30d` and `--limit` (up to 200). Shows whether a
  webhook or a call reached the app when its own logs say nothing. Works with
  an API key.
- MCP tool `get_service_requests`, the same list for agents.

## [1.10.0] - 2026-11-23

### Added

- `--tier pro-ultra`: the new Pro Ultra size, 4 GB of memory and 2 vCPU, for
  apps, cron jobs, workers, functions and databases (`services create`,
  `functions deploy`, and the MCP tools). Redis and Valkey stop at Pro Max;
  the API refuses Pro Ultra for them.

## [1.9.1] - 2026-11-21

### Fixed

- `naijacloud db query` crashed with "Cannot read properties of undefined
  (reading 'length')" on every statement that returned a row, with or without
  `--json`. Since the move to the public `/v1` API the server returns each row
  as a plain array, and the CLI still read the old `{ cells: [...] }` shape.
  The grid, `--json` and the MySQL/MariaDB trailing-row cleanup now read the
  `/v1` shape. Affects 1.8.1 and 1.9.0.

## [1.9.0] - 2026-11-19

### Added

- `naijacloud logs [service]`, a web service's runtime logs — what the running
  app prints, from the same stream as the dashboard's Logs tab (TGL-1551):
  - without `--follow` it prints the last 100 lines and exits (`--limit` up
    to 500);
  - `--follow` (`-f`) prints the recent lines and keeps following until Ctrl-C,
    reconnecting on its own when the link drops and never printing a line twice;
  - `--timestamps` puts each line after its time; `--json` prints one JSON
    object per line.
  It takes the login session, not an `nc_live_` API key, which the log stream
  does not accept, and needs Node.js 22 or newer for its WebSocket client.
- `naijacloud env pull [file]` writes a service's variables to `.env.local` (or
  `file`) in dotenv format, for running the app locally (TGL-1551). Only the
  variables the service's environment receives are written. It lists the keys
  and asks before writing, warns when the file exists or git would commit it,
  needs `--yes` (`-y`) without a terminal, and writes the file with mode 0600.
- `services create --type worker`, and `type: "worker"` in the MCP
  `create_service` tool, for background workers (Celery, Sidekiq, queue
  consumers): no port, no URL, a required `--start` for a repository and a paid
  `--tier`. Needs a control plane with the `WORKER` service type.

## [1.8.1] - 2026-11-02

### Fixed

- Every command except `mcp` now exits as soon as it finishes, after flushing
  its output. `redeploy` had printed `RUNNING` and the URL and then kept
  running for minutes, which hung CI jobs gating on `redeploy --wait`
  (TGL-2020).

## [1.8.0] - 2026-10-28

### Added

- `naijacloud functions`, for Functions: one TypeScript or JavaScript file (or
  folder) exporting a fetch handler, Deno.serve or Node-style, with its own
  HTTPS URL (TGL-1758):
  - `functions deploy <name> --project <p>` zips `--file` (or `./<name>.ts`,
    `./supabase/functions/<name>/`, `./functions/<name>/`, `./<name>/`),
    uploads it and waits for it to go live, printing each step with ✓ or ✗.
    A bad name or code over 20 MB is refused before anything is sent. A failed
    deploy prints the reason and the build log tail, says which version is
    still live, and exits 1;
  - `--tier` sizes the functions runtime on the first deploy; without it the
    runtime is Free while the workspace has its one free runtime;
  - `functions list` shows one environment's functions (the project's
    production environment, else prod, unless `--env`): status, calls and errors in 24 hours, and the URL;
  - `functions logs <name>` links the live logs and prints the build log;
  - `functions delete <name>` asks first (`--yes` skips it).
- MCP tools `list_functions`, `deploy_function` and `delete_function`.

### Changed

- `--project` now narrows `--service`: with both, the service is looked up in
  that project only, so `env set KEY --service functions-runtime --project shop`
  works. On `env ls|set|rm`, `--env <environment>` narrows it to one
  environment of the project. Where `--project` alone lists a whole project
  (`env ls`, `domains ls`, `deployments ls`), passing `--service` too used to
  be refused; it now lists that one service. `project/name` still works.
- `services ls --project` leaves out the functions runtime; its functions are
  under `functions list`.
- The OpenAPI snapshot in `test/fixtures` is refreshed; no route the CLI calls
  is pending any more.

## [1.7.0] - 2026-10-27

### Added

- `naijacloud argus`, for Argus from a build or CI job (TGL-1780):
  - `argus sourcemaps upload <dir> --release <v>` uploads every `.map` under the
    folder, named after its minified file (`--url-prefix`, `--dry-run`);
  - `argus deploys new --release <v>` records a deploy (`--environment`,
    `--commit`, `--url`);
  - `argus test [--dsn <dsn>]` sends a test event to check a DSN;
  - `argus whoami` shows which source an upload token belongs to.

  They authenticate with an Argus upload token in `ARGUS_UPLOAD_TOKEN`, not the
  CLI login, so they work in CI. `ARGUS_API_URL` overrides the Argus API.

## [1.6.0] - 2026-10-19

### Changed

- The CLI and its MCP server now use NaijaCloud's public REST API at
  `https://api.naijacloud.com/v1` instead of GraphQL, which is now the
  dashboard's private API (TGL-1406). Commands, flags and output are unchanged.
  `naijacloud login` sessions and `nc_live_` API keys both work as before.
- An error from the API now ends with its request id —
  `(request id: 4f1c…)` — so support can find the exact request.
- `HOSTING_API_BASE_URL` still names the API's origin; the CLI adds `/v1`.

### Removed

- The `graphql` development dependency. The test that used to validate every
  GraphQL document now checks every request against the API's OpenAPI document
  (`test/fixtures/openapi.json`).

## [1.5.1] - 2026-10-15

### Security

- A saved login is only sent to the API origin it was issued for (TGL-1174).
  When `HOSTING_API_BASE_URL` points at a different origin, the CLI sends no
  token, says which origin the saved login belongs to, and exits non-zero; log
  in against the new host, or pass a token for it in `HOSTING_API_TOKEN`. 1.5.0
  only warned and sent the token anyway. A login saved before the origin was
  recorded is treated as belonging to `https://api.naijacloud.com`. An explicit
  `HOSTING_API_TOKEN` is still sent to whichever https (or localhost) host is
  configured. `whoami` goes through the same check.

### Fixed

- A refused `HOSTING_API_BASE_URL` (plain http, not a URL, another scheme) no
  longer also prints "the token is being sent there".

## [1.5.0] - 2026-10-15

### Security

- `deploy` no longer uploads credential files with a static site (TGL-1167).
  `.npmrc`, `.yarnrc.yml`, `.pypirc`, `.netrc`, `.git-credentials`, `.pgpass`,
  `.htpasswd`, `.dev.vars`, private keys and keystores (`id_rsa*`,
  `id_ed25519*`, `*.pem`, `*.key`, `*.p12`, ...), `credentials.json`,
  `service-account*.json`, Terraform state and the `.ssh/`, `.aws/`,
  `.docker/`, `.gnupg/`, `.kube/` directories are always left out and listed by
  name before the upload. Other dotfiles that will be published are named in a
  warning.
- `db query` / `db shell` check every statement before running it (TGL-1168).
  `BEGIN; DROP TABLE t; COMMIT;` and `DELETE FROM t -- WHERE id = 1` used to run
  without the confirmation; comments and strings are now lexed out, every
  statement is classified, and input the check cannot read for certain is
  confirmed too.
- The CLI refuses a `HOSTING_API_BASE_URL` that is not a valid URL, or that is
  plain `http://` to anything but localhost, before sending a token or
  password; and warns when a saved login is sent to a base URL other than the
  one it came from (TGL-1174).

### Added

- `services create --git <https url>` and `--image <reference>`: a web service
  or cron job from any public git repository or a Docker image, without the
  GitHub App, as the dashboard allows (TGL-1177). `--repo` also accepts a
  github.com URL. A new MCP tool, `create_service`, does the same.
- `services create --command`, the command a cron job runs on each schedule.
- `rollback <deployment-id>`: re-release an earlier successful deployment's
  image without rebuilding (TGL-1172).
- `.naijacloudignore` (gitignore syntax) beside `naijacloud.json` or in the
  deployed directory; manifest `ignore` patterns take `!` re-includes too.
- Help for every command: `<command> --help`, `-h`, or `help <command>`.

### Changed

- Options are strict (TGL-1170): an unknown or misspelt option, a value flag
  with no value, a single-dash token or a stray argument is an error with a
  suggestion and exit code 2, instead of being ignored or taken as an argument.
  `deploy --help` prints help instead of deploying. `--` ends the options, so a
  value may start with `--`.
- `domains add`, `domains verify` and the MCP `add_domain` tool print the DNS
  records the API asks for, verbatim (A records on a direct region, CNAME plus
  TXT on a tunnel region), plus any conflicting records to remove (TGL-1166).
  `domains verify` exits 1 until the domain is ACTIVE.
- Password logins send a stable per-machine device id (`~/.naijacloud/device`,
  kept across logout) as the `nc.device` cookie, so only the first login from a
  machine triggers the "New sign-in" email (TGL-1171).

### Fixed

- A cron job created by `services create` or `launch` sent its command as the
  start command, which the API rejects for a repository-built job.
- Error messages (TGL-1172): an HTML 401/403 is reported as a request blocked
  before reaching the API rather than as bad credentials; 429 says how long to
  wait; a connection cut mid-answer says so; `db describe` of a missing table
  fails; a rejected `--token` is one plain sentence and an empty one is refused;
  `cancel` on a finished deployment points at `rollback`; a taken project name,
  an ambiguous environment, the unimported `.env` note and `env set` on an
  uploaded static site say what is actually wrong.

## [1.4.0] - 2026-10-07

### Added

- `login` supports two-factor authentication (TGL-768): on an account with it on, the interactive login prompts for the authenticator code (or a recovery code) after the password, with a few tries for a mistyped code. `--code <code>` passes it in a script. `--token` and API keys are unaffected.

### Changed

- The size summary before creating a Free web service, and the `launch` /
  `services create` help, now say that free web services sleep after 15 minutes
  without visitors and wake on the next visit. Paid sizes never sleep (TGL-540).
- The README says a Deploys-only API key can redeploy a linked static site
  (TGL-727).

### Fixed

- The two-factor login tests point `USERPROFILE` as well as `HOME` at their
  throwaway directory, so on Windows they no longer read and write the real
  user profile's credentials.

## [1.3.0] - 2026-10-05

### Fixed

- `launch` and `services create` no longer create paid services by default.
  Neither sent a size, so the API created a paid Starter every time. Both now
  create **Free** unless `--tier` names a size. Once the account's one free app
  is in use, `launch` asks which paid size to use and shows its monthly price
  from the pricing catalog. `services create` fails without creating anything
  and lists the paid sizes. Neither picks a paid size on its own (TGL-782).
- *New database* in `naijacloud project` asks for a size (Free first) instead
  of creating a paid Dev database without saying so.
- `env set` writes the scope the service's environment reads, instead of always
  PROD. In an environment called `dev` (the default for new projects), a PROD
  variable never reached the app even though the command reported success.
  `env import`, `launch`/`services create` `.env` seeding and the MCP
  `set_env_var` tool derive the scope the same way. `--scope` (and MCP `target`)
  still override it.
- Backing out of a prompt with `q`, Escape or Ctrl-C exits quietly instead of
  printing `Error: Cancelled.`.

### Changed

- `--tier` takes the product's size names: `free`, `starter`, `pro`, `pro-max`.
  `standard` was the API's internal name for Pro and is no longer accepted.
  Like the dashboard, `pro` is the 1 GB size and `pro-max` the 2 GB one.
- The repository list in `launch` narrows as you type.

## [1.2.0] - 2026-10-04

### Fixed

- Login and every command work again. 1.1.0 called GraphQL operations the API
  had since renamed and paginated (`me` → `getMe`, `login(input:)` →
  `login(LoginInput:)`, list queries returning pages), so every request failed.
  Each operation is now checked against a snapshot of the API schema in the
  test suite (TGL-700).
- `redeploy` runs with a Deploys-only workspace API key instead of failing on
  the service lookup it did first.
- A static-site deploy no longer uploads `production.env`, `db.env` or
  `.envrc`. Any file named `.env`, `.env.*`, `*.env` or `.envrc` is left out
  of the archive, in any letter case.
- Four commands reported the wrong thing: `env rm` of a key that does not exist,
  `env import` silently dropping lines it could not parse, the target column of
  `domains`, and `whoami --json`.
- The MCP tool that cancels a deployment refuses one that has already finished,
  instead of reporting it cancelled.
- The Linux `.deb` and `.rpm` install links in the README pointed at file names
  that 404.

### Changed

- The release workflow pushes the Homebrew tap and the Scoop bucket in a
  separate job that runs after npm and the GitHub release are out. A missing or
  expired `TAP_TOKEN` no longer stops either channel, and no longer passes
  silently either: the job fails with an error naming which of the two
  repositories did not get the version and why (TGL-724). This is the first
  release whose `brew install naijacloud/tap/naijacloud` and
  `scoop install naijacloud` work, once the token is in place.
- `login --token` is documented for a workspace API key (`nc_live_…`, from
  Settings → API keys), the credential to use in CI.

[Unreleased]: https://github.com/naijacloud/nc-cli/compare/v1.9.1...HEAD
[1.9.1]: https://github.com/naijacloud/nc-cli/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/naijacloud/nc-cli/compare/v1.8.1...v1.9.0
[1.8.1]: https://github.com/naijacloud/nc-cli/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/naijacloud/nc-cli/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/naijacloud/nc-cli/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/naijacloud/nc-cli/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/naijacloud/nc-cli/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/naijacloud/nc-cli/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/naijacloud/nc-cli/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/naijacloud/nc-cli/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/naijacloud/nc-cli/compare/v1.1.0...v1.2.0
