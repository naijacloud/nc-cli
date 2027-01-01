# naijacloud

A single CLI that does four jobs:

- **[`naijacloud project`](#explore-a-project)** — the interactive view of everything you have running. It walks the resource tree the way the platform models it, **project → environment → service**, one level per screen, down to a service's deployments, variables, domains and database console. This is the command to reach for when you do not already know the name of the thing you want.
- **[`naijacloud launch`](#stand-something-up-from-nothing)** — go from an empty account to a running service in one guided pass: create the project, create the environment, connect a repo or upload a directory, and hand over your `.env` so the first build already has its configuration.
- **[`naijacloud deploy`](#deploy-a-static-site)** — ship a static site from your machine in one command.
- **[the flag-based commands](#manage-from-the-terminal)** — `projects`, `environments`, `services`, `deployments`, `env`, `domains`, `db` and `redeploy`: the same operations as the navigator, scriptable, every one of them with `--json`.
- **[`naijacloud mcp`](#register-with-claude-code)** — run an [MCP](https://modelcontextprotocol.io) server over stdio so an AI agent (Claude Code, Claude Desktop, …) can do most of the same things: list projects and services, trigger and inspect deploys, pull build logs, attach domains, and set environment variables.

Plus `login` / `logout` / `whoami` to authenticate. Think of it as what the Vercel CLI is for Vercel, with the agent-facing half exposed as MCP tools.

Every install channel puts the command on your PATH under **two names**: `naijacloud` and the shorter **`njc`**. They are the same executable, so `njc deploy` and `naijacloud deploy` are interchangeable — this README uses the long name throughout, but you can type either.

```bash
njc login
njc launch          # project → environment → service, from nothing
njc project         # look around
njc deploy          # ship the directory you are in
njc --help          # help is written in whichever name you used
```

> Why `njc` and not `nc`? `nc` is netcat, which exists on virtually every Unix machine. Taking that name would shadow it on your PATH — and in the `.deb`/`.rpm`, which install into `/usr/bin`, it would collide with the `netcat-openbsd` and `nmap-ncat` packages outright.

---

## Install

### npm

If you have Node.js >= 20 installed, you can install via `npm`:

```bash
npm install -g @naijacloud/cli
```

That puts both `naijacloud` and `njc` on your PATH.

You can also execute commands directly via `npx`, although this won't add `naijacloud` or `njc` to your `PATH`:

```bash
npx @naijacloud/cli login
```

> The package used to be published unscoped as `naijacloud-cli`. That name is
> deprecated and frozen at 0.4.0 — `@naijacloud/cli` is where releases go now.
> Nothing about usage changes; the commands are still `naijacloud` and `njc`.

### macOS

**Homebrew:**

```bash
brew install naijacloud/tap/naijacloud
```

The formula lives in [`naijacloud/homebrew-tap`](https://github.com/naijacloud/homebrew-tap),
not homebrew-core, so it needs the tap prefix. `brew tap naijacloud/tap` once, and
plain `brew install naijacloud` works after that.

### Linux

The `.deb` and `.rpm` are published as assets on each
[GitHub release](https://github.com/naijacloud/nc-cli/releases). There is no apt
or yum repository to add — install the package directly.

**Debian, Ubuntu:**

```bash
# the latest release's version, e.g. 1.1.0
v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/naijacloud/nc-cli/releases/latest | sed 's|.*/v||')
curl -fLO "https://github.com/naijacloud/nc-cli/releases/download/v$v/naijacloud_${v}_amd64.deb"
sudo dpkg -i "naijacloud_${v}_amd64.deb"        # or _arm64.deb
```

**RedHat, Fedora, CentOS:**

```bash
v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/naijacloud/nc-cli/releases/latest | sed 's|.*/v||')
curl -fLO "https://github.com/naijacloud/nc-cli/releases/download/v$v/naijacloud-${v}-1.x86_64.rpm"
sudo rpm -i "naijacloud-${v}-1.x86_64.rpm"      # or .aarch64.rpm
```

Both declare **no dependency on nodejs** — the binary embeds its own runtime, so
it installs on a machine that has never seen Node. Upgrading is the same file a
version later: `dpkg -i` replaces in place, and `rpm -U` upgrades where `rpm -i`
would refuse.

Because there is no repository behind these, `apt upgrade` will not carry the
CLI forward — you install a new release the same way you installed this one. If
you would rather have something that resolves the latest version for you, the
[install script](#install-script-macos-linux) does exactly that, into your home
directory and without `sudo`.

<!-- Once a signed, indexed repository exists (Cloudsmith / Packagecloud, or
     self-hosted aptly + createrepo_c — see packaging/README.md), the two-line
     install below replaces the blocks above. It is commented out because
     nothing publishes to packages.naijacloud.com today: the release workflow
     builds the .deb/.rpm and attaches them to the GitHub release, and there is
     no repo-push step. Left here so the wording is ready when the repo is.

**apt (Debian, Ubuntu):**

```bash
curl -fsS https://packages.naijacloud.com/keys/naijacloud.gpg | sudo gpg --dearmor -o /usr/share/keyrings/naijacloud.gpg
echo "deb [signed-by=/usr/share/keyrings/naijacloud.gpg] https://packages.naijacloud.com/deb stable main" | sudo tee /etc/apt/sources.list.d/naijacloud.list
sudo apt update
sudo apt install naijacloud
```

**yum/dnf (RedHat, Fedora, CentOS):**

```bash
echo -e "[naijacloud]\nname=naijacloud\nbaseurl=https://packages.naijacloud.com/rpm/\nenabled=1\ngpgcheck=1\ngpgkey=https://packages.naijacloud.com/keys/naijacloud.gpg" | sudo tee /etc/yum.repos.d/naijacloud.repo
sudo yum install naijacloud
```
-->

### Windows

**Scoop:**

```powershell
scoop bucket add naijacloud https://github.com/naijacloud/scoop-bucket
scoop install naijacloud
```

<!-- WinGet is not published yet — the release job that submits to winget-pkgs
     is commented out until a fork and a WINGET_TOKEN exist. Restore this block
     alongside the `winget` job in .github/workflows/release.yml.

**WinGet:**

```powershell
winget install NaijaCloud.CLI
```
-->

Or use the [install script](#install-script-macos-linux) under WSL, or `npm install -g @naijacloud/cli` with Node >= 20.

### Install script (macOS, Linux)

```bash
curl -fsSL https://raw.githubusercontent.com/naijacloud/nc-cli/main/install.sh | sh
```

> **Read the script before you pipe it to a shell.** Piping a URL straight into `sh` executes whatever that server returns, and a compromised or swapped host owns your account the moment you run it — this is a real supply-chain attack path, not a formality. Read it first:
>
> ```bash
> curl -fsSL https://raw.githubusercontent.com/naijacloud/nc-cli/main/install.sh | less   # inspect
> curl -fsSL https://raw.githubusercontent.com/naijacloud/nc-cli/main/install.sh -o install.sh
> sh install.sh                                              # then run
> ```
>
> The raw script is also in this repo: [`install.sh`](install.sh).

The script downloads the release archive for your platform, **verifies its SHA-256 against the release's published checksums**, unpacks it into `~/.local/share/naijacloud` and symlinks both `~/.local/bin/naijacloud` and `~/.local/bin/njc`. Nothing needs `sudo`, nothing is written outside your home directory, and Node is not required — the download is a self-contained executable. If `~/.local/bin` is not on your PATH it tells you the line to add.

Override any of it with environment variables:

| Variable               | Default                     | Purpose                             |
| ---------------------- | --------------------------- | ----------------------------------- |
| `NAIJACLOUD_VERSION`   | `latest`                    | Release to install, e.g. `1.0.0`    |
| `NAIJACLOUD_REPO_SLUG` | `naijacloud/nc-cli`         | GitHub `owner/repo` to install from |
| `NAIJACLOUD_BASE_URL`  | the GitHub release          | Mirror or internal artifact host    |
| `NAIJACLOUD_HOME`      | `~/.local/share/naijacloud` | Where the binary lives              |
| `NAIJACLOUD_BIN_DIR`   | `~/.local/bin`              | Where the symlink goes              |

> Every channel above except npm ships the same standalone executable, which embeds its own runtime — so `brew`, `apt`, `yum`, `scoop` and `winget` installs work on machines with no Node at all. Packaging details, and what a release runs, are in [`packaging/README.md`](packaging/README.md).

### From source (development)

```bash
npm install          # `prepare` builds automatically
npm run build        # or build explicitly: compiles src/ -> build/, chmod +x build/cli.js
node build/cli.js --help
```

---

## Log in

```bash
naijacloud login
```

Your browser opens on NaijaCloud. Sign in there however you normally do (password, Google or GitHub), check that the page shows the same code as your terminal, and click **Approve**. On a server with no browser, open the printed link on any device; `--no-browser` only prints it.

You stay logged in for as long as you use the CLI. A login that is not used for 30 days ends, and so does every login when you change your password or sign out everywhere. Each computer is listed in **Settings → Your account**, where you can sign it out on its own.

To type your password in the terminal instead, run `naijacloud login --email you@example.com`. Your password is not echoed and never written to disk.

If your account has **two-factor authentication** on, a password login then asks you for the 6-digit code from your authenticator app (or one of your recovery codes). In a script, pass it with `--code <code>`. API keys and `--token` never need a code: two-factor protects signing in, and a key is not a sign-in.

The token is validated immediately against the API, and **nothing is saved if validation fails**. On success it is written to `~/.naijacloud/config.json` with mode `0600` (owner read/write only), inside a `0700` directory.

A password login also sends this machine's **device id**, a random value created once in `~/.naijacloud/device` (mode `0600`) and kept across `logout`. NaijaCloud emails "New sign-in to your account" for a device it has not seen, so the first login from a machine may send one and later ones do not.

For CI and scripts, use a **workspace API key** instead of a password. Create one
in the dashboard under **Settings → API keys** (it starts `nc_live_`) and give it
the **Platform API** scope, which every command works with. A key scoped to
**Deploys** alone is enough for `redeploy <service-id>`, `deployments`,
`cancel`, and a static-site `deploy` into a folder already linked to a site.
Creating a new site, or finding a service by name, needs **Platform API**.
Then either store it or pass it per run:

```bash
naijacloud login --token "$NAIJACLOUD_API_KEY"     # validate and store it
HOSTING_API_TOKEN="$NAIJACLOUD_API_KEY" naijacloud deploy --yes   # or per command
```

An API key belongs to the workspace rather than to you, and keeps working until
it is revoked or reaches the expiry date you chose. `login --email you@example.com --password "$NC_PASSWORD"`
also works, but it puts the password in your shell history and the process table.

Check and clear:

```bash
naijacloud whoami    # prints the account, or "Not logged in..." and exits 1
naijacloud logout    # ends this computer's login and deletes it (friendly no-op if absent)
```

`logout` ends this computer's login on NaijaCloud as well as deleting the file. Your browser and other computers stay signed in. An API key saved with `--token` keeps working until you revoke it.

### Configuration

| Variable                       | Default                      | Purpose                                                                                                                                    |
| ------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `HOSTING_API_TOKEN`            | —                            | Access token. **Takes precedence over the stored credentials**, so an MCP host can override the account per-server (CI, a second account). |
| `HOSTING_API_BASE_URL`         | `https://api.naijacloud.com` | API base URL                                                                                                                               |
| `HOSTING_API_TIMEOUT_MS`       | `30000`                      | Per-request timeout                                                                                                                        |
| `HOSTING_UPLOAD_TIMEOUT_MS`    | `600000`                     | Timeout for the static-site upload, which is a single large PUT rather than an API call                                                 |
| `NAIJACLOUD_DEPLOY_TIMEOUT_MS` | `900000`                     | How long `deploy` and `redeploy` wait for a build to reach a terminal state                                                                |

Token resolution order is `HOSTING_API_TOKEN` → `~/.naijacloud/config.json`. If neither is present, every tool call fails immediately with `Not logged in. Run 'naijacloud login' first.` — never a raw 401.

`HOSTING_API_BASE_URL` must be `https://`; plain `http://` is refused except for `localhost`, so a token or password never crosses a network unencrypted. A saved login is only sent to the API it came from: if `HOSTING_API_BASE_URL` points anywhere else, the CLI stops with an error and sends nothing. Run `naijacloud login` against that host, or pass a token for it explicitly in `HOSTING_API_TOKEN`. A login saved before 1.5.1 is treated as belonging to `https://api.naijacloud.com`.

---

## Stand something up from nothing

The platform models everything as **team → project → environment → service**, and
all four have to exist before anything runs. `naijacloud launch` is those four
steps in one pass, creating each level that is not there yet:

```
$ naijacloud launch

launch  project → environment → service

  Team             Fawaz Adebayo's Team
  Project          ❯ + New project
  Project name     : storefront
  Environment      ❯ + New environment
  Environment name : prod

What are you deploying?
❯ Web service   from a GitHub repo · built and run by the platform
  Cron job      from a GitHub repo · runs on a schedule
  Static site   from this directory · built locally and uploaded

Repository
  Filter: store
❯ acme/storefront    private · main

  Branch           [main]:
  Service name     [storefront]:
  Root directory   (blank unless it is a monorepo):
  Build command    (blank for none): npm run build
  Start command    (blank to use the platform default): npm start
  Port             (blank to let the platform decide): 3000
  Size             Free · ₦0 (one free app per account; sleeps after 15 minutes without visitors)
```

Each level you pick is remembered for the next one, so the ids never leave the
process. A single team is not offered as a question, and neither is a project or
environment you have already chosen. The repository list narrows as you type;
Escape (or `q` in the other menus) backs out without creating anything.

### It starts Free, and never picks a paid size for you

A free web service sleeps after 15 minutes without visitors and wakes on the
next visit, in under a minute; paid sizes never sleep.

A web service or cron job is created at the **Free** size unless `--tier` names
another. Each account gets one free app (and one free database); once it is in
use, the API refuses the second one before creating anything, and `launch` asks
which paid size to use, with the monthly price from the live pricing catalog:

```
You already have a free app. Each account gets one free web service or cron job — …
Nothing was created. Pick a paid size, or q to stop here.

Paid size
❯ Starter  ₦…/month · 512 MB · 0.5 vCPU
  Pro      ₦…/month · 1 GB · 1 vCPU
  Pro Max  ₦…/month · 2 GB · 2 vCPU
```

The CLI fills in each price from the live pricing catalog. Paid sizes are
billed hourly from your prepaid balance. The sizes are:

| `--tier`  | Apps and cron jobs | Databases and caches |
| --------- | ------------------ | -------------------- |
| `free`    | Free               | Free                 |
| `starter` | Starter            | —                    |
| `dev`     | —                  | Dev                  |
| `pro`     | Pro                | Pro                  |
| `pro-max` | Pro Max            | Pro Max              |
| `pro-ultra` | Pro Ultra (4 GB) | Pro Ultra (databases only, not Redis or Valkey) |

### It asks for your `.env`

A service that needs configuration and is created without it builds, starts,
fails, and gets fixed afterwards. So the last question before anything is created
is the `.env` — and the variables are passed to `createService` itself, which
means **the first build already has them**:

```
/path/to/app/.env — 6 variables, 3 classified as secret

  KEY                  SECRET  VALUE
  DATABASE_URL         yes     ******** (43)
  STRIPE_SECRET_KEY    yes     ******** (32)
  SESSION_SECRET       yes     ******** (44)
  NEXT_PUBLIC_API_URL  no      ******** (23)
  NODE_ENV             no      ******** (10)
  PORT                 no      ******** (4)

  Scope  DEV
  Import these 6 into the new service? [Y/n]
```

Four things about that screen are deliberate:

- **Values are masked, even here.** This is the one screen guaranteed to be
  showing credentials, and it is often the screen someone is sharing.
- **Secrets are guessed, and the guess is shown.** A key whose name contains
  `SECRET`, `PASSWORD`, `TOKEN`, `APIKEY` or `PRIVATEKEY`, or that has `KEY`,
  `PASS`, `CREDENTIAL`, `PRIVATE`, `SALT`, `CERT`, `DSN` as a whole word, is
  marked secret — as is any value that is a URL carrying `user:password@`.
  Framework-public prefixes (`NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `PUBLIC_`,
  `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `GATSBY_`, `STORYBOOK_`) are never marked,
  because those are compiled into the client bundle and served to every visitor.
  `--secret` marks everything instead.
- **The scope follows the environment.** An environment called `dev`, `uat` or
  `prod` only receives variables of that scope (and `ALL`), so that is the scope
  written; any other environment receives every scope, and gets UAT for a
  preview or PROD otherwise. A variable written to a scope the environment never
  reads looks like a successful write and behaves like a missing variable.
- **Lines it cannot parse are reported, never guessed at.** Duplicate keys,
  invalid names, unterminated quotes and junk lines are all listed with their
  line numbers before you confirm.

The parser handles what real `.env` files contain: `export` prefixes, `#`
comments (including trailing ones, while leaving `secret#1` intact), all three
quote styles, values that run across lines like a PEM key, and backslash escapes
inside double quotes only — single quotes stay literal, as they do in every
shell.

**In CI a `.env` is never picked up implicitly.** `launch` and `services create`
only read one when `--dotenv` names it, so a stray `.env` in a checkout cannot
become configuration nobody asked for.

> **Why `--dotenv` and not `--env-file`?** Node owns that name from v20.6. It
> scans for `--env-file` even after the script path, loads the file into its own
> `process.env`, and exits with code 9 before this CLI starts if the path does
> not exist — so `njc services create … --env-file missing.env` would fail with
> `node: missing.env: not found` and no way for the CLI to say anything better.
> `--env-file` is still accepted where Node lets it through; `--dotenv` always
> works.

### The same steps, with flags

`launch` is a front door, not a second implementation — every step calls exactly
what these call, so a service made either way is identical:

```bash
naijacloud projects create storefront --team acme
naijacloud environments create prod --project storefront
naijacloud services create api \
  --env storefront/prod \
  --repo acme/storefront --branch main \
  --build "npm run build" --start "npm start" --port 3000 \
  --dotenv .env
```

The source is one of `--repo owner/repo` (through the GitHub App), `--git <https
url>` (any public repository, no GitHub App needed) or `--image <reference>` (a
prebuilt public Docker image), the same three the dashboard offers:

```bash
naijacloud services create api --env storefront/prod --git https://gitlab.com/acme/api
naijacloud services create web --env storefront/prod --image ghcr.io/acme/web:1.8.0 --port 8080
naijacloud services create nightly --env storefront/prod --type cron \
  --git https://github.com/acme/jobs --schedule "0 3 * * *" --command "node cleanup.js"
naijacloud services create celery --env storefront/prod --type worker \
  --repo acme/shop --start "celery -A shop worker -l info" --tier starter
```

A `--type worker` is a background worker (Celery, Sidekiq, a queue consumer): it
runs all the time, listens on no port and has no URL. It needs `--start` when
built from a repository and a paid `--tier`, because a worker has no Free size.

`services create` also takes `--type cron --schedule "0 3 * * *" --command <cmd>`,
`--root-dir` for a monorepo, `--runtime-version`, `--health-check`, `--region`,
`--tier free|starter|pro|pro-max|pro-ultra` and `--no-wait`.

Without `--tier` it creates a **Free** service. If the account's free app is
already in use it fails without creating anything and lists the paid sizes with
their prices — it never falls back to a paid size on its own:

```
Error: You already have a free app. Each account gets one free web service or cron job — …
Nothing was created. Name a paid size to create it anyway:
  --tier starter  Starter  ₦…/month · 512 MB · 0.5 vCPU
  --tier pro      Pro      ₦…/month · 1 GB · 1 vCPU
  --tier pro-max  Pro Max  ₦…/month · 2 GB · 2 vCPU
  --tier pro-ultra  Pro Ultra  ₦…/month · 4 GB · 2 vCPU
```

### A web service comes from a repository

Worth knowing before you plan around it: the platform builds a web service from
a **repository** (through the GitHub App, or any public git URL) or runs a
**prebuilt image** — there is no upload-and-build path for one. The only thing
that accepts bytes from your machine is a static site.

So local code is either a static site (`naijacloud deploy`, or *Static site* in
`launch`) or it is in a repo. `launch` lists the GitHub App's repositories; if
the team has no installation yet it prints the install URL, and
`services create --git` or `--image` work without one:

```
Error: No repositories are connected to acme.
Install the NaijaCloud GitHub App, then run `naijacloud launch` again:
  https://github.com/apps/naija-cloud/installations/new?state=…
```

---

## Explore a project

`naijacloud project` walks the resource tree the way the platform actually
models it — **project → environment → service** — one level per screen:

```
$ naijacloud project

karakata · environments
❯ dev                5 services · Europe (West) · 4 replicas · live

  + New environment

karakata / dev
❯ karakata-api            WEB · ACTIVE · HEALTHY · https://karakataapi.naijacloud.app
  karakata-dev            MYSQL · ACTIVE
  karakata-user-frontend  WEB · ACTIVE · HEALTHY · https://karakatauserfrontend.naijacloud.app

  + New service           web · cron · static site
  + New database          Postgres · MySQL · MariaDB · MongoDB · Redis · Valkey
```

The environment level is not decoration. A service belongs to an _environment_
inside a project, not to the project directly, and which one it is decides
whether a redeploy is a production act — so it stays on screen the whole way
down, and a redeploy confirms against it by name.

In a directory with a [`naijacloud.json`](#naijacloudjson) — the manifest a
deploy writes — `project` opens that project directly. Otherwise it asks, and
that picker offers **+ New project** too, so an empty account is navigable
instead of being met with an error telling you to go to the dashboard.
`naijacloud project <name|id>` targets one outright.

**+ New service** joins [`launch`](#stand-something-up-from-nothing) at its
fourth step — the project and environment are already chosen by the time you get
there — so the navigator does not carry its own copy of those questions.

### What a service offers depends on its type

```
karakata / dev / karakata-api        karakata / dev / karakata-dev
❯ Overview                           ❯ Overview
  Deployments                          Connection details
  Variables                            Tables
  Domains                              SQL console    opens a shell
  Runtime logs  not implemented        Backups        not implemented (Tier 2)
  Redeploy
```

A web service has deployments, variables and domains; a cron job has no domains;
a database has credentials instead. Capabilities the API cannot back yet are
listed and greyed out rather than hidden, so the menu stays an honest map of
what exists.

Everything here is a view onto the same operations the
[flag-based commands](#manage-from-the-terminal) use — values are masked exactly
as `env ls` masks them, and a database password needs the same deliberate
keypress to reveal. Nothing is available in the navigator that you cannot also
script, and nothing is scriptable that the navigator hides.

Navigation is `↑↓` (or `j`/`k`), `↵` to select, `q` to go back. It needs a real
terminal; in a pipe or CI it fails and names the scriptable equivalent.

---

## Deploy a static site

```bash
naijacloud deploy
```

That is the whole command. In a directory it has not seen before it asks a few questions, deploys, and writes the answers to `naijacloud.json` — so every run after the first takes no arguments at all:

```
$ naijacloud deploy
No naijacloud.json here — a few questions, then this is the last time.

  Site name         [acme-marketing]:
  Build command     (from package.json; 'none' to skip) [npm run build]:
  Output directory  (detected) [dist]:
  Single-page app?  (detected: React Router) [Y/n]:

  Where should this site live?
❯ Let NaijaCloud place it    creates a new project
  acme / prod                Acme Inc
  acme / staging             Acme Inc
  ↑↓ move · ↵ select · q cancel

Running `npm run build`
Packaged 18 files, 2.1 MB → 640 KB compressed
Uploading 640 KB
Created site acme-marketing
  QUEUED
  BUILDING
  RUNNING
https://acme-marketing.naijacloud.app
Wrote naijacloud.json
```

Defaults are detected locally — the output directory from the conventional build folders, the build command from `package.json`, the SPA fallback from the framework in your dependencies. Nothing is guessed over the network.

The last question is the exception, and the only one that reads anything: services live in an **environment**, so a static site is offered the same choice. Taking the default keeps the original behaviour — NaijaCloud places the site itself — and picking a `project / environment` puts it in the tree that `naijacloud project` walks. `naijacloud init` asks the same question, and `--env` answers it up front for both.

The pipeline is: run the build, archive the output, request a presigned upload slot, PUT the bytes straight to storage, then release. The first deploy creates a site; every later one replaces it in place — same site, same URL, atomic cutover, with the previous version still serving if the new build fails.

### `naijacloud.json`

```json
{
  "$schema": "https://raw.githubusercontent.com/naijacloud/nc-cli/v1.0.0/schema/naijacloud.schema.json",
  "version": 1,
  "name": "acme-marketing",
  "serviceId": "svc_01HX…",
  "environmentId": "env_01HX…",
  "build": "npm run build",
  "output": "dist",
  "spa": true,
  "ignore": ["**/*.map"]
}
```

| Field           | Purpose                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`          | Site name, used for the `*.naijacloud.app` subdomain. First deploy only.                                                                         |
| `serviceId`     | Written by the first successful deploy. **Its presence is what makes the next deploy a redeploy.**                                               |
| `environmentId` | The environment the site was created in, written when `--env` or the setup question picked one. Absent when the platform placed the site itself. |
| `build`         | Run locally before archiving. A non-zero exit aborts before anything is uploaded.                                                                |
| `output`        | Directory to deploy, relative to the manifest. May also be a single `.html` file.                                                                |
| `spa`           | Serve the entry file for unmatched paths, so client-side routes survive a refresh.                                                               |
| `index`         | Entry file, when it is not `index.html`.                                                                                                         |
| `ignore`        | Patterns excluded from the archive, in `.gitignore` syntax (`!` re-includes).                                                                    |

Commit it. The `serviceId` is not a secret — it is only actionable with credentials for the owning team — and committing it is what lets CI deploy from a clean checkout with no linking step and no extra configuration.

`.git`, `node_modules`, `.naijacloud`, **every `.env` file** and **credential files** are excluded from the archive unconditionally, whatever `ignore` says. A static bundle is world-readable by definition, so there is no legitimate case for uploading one. Credential files are `.npmrc`, `.yarnrc(.yml)`, `.pypirc`, `.netrc`, `.git-credentials`, `.pgpass`, `.my.cnf`, `.htpasswd`, `.dev.vars`, private keys and keystores (`id_rsa*`, `id_ed25519*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`), `credentials.json`, `service-account*.json`, Terraform state, and the `.ssh/`, `.aws/`, `.docker/`, `.gnupg/`, `.kube/` directories. Each one left out is listed by name before the upload, and any other dotfile that will be published (outside `.well-known/`) is named in a warning.

To leave out more, add a **`.naijacloudignore`** in `.gitignore` syntax, in the deployed directory or beside `naijacloud.json`. A `!` pattern can re-include something an earlier pattern excluded, but never a credential file.

### Options

| Flag                                               | Effect                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `--prebuilt`                                       | Skip the manifest's build command; the output is already built.                             |
| `--new`                                            | Create a new site, ignoring the manifest's `serviceId`.                                     |
| `--env <project/environment>`                      | Create the site inside a specific environment. Recorded in the manifest as `environmentId`. |
| `--yes`                                            | Accept detected defaults instead of prompting. Required for a first deploy in CI.           |
| `--no-wait`                                        | Return as soon as the build is queued.                                                      |
| `--json`                                           | Machine-readable result on stdout.                                                          |
| `--name` `--output` `--index` `--spa` / `--no-spa` | One-off overrides of the manifest fields.                                                   |

A positional path deploys that directory directly: `naijacloud deploy ./dist` treats it as already built.

### Writing the manifest without deploying

```bash
naijacloud init                  # same questions, same file, no deploy
naijacloud init --yes            # accept every detected default
naijacloud init --force          # rewrite an existing manifest
```

Nobody strictly needs this — a first `naijacloud deploy` asks the same questions
and writes the same file, from the same code. It exists for when configuring the
repo and shipping the site are separate acts: setting up CI before the build
works, reviewing the manifest in a pull request, or committing it from a machine
with no credentials. It takes the same `--name` / `--output` / `--index` /
`--spa` / `--env` flags as `deploy`.

The one thing it cannot do is invent a `serviceId` — that only exists once a
deploy has created a site — so the manifest it writes always means "create a new
site on the next deploy". An existing `serviceId` is carried over untouched, so
`--force` re-answers the questions without unlinking the site.

Unlike `deploy`, `init` does not walk up the tree looking for a manifest: it
reads and writes the one in the directory you point it at, so initialising a
subdirectory never silently edits its parent's.

### Where the site lands

Services live in an **environment**, so a static site should too:

```bash
naijacloud deploy --env acme/prod        # created inside that environment
naijacloud deploy                        # platform picks; the historical behaviour
```

With `--env` the CLI creates the site through `createService`, which is the only
mutation that accepts an `environmentId` — `deployStaticSite` has no such field
and always places the site itself. The chosen environment is written back to the
manifest as `environmentId`, so later deploys and `naijacloud project` agree on
where the site belongs. A bare environment name is refused: nearly every project
has a `prod`, so it must be qualified as `project/environment` or given by id.

Redeploys are unaffected — once `serviceId` is set, the site is updated in place
in whichever environment it already lives in.

Resolution order, highest first: flags → environment (`NAIJACLOUD_SERVICE_ID`, `NAIJACLOUD_OUTPUT`, `NAIJACLOUD_NAME`) → `naijacloud.json` → local detection → the prompt. In CI there is nobody to prompt, so a first deploy there needs `--yes` (or a committed manifest); without one it fails naming the flags it needed rather than hanging on stdin, or quietly creating a new site on every build.

Exit status is non-zero when the build command fails, when the deployment ends `FAILED`, or when the wait times out (`NAIJACLOUD_DEPLOY_TIMEOUT_MS`, default 15 minutes) — so `naijacloud deploy` can gate a pipeline directly.

### The schema is pinned to your CLI version

`naijacloud.json` is validated against a schema generated from the same object that parses it, so editor completion and the CLI can never disagree.

```bash
naijacloud schema             # print the JSON Schema
naijacloud schema --write     # write a local copy and point $schema at it
```

`init` and the first deploy set `$schema` to the hosted copy for the version that wrote the file — `.../nc-cli/v1.0.0/schema/naijacloud.schema.json`, not `main`. That pin is the point: an unpinned URL would complete keys from unreleased code against a CLI that rejects them, while an older pin simply offers fewer completions, never false errors, because the format is additive-only. CI fails the build if the committed schema and the generator drift apart, so the file at a tag is exactly what that binary parses. The CLI itself never fetches it — validation is local and offline, always.

If your editor cannot reach GitHub, `naijacloud schema --write` drops the document at `.naijacloud/schema.json` (self-ignoring) and repoints `$schema` at it; `init` and `deploy` then keep that copy refreshed instead of writing a URL. The generated file also ships in the package at [`schema/naijacloud.schema.json`](schema/naijacloud.schema.json).

Unknown keys are reported and preserved, never rejected — an older CLI can still deploy a repo whose manifest a newer one wrote.

---

## Manage from the terminal

Everything [the navigator](#explore-a-project) shows and everything the agent can
do, you can also do at a prompt — named, flagged and scriptable. The navigator is
for looking around; these are for when you already know what you want.

```bash
naijacloud projects ls                     # every project, across every team
naijacloud projects show karakata          # environments + the services in each
naijacloud projects create shop --team acme

naijacloud environments ls --project shop  # spelled in full; `env` is variables
naijacloud environments create prod --project shop
naijacloud environments rm shop/staging    # and every service in it

naijacloud services ls                     # flat list, one request
naijacloud services show karakata-api      # repo, branch, build command, URL
naijacloud services create api --env shop/prod --repo acme/shop --dotenv .env
naijacloud services create api --env shop/prod --git https://github.com/acme/shop

naijacloud deployments ls --service api --limit 10
naijacloud deployments show <id>
naijacloud deployments logs <id>           # build output
naijacloud logs api                        # runtime output: the last 100 lines
naijacloud logs api -f                     # ...and keep following until Ctrl-C
naijacloud redeploy api                    # build the service's branch tip
naijacloud cancel <id>                     # stop an in-flight build
naijacloud rollback <id>                   # put an earlier deployment's image back live

naijacloud env ls --service api
naijacloud env set DATABASE_URL --service api --secret
naijacloud env rm OLD_FLAG --service api
naijacloud env import .env --service api   # upserts; leaves other keys alone
naijacloud env pull --service api          # writes .env.local, after asking

naijacloud domains ls --service api
naijacloud domains add app.example.com --service api   # prints the DNS records to create
naijacloud domains verify app.example.com --service api  # exits 1 until ACTIVE
naijacloud domains rm app.example.com --service api

naijacloud db tables --service shop-db
naijacloud db query "SELECT 1" --service shop-db
naijacloud db migrate supabase/migrations --service shop-db --dry-run
naijacloud init --cursor        # rules for Cursor / AGENTS.md: how to use a Naijacloud Backend
naijacloud db shell --service shop-db

naijacloud plan show --project shop                    # Standard or Enterprise
naijacloud failover status --env shop/prod             # regional failover
naijacloud buckets edge media --on                     # Nigerian Edge for a bucket
```

### Naming things

Services and projects are referenced by **name or id**, so nothing needs a UUID copied out of the dashboard. Where one name matches two services, the CLI refuses to guess and lists the candidates — qualify it as `project/name`:

```
$ naijacloud services show atelier-os
Error: 'atelier-os' matches 2 services. Use the id, or qualify it as project/name:
  30d76735-…  atelieros/atelier-os
  7cd6a26f-…  atelieros/atelier-os
```

In a directory whose `naijacloud.json` names a `serviceId`, `--service` is optional — `naijacloud env ls` targets the linked service the same way `naijacloud deploy` does.

### Scripting

The resource commands take `--json` and write their result to **stdout**, while prompts, progress, warnings and errors go to stderr (errors are plain text, not JSON). `njc services ls --json | jq` is safe to pipe. `project`, `launch`, `db shell`, `logout` and `schema` are interactive or print their own format and take no `--json`.

Every command has its own help: `naijacloud deploy --help` (or `help deploy`) prints it and does nothing else. An unknown or misspelt option is an error, never ignored: `--servcie api` stops with "did you mean --service?" instead of acting on the linked service. `--` ends the options, for a value that starts with `--`:

```bash
naijacloud env set NODE_OPTIONS --service api -- --max-old-space-size=4096
```

Exit status is `0` on success, `1` when the command failed, `2` when it was typed wrong (unknown option, missing value or argument) and `130` when you backed out of a prompt. `domains verify` exits `1` until the domain is `ACTIVE`, and `redeploy` gates a pipeline on its own:

```bash
naijacloud redeploy api || exit 1   # waits by default; --no-wait returns once queued
```

`--yes` skips the confirmation on `cancel`, `env rm`, `env import`, `env pull`, `environments rm`, `domains rm`, `plan set`, `addons add|rm`, `failover on|off` and `failover switch`, which is what CI needs (`env pull` refuses to run without a terminal unless it is given; `-y` is accepted there too). `--limit` caps rows.

### Runtime logs

`logs` prints what a web service's running app writes — the same stream as the
dashboard's Logs tab. `deployments logs <id>` is a build's output instead.

```bash
naijacloud logs api                  # the last 100 lines, then exit (--limit up to 500)
naijacloud logs api -f               # the recent lines, then follow until Ctrl-C
naijacloud logs -f --timestamps      # the linked service; each line after its time
naijacloud logs api -f --json | jq   # one JSON object per line
```

`--follow` reconnects on its own when the link drops and never prints a line
twice. With a login session it streams, which needs Node.js 22 or newer (or the
standalone binary). With an `nc_live_` API key that has the **Deploys** scope it
asks for new lines every two seconds instead. The MCP tool is `get_service_logs`.

### Recent requests

`requests` lists what reached a web service and what it answered, newest first,
any status — the same data as the dashboard's Observability tab. Use it to see
whether a webhook or a call arrived when the app's own logs say nothing. It
works with a login session or an `nc_live_` API key; the MCP tool is
`get_service_requests`.

```bash
naijacloud requests api                                   # the last 24 hours, 50 requests
naijacloud requests api --path /api/v1/webhooks --since 7d
naijacloud requests api --method POST --status 4xx        # 2xx, 3xx, 4xx, 404, 5xx
naijacloud requests api --route /orders/:id --limit 200   # a folded route, exactly
naijacloud requests api --json | jq '.data[] | {at, status, path}'
```

Requests are kept 14 days. `--since` takes 30m, 1h, 6h, 24h, 7d or 30d.

### Enterprise: plan, add-ons, failover and buckets

An Enterprise project is ₦150,000 a month, taken from the wallet by the hour,
and includes regional failover, the Nigerian Edge and image optimisation. On
Standard, the Nigerian Edge (₦30,000 a month) and image optimisation are
add-ons. Only the workspace owner can change a plan or add-ons.

```bash
naijacloud plan show --project shop
naijacloud plan set enterprise --project shop          # says what it costs, then asks
naijacloud addons ls --project shop
naijacloud addons add nigerian-edge --project shop     # or image-optimisation; rm to remove

naijacloud failover status --env shop/prod             # cost, blockers, buckets, lag, history
naijacloud failover on --env shop/prod --buckets media,invoices   # default: every project bucket
naijacloud failover set --env shop/prod --no-auto --slow-ms 2000 --slow-window 300
naijacloud failover buckets add avatars --env shop/prod
naijacloud failover buckets rm avatars --env shop/prod # stops copying; both copies kept
naijacloud failover status --service api               # one service's protection
naijacloud failover switch --service api               # planned move, or back home
naijacloud failover off --env shop/prod                # deletes the standby; bucket copies stay

naijacloud buckets ls --project shop                   # the buckets on the project (--region for another)
naijacloud buckets project media shop                  # put it on the project's bill
naijacloud buckets project media --none                # take it off
naijacloud buckets edge media                          # show the bucket's Nigerian Edge
naijacloud buckets edge media --on --images --traffic-cap-gb 500
naijacloud buckets edge media --env shop/prod          # region = where failover serves it now
naijacloud buckets edge media purge                    # clear the edge cache
```

Failover is an environment's: a standby of its Postgres database and of every
app in the other region, plus copies of the project's buckets. A bucket belongs
to the workspace until it is put on a project with `buckets project`, and only
then can that project's failover copy it. `failover set` changes when it moves
by itself (down, or p95 over `--slow-ms` for `--slow-window` seconds); a planned
`failover switch` is always possible and runs in the background — follow it
with `failover status --service`.

Moving back to Standard stops the fee at once, and the project's bucket edge
addresses stop serving within minutes unless it has the Nigerian Edge add-on
(their settings are kept). A failover that is already on keeps running, its
standby billed as usage, but once off it cannot be turned on again on Standard.
`plan set standard` says so before asking.

`plan set`, `addons add|rm`, `failover on|off` and `failover switch` print what
they cost or remove and ask first. Without a terminal they refuse unless given
`--yes`, so a script cannot start a fee or delete a standby by accident. The
buckets commands take `--team` for the workspace (default: `--project`'s, or
your only one) and `--region` when the bucket is not in the workspace's default
region. Instead of `--region`, `--env <project/environment>` takes it from that
environment's failover: its home region for `ls` and `project` (failover copies
home-region buckets), and the region serving now for `edge`. `buckets ls`
shows which project each bucket is on; with `--project` it lists only that
project's. `failover status` shows each region's key (`Nigeria (af-west)`) next
to its name. Every command takes `--json`.

### The database console

```bash
naijacloud db tables --service shop-db          # tables, views, row estimates
naijacloud db describe users --service shop-db  # columns, types, keys, FKs
naijacloud db query "SELECT id, email FROM users LIMIT 10" --service shop-db
naijacloud db shell --service shop-db           # REPL
naijacloud db dump --format sql --service shop-db
naijacloud db export users --format csv --service shop-db
```

The shell is a REPL over the same operation, with the psql meta-commands already
in your fingers. Statements end with `;` and may span lines:

```
$ naijacloud db shell --service shop-db
shop-db · POSTGRES · prod
Type \? for help, \q to quit.

prod/shop-db=# SELECT id, email
            -# FROM users;
id  email
──  ─────────────
1   a@example.com
1 row · 4 ms

prod/shop-db=# \dt
NAME          KIND   SCHEMA  ~ROWS
users         table  public     42
active_users  view   public      -
```

**Queries run as the service's own database user and can write.** There is no
read-only mode to ask for, so two things guard against a mistake — and neither is
a prompt on every statement, because a console that nags is one you stop reading:

- **The prompt tells you where you are** — `environment/service=#`, so a
  production database never looks like a scratch one.
- **Irreversible statements are confirmed**: `DROP`, `TRUNCATE`, `ALTER`,
  `GRANT`/`REVOKE`, and an `UPDATE` or `DELETE` with **no `WHERE` clause**. A
  filtered write runs unchallenged. Every statement of the input is checked,
  with comments and string literals read for what they are, so
  `BEGIN; DROP TABLE t; COMMIT;` and `DELETE FROM t -- WHERE id = 1` are
  confirmed too. Input the check cannot read for certain (an unclosed quote or
  comment, a `DO` block, MySQL's `/*! */`) is confirmed as well.

```
$ naijacloud db query "DELETE FROM users" --service shop-db
This deletes every row (no WHERE clause).
Run it against shop-db (prod)? [y/N]: n
Not run.
```

Outside a terminal the prompt is skipped rather than failed — a statement passed
as an argument in CI was written deliberately, and `psql -c` makes the same call.
`--yes` skips it explicitly.

`db dump` and `db export` print an **expiring** presigned URL on stdout, with the
filename, size and expiry on stderr, so `naijacloud db dump | xargs curl -O`
works.

Postgres, MySQL, MariaDB and MongoDB have a console. Redis and Valkey take
commands rather than statements, so `db` declines them and says so.

### Environment variables are masked by default

`env ls` prints `******** (61)` rather than the value, because it gets run on shared screens and piped into build logs. `--reveal` opts in:

```
$ naijacloud env ls --service api
KEY           SCOPE  SECRET  VALUE
DATABASE_URL  ALL    yes     ******** (106)
NODE_ENV      ALL    no      ******** (5)
```

`env set KEY` with no value reads it from a hidden prompt, or from stdin when piped — so a credential need not land in your shell history or the process table:

```bash
printf '%s' "$SECRET" | naijacloud env set DATABASE_URL --service api --secret
```

Without `--scope` the variable is written at the scope the service's environment reads — `DEV` in an environment called `dev`, `UAT` in `uat` or a preview, `PROD` in `prod` — and the output says which:

```
$ naijacloud env set FEATURE_FLAG on --service api
FEATURE_FLAG set (DEV, from environment dev)
```

`--scope all|prod|uat|dev` overrides it. A write that needs a redeploy to take effect says so.

`env import` puts a whole `.env` on an existing service in one request, with the
same preview, masking and secret-guessing [`launch` uses](#it-asks-for-your-env):

```bash
naijacloud env import .env --service api              # asks first
naijacloud env import .env --service api --yes        # CI
naijacloud env import .env --service api --env shop/preview   # scope follows it
```

It **upserts**: keys in the file are written, keys only on the service are left
alone — so a re-import is safe, and removing a variable is still `env rm`. With
no path it reads the `.env` in the current directory. Without `--scope` the scope
is derived from `--env`, or from the service's own environment, the same way as
`env set`.

`env pull` goes the other way: it writes the service's variables to a local
dotenv file, `.env.local` unless you name another, to run the app here with the
same configuration.

```
$ naijacloud env pull --service api
2 variable(s) from service 30d76735-… (environment dev) → /path/to/app/.env.local
  DATABASE_URL  (secret)
  NODE_ENV
Values are written in plain text: anyone who can read the file can read the secrets.
Write .env.local? [y/N]: y
Wrote 2 variable(s) to .env.local
```

Only the variables the service's environment receives are written. It shows the
keys, never the values, and asks first — and says so when the file exists (it is
overwritten) or when git would commit it. Without a terminal it needs `--yes`.
The file is created with mode `0600`, and values are quoted so that dotenv
loaders read back exactly what the platform holds.

---

## Argus: source maps and deploys from CI

`naijacloud argus` is the build-time half of [Argus](https://www.naijacloud.com/products/argus).
It uploads your source maps, so browser errors show your own code instead of
minified code, and marks deploys, so Argus can say which release an error
started in.

These commands don't use your login. They take an **upload token**
(`argus_up_…`) from `ARGUS_UPLOAD_TOKEN`, so they run in CI with nothing else set
up. Create one in Argus: **Sources → the source → Upload tokens**. A token can
only upload source maps and record deploys for that one source; it can't read
anything.

```bash
export ARGUS_UPLOAD_TOKEN=argus_up_…       # a CI secret, never a flag

naijacloud argus whoami                     # which source the token uploads for
naijacloud argus sourcemaps upload ./dist --release 1.4.2 --dry-run
naijacloud argus sourcemaps upload ./dist --release 1.4.2
naijacloud argus deploys new --release 1.4.2 --commit "$GITHUB_SHA"
naijacloud argus test --dsn "$ARGUS_DSN"    # no token needed: checks the DSN
```

- **Release:** pass the same release your app's SDK reports, or Argus can't
  match the maps to its errors. `ARGUS_RELEASE` works instead of `--release`.
- **Names:** each `.map` is named after its minified file relative to the
  folder: `dist/assets/index-a1.js.map` becomes `~/assets/index-a1.js`, which
  matches `https://your-site.ng/assets/index-a1.js`. Served from a sub-path? Add
  `--url-prefix ~/static`. `node_modules` and hidden folders are skipped.
- **Re-uploading** the same release and name replaces the map.
- **Deploys:** `--environment` defaults to `ARGUS_ENVIRONMENT`, then
  `production`; `--url` can link to the CI run.

In GitHub Actions:

```yaml
- run: npm run build                 # with source maps on
- run: npx @naijacloud/cli argus sourcemaps upload ./dist --release "$GITHUB_SHA"
  env:
    ARGUS_UPLOAD_TOKEN: ${{ secrets.ARGUS_UPLOAD_TOKEN }}
- run: npx @naijacloud/cli argus deploys new --release "$GITHUB_SHA" --commit "$GITHUB_SHA"
  env:
    ARGUS_UPLOAD_TOKEN: ${{ secrets.ARGUS_UPLOAD_TOKEN }}
```

`ARGUS_API_URL` points the commands at another Argus (default
`https://argus-api.naijacloud.com`). Every command takes `--json`.

---

## Functions: one file, one URL

A function is a TypeScript or JavaScript file (or folder) exporting a fetch
handler, Deno.serve or Node-style. It gets its own HTTPS URL and reads the
project's variables. Supabase Edge Functions code runs unchanged, so
`supabase functions deploy hello` becomes `naijacloud functions deploy hello`.

```ts
// hello.ts
Deno.serve(() => Response.json({ hello: "world" }));

// or Node-style, with npm packages from a package.json beside it
export default async function handler(req: Request): Promise<Response> {
  return Response.json({ path: new URL(req.url).pathname });
}
```

```bash
naijacloud functions deploy hello --project shop
naijacloud functions list --project shop
naijacloud functions logs hello --project shop
naijacloud functions delete hello --project shop
```

```
  ✓ Logged in as ada@acmelabs.ng
  ✓ Found hello.ts (1 file, 0.4 KB)
  ✓ Bundled (3.1 KB)
  ✓ Uploaded version 1
  ✓ Live in eu-west

  https://shop-fn.naijacloud.app/functions/v1/hello

  Next: naijacloud functions logs hello --project shop
```

- **Where the code is:** `--file` names a `.ts`, `.js` or `.mjs` file or a
  folder. Without it, deploy looks for `./<name>.ts`, then
  `./supabase/functions/<name>/`, `./functions/<name>/` and `./<name>/`. A file
  is deployed as `index.<ext>`. A folder needs `index.ts`, `index.js` or
  `index.mjs` at its top level, or `--entry <file>`. Its `package.json`,
  `package-lock.json`, `deno.json` and `tsconfig.json` go with it, and the
  build installs the dependencies; `node_modules`, `.git`, `.env` files and
  other dotfiles stay behind.
- **Names** use lower-case letters, numbers and dashes, up to 40 characters.
  A bad name is refused before anything is sent.
- **Limits:** 20 MB of code per deploy (checked before uploading), 256 MB of
  memory, 150 seconds per call on Free and 400 seconds on paid sizes.
- **A failed deploy** prints the reason and the last 20 build log lines, and
  the previous version stays live. The exit code is 1, so CI can gate on it.
- **Environments:** `--env <name>` picks one inside the project; without it,
  every command works on the project's production environment (`production`,
  else `prod`, else its oldest). `list` shows one environment at a time.
- **Variables** are the functions runtime's, a service called
  `functions-runtime`. Every project with functions has one, so say which
  project: `naijacloud env set KEY --service functions-runtime --project shop`
  (or `--service shop/functions-runtime`). With functions in several of the
  project's environments, add `--env prod` to pick one.
- **Size:** all of an environment's functions run in one functions runtime.
  `--tier <free|starter|pro|pro-max|pro-ultra>` sets its size on the first deploy;
  without it the runtime is Free while your workspace has its one free
  runtime. A Free runtime sleeps when idle and wakes on the next call.
- **Logs:** live logs are in the dashboard, where each line a function prints
  starts with `[fn:<name>`. `functions logs` prints that page's link and the
  newest build log (`--limit <n>` for the last n lines).
- `delete` asks first; `--yes` skips the question. The URL stops working at
  once, and the function's logs are removed with it.

Every command takes `--json`.

---

## Backends and the Supabase import

A backend is a Postgres database with auth, storage and keys in front of it,
the shape a Supabase client expects.

```bash
naijacloud backend create --project shop --name api --region af-west
naijacloud backend list --project shop
naijacloud backend keys api --project shop            # URL and anon key
naijacloud backend keys api --project shop --show-secret
naijacloud backend open api --project shop
naijacloud backend delete api --project shop          # asks; --yes, --delete-database
```

`--tier <free|dev|pro|pro-max|pro-ultra>` sets the size (default Free) and
`--template <empty|paystack|flutterwave|whatsapp>` what it starts with. The
service-role key bypasses row-level security, so `keys` prints it only with
`--show-secret` or `--json`.

Sign-in sends people back to the backend's **Site URL** (confirmation,
magic-link and password-reset emails land there too) or to one of its
**redirect URLs**:

```bash
naijacloud backend urls api --project shop                       # show them
naijacloud backend site-url api https://shop.ng --project shop
naijacloud backend urls api --project shop --add-redirect-url 'https://*.shop.ng/**'
naijacloud backend urls api --project shop --remove-redirect-url http://localhost:3000
naijacloud backend urls api --project shop --redirect-urls ''    # empty the list
```

URLs must be https (http only for localhost) or an app link like
`myapp://callback`. A `*` matches part of a name, never a whole site, so
`https://*.com` is refused. Saving restarts the backend's sign-in, and needs a
workspace admin.

`import supabase` moves a Supabase project onto a new backend. It is a dry run
unless `--apply` is given: it reads the Supabase project, changes nothing on
either side, and prints what it found.

```bash
export SUPABASE_SERVICE_ROLE_KEY=...    # or --service-role-key, or asked for
export SUPABASE_DB_URL=...              # the Session pooler string, or --db-url
naijacloud import supabase --project shop --url https://<ref>.supabase.co
naijacloud import supabase --project shop --url https://<ref>.supabase.co \
  --apply --name api --region af-west --env-target web --rewrite-storage-urls
naijacloud import supabase status <importId>
naijacloud import supabase retry <importId> storage:avatars
```

- **The report** lists tables with row estimates and policy counts, auth users
  by provider, storage buckets, detected functions, extensions supported here
  and not, what cannot move, and warnings. `--json` prints the import as is.
- **The connection string** must be the Session pooler's (host
  `*.pooler.supabase.com`, port 5432). The direct host `db.<ref>.supabase.co`
  is IPv6-only and the Transaction pooler (port 6543) cannot copy a database,
  so both are refused before anything is sent.
- **Secrets** come from a flag, the environment or a hidden prompt, are sent
  once to NaijaCloud, and are never printed or written to disk.
- **Edge Functions** come from `--functions <dir>` (default
  `./supabase/functions`). Each folder with an `index.ts` is zipped and uploaded
  (folders starting with `_` are not functions; `_shared` goes in with each
  function that imports it). Code that holds connections open or runs long
  (WebSockets, `setInterval`, `EdgeRuntime.waitUntil`, ffmpeg, headless
  browsers, sharp) gets a note to consider a web service instead.
- **`--env-target <service>`** writes `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY` and `DATABASE_URL` to that app.
- `--apply` prints each step and new log line as it goes. An import that
  finishes in part exits 1 and prints the `retry` command for each failed item.

---

## Add NaijaCloud to Claude, Cursor or VS Code

### Hosted: nothing to install

NaijaCloud runs this same MCP server at **`https://mcp.naijacloud.com/mcp`**.
Add it by URL and sign in with your browser:

```bash
claude mcp add --transport http naijacloud https://mcp.naijacloud.com/mcp
```

Then run `/mcp` in Claude Code, pick **naijacloud** and sign in. You choose one
workspace and whether the app may make changes or only look.

- **claude.ai and the Claude desktop app:** Settings → Connectors → Add custom
  connector, and paste the URL. It then shows up in Claude Code too.
- **Cursor and VS Code:** add `{ "url": "https://mcp.naijacloud.com/mcp" }` as a
  server named `naijacloud` in their `mcp.json`.
- **CI and headless agents:** skip the sign-in and send a workspace API key as
  `Authorization: Bearer nc_live_…`.

The connection acts as you, inside the workspace you picked and within your
role there. It cannot send email, manage members or create keys. Remove it at
any time under **Settings → Connected apps** in the dashboard.

The hosted server has every tool below except `deploy_function`, which deploys
code from your disk: run the local server for that.

### Local: `naijacloud mcp`

The same server on stdio, using your own login. Log in **first**, then add the
server:

```bash
naijacloud login

claude mcp add --transport stdio naijacloud -- naijacloud mcp
```

No token goes into the MCP config — the server reads the credentials `naijacloud login` already stored. To scope a server to a different account, add `--env HOSTING_API_TOKEN=<token>`.

If you installed from source and `naijacloud` is not on your PATH, register the absolute path to the built entrypoint instead:

```bash
claude mcp add --transport stdio naijacloud -- node /absolute/path/to/nc-cli/build/cli.js mcp
```

For **Claude Desktop**, add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "naijacloud": {
      "command": "naijacloud",
      "args": ["mcp"]
    }
  }
}
```

### Test it by hand

```bash
npx @modelcontextprotocol/inspector node build/cli.js mcp
```

The hosted server works in the Inspector too: choose the Streamable HTTP
transport and the URL above.

The Inspector opens a browser UI where you can list the tools and call them individually — the quickest way to confirm the server works before wiring it into an agent.

---

## Tools

All thirty-nine tools, as the agent sees them:

| Tool                  | Parameters                                                   | Notes                                                                                                |
| --------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `list_projects`       | —                                                            | Every project across all your teams. Read-only.                                                      |
| `get_project`         | `projectId`                                                  | Project + its environments + the services in each. **This is how you get a `serviceId`.** Read-only. |
| `list_deployments`    | `serviceId` \| `projectId`                                   | Exactly one. `projectId` fans out across the project's services. Read-only.                          |
| `get_deployment`      | `deploymentId`                                               | Status, branch, commit, and failure reason. Read-only.                                               |
| `create_deployment`   | `serviceId`, `branch?`, `commit?`                            | Triggers a build + release. Read the environment note below.                                         |
| `delete_deployment`   | `deploymentId`, `confirm`                                    | **Cancels** — see below. Requires `confirm: true`.                                                   |
| `get_deployment_logs` | `deploymentId`, `limit?`                                     | Build and startup lines with level and stream. Read-only.                                            |
| `get_service_logs`    | `serviceId`, `after?`, `before?`, `limit?`                    | What the running app prints. Poll with `after` to follow it. Read-only.                              |
| `list_domains`        | `serviceId` \| `projectId`                                   | Custom domains + the DNS records they need. Read-only.                                               |
| `add_domain`          | `serviceId`, `domain`                                        | Attaches a domain; returns the DNS `records` to create (A records or CNAME + TXT, per region).       |
| `create_service`      | `environmentId`, `name`, one of `repoFullName`/`gitUrl`/`image`, `type?`, … , `confirm` | Creates a web service or cron job (Free by default) and queues its build. Requires `confirm: true`. |
| `list_env_vars`       | `serviceId` \| `projectId`                                   | **Values always masked.** Read-only.                                                                 |
| `set_env_var`         | `serviceId`, `key`, `value`, `target?`, `secret?`, `confirm` | Upserts one variable. Requires `confirm: true`.                                                      |
| `list_functions`      | `projectId`, `environmentId?`                                | One environment's (default: the project's production one) functions with status, URL and 24-hour calls and errors. Read-only.                      |
| `deploy_function`     | `projectId`, `name`, `path?`, `environmentId?`, `entrypoint?`, `tier?` | Zips local code, deploys it and waits; returns the URL, or the error and build log tail.            |
| `delete_function`     | `functionId`, `confirm`                                      | URL stops at once, logs go with it. Requires `confirm: true`.                                        |
| `get_service_requests` | `serviceId`, filters                                        | A web service's recent requests and what it answered. Read-only.                                     |
| `get_project_plan`    | `projectId`                                                  | Standard or Enterprise, price, paused, fee this month, whether you may change it. Read-only.         |
| `set_project_plan`    | `projectId`, `plan`, `confirm`                               | Enterprise starts ₦150,000/month from the wallet. Requires `confirm: true`; without it, returns the price. |
| `list_project_addons` | `projectId`                                                  | Nigerian Edge and image optimisation: prices, on or off, fee this month. Read-only.                  |
| `add_project_addon`   | `projectId`, `addon`, `confirm`                              | Billable. Requires `confirm: true`; without it, returns the price.                                   |
| `remove_project_addon` | `projectId`, `addon`, `confirm`                             | Fee and feature stop at once. Requires `confirm: true`.                                              |
| `get_failover`        | `environmentId`                                              | Entitlement, blockers, standby cost, buckets and whether each is copied, protection. Read-only.      |
| `get_service_failover` | `serviceId`                                                 | One service's protection, or `protected: false`. Read-only.                                          |
| `turn_on_failover`    | `environmentId`, `buckets?`, `confirm`                       | Starts a billed standby. Requires `confirm: true`; without it, returns the cost.                     |
| `turn_off_failover`   | `environmentId`, `confirm`                                   | Deletes the standby; bucket copies stay. Requires `confirm: true`.                                   |
| `update_failover_settings` | `environmentId`, `autoFailover?`, `slowThresholdMs?`, `slowWindowSeconds?` | When it moves by itself.                                                         |
| `switch_failover_region` | `serviceId`, `confirm`                                    | Planned move or fail back; writes pause. Requires `confirm: true`.                                   |
| `add_failover_bucket` | `environmentId`, `bucket`                                    | Copy one more of the project's buckets (bills as storage).                                           |
| `remove_failover_bucket` | `environmentId`, `bucket`                                 | Stop copying; both copies kept.                                                                      |
| `list_buckets`        | `workspaceId?` \| `projectId?`, `region?` \| `environmentId?` | A workspace's buckets in one region, each with its `projectId`; `projectId` filters to that project. Read-only. |
| `set_bucket_project`  | `bucket`, `targetProjectId` (or null), `workspaceId?`, `region?` | Put a bucket on a project's bill, so its failover can copy it.                                   |
| `get_bucket_edge`     | `bucket`, `workspaceId?` \| `projectId?`, `region?` \| `environmentId?` | The bucket's Nigerian Edge settings and this month's traffic. Read-only.                             |
| `set_bucket_edge`     | `bucket`, …, `edgeEnabled?`, `imagesEnabled?`, `resizeCap?`, `trafficCapGb?` | Edge and image optimisation on or off, caps.                                       |
| `purge_bucket_edge`   | `bucket`, `workspaceId?` \| `projectId?`, `region?`          | Clears the edge cache.                                                                               |
| `create_backend`      | `projectId`, `environmentId`, `name`, `region`, `tier?`, `template?`, `confirm` | A database with auth, storage and keys (Free by default). Requires `confirm: true`.  |
| `get_backend_keys`    | `backendId`                                                  | URL, anon key and service-role key (secret: server-side only). Read-only.                            |
| `import_supabase_dry_run` | `projectId`, `environmentId?`, `supabaseUrl`, `serviceRoleKey`, `connectionString` | Checks a Supabase project and returns the import report. Never starts an import. |
| `run_migrations`      | `serviceId` \| `backendId`, `files` (or `directory`, local only), `dry_run?`, `split?` | Applies pending `.sql` files to Postgres in **one transaction** (a failure applies none and names the file). Tracked in `public._naijacloud_migrations`; an applied file that changed is refused. |
| `list_migrations`     | `serviceId` \| `backendId`, `files?` \| `directory?`         | Applied migrations, and with files, which are pending or changed. Read-only.                          |

The MCP surface is deliberately narrower than the CLI's. Static deploys read and
write the local filesystem, and the database console runs write-capable SQL
whose guardrails are a terminal prompt — neither survives the translation to a
tool call an agent makes on its own, so `deploy`, `init` and `db query` stay
CLI-only. Schema changes are the exception: `run_migrations` takes a declared,
checksummed set of files, all or nothing, which is the shape an agent should
change a schema in (`db migrate` is the same thing on the command line).

Every request the MCP server sends carries `X-NC-Client: njc-mcp/<version>`
(`njc-mcp-remote/<version>` when hosted; the CLI sends `njc-cli/<version>`), so
NaijaCloud can tell its clients apart.

### Safety behaviour

- **`delete_deployment`, `create_service`, `set_env_var`, `delete_function`, `set_project_plan`, `add_project_addon`, `remove_project_addon`, `turn_on_failover`, `turn_off_failover`, `switch_failover_region` and `create_backend` are confirm-gated.** Without `confirm: true` they return an error and perform no action, so an agent has to come back deliberately after checking with you.
- **Values are never echoed.** `list_env_vars` replaces every value with `********` and reports only its length; `set_env_var` does not include the value it wrote in its response. NaijaCloud's API returns env var values in full, so this masking is done here.
- **Tokens are never logged.** Not in tool output, not in error messages, not in diagnostics.
- **stdout is protocol-only.** Under `naijacloud mcp` every diagnostic goes to stderr, so nothing can corrupt the MCP stream.
- **Errors are short and typed.** API failures surface as a status code plus the platform's message, never a stack trace. Auth failures always produce the "Not logged in" guidance.

---

**The hierarchy is `Team → Project → Environment → Service → Deployment`.** Deployments, custom domains and environment variables all belong to a **service**, not to a project. That is why most tools take a `serviceId`, with `projectId` accepted as a convenience that fans out over the project's services in one nested query. `get_project` is the discovery hop that turns a project into service ids.

Three places where the requested tool shape and the platform genuinely disagree, and what this CLI does about it:

- **`delete_deployment` cancels; it does not delete.** NaijaCloud exposes `cancelDeployment` and no delete mutation — deployment history is immutable. The tool keeps the requested name but its description says plainly that it stops an in-flight deployment (only effective while `QUEUED`/`BUILDING`/`TESTING`/`DEPLOYING`) and does not roll back a live release.
- **`create_deployment` cannot pick a branch or commit.** `triggerDeploy(serviceId)` takes no source override; it builds the tip of the branch configured on the service. The `branch` parameter is therefore treated as an **assertion** — it is checked against the service's configured branch and the call is rejected on a mismatch — and `commit` is rejected outright. Both fail loudly rather than silently deploying something other than what was asked for.
- **Preview vs production is a property of the service, not a flag.** Services live inside a project environment, so `create_deployment` deploys into whichever environment the service belongs to; deploying a service in `prod` **is** a production deploy. The response reports the environment name and whether it is a preview environment.

**Environment variable scopes.** NaijaCloud's scopes are `PROD`, `UAT`, `DEV` and `ALL`. The tool's `target` parameter maps onto them; when it is omitted, `set_env_var` writes the scope the service's environment reads (`DEV` in an environment called `dev`, and so on), the same as `env set`:

| `target`                 | NaijaCloud scope                                                 |
| ------------------------ | ---------------------------------------------------------------- |
| `production`             | `PROD`                                                           |
| `preview`                | `UAT` — NaijaCloud's pre-production scope; there is no `PREVIEW` |
| `development`            | `DEV`                                                            |
| `all`                    | `ALL`                                                            |

`setEnvVars` upserts by key (the platform has a separate `deleteEnvVar` mutation for removal), so setting one variable leaves the service's others untouched. The response reports `needsRedeploy` when the service must be redeployed for the change to take effect.

---

## Project layout

```
.
├── package.json
├── tsconfig.json
├── install.sh              # curl | sh installer (downloads a release binary)
├── schema
│   └── naijacloud.schema.json    # generated from src/deploy-static/manifest.ts
├── scripts
│   ├── build-binary.mjs    # bun build --compile -> standalone executable
│   └── render-packaging.mjs # fills the package manifests from real checksums
├── packaging               # Homebrew / nfpm / Scoop / WinGet + how to release
├── .github/workflows       # ci.yml, release.yml
└── src
    ├── cli.ts              # entrypoint: arg parsing and dispatch
    ├── program-name.ts     # whether this run is `naijacloud` or `njc`
    ├── terminal.ts         # stderr prompts; refuses to block without a TTY
    ├── interactive.ts      # arrow-key selection for the `project` navigator
    ├── output.ts           # one aligned table for humans, one JSON for scripts
    ├── env-file.ts         # .env parsing, secret heuristic, scope derivation
    ├── api
    │   ├── transport.ts    # REST execute/authed/authedList, errors, configuration
    │   ├── types.ts        # the API types the CLI surfaces
    │   ├── v1.ts           # /v1 shapes and the mappers onto types.ts
    │   ├── fields.ts       # shared walks over the resource tree
    │   ├── account.ts      # me, login
    │   ├── projects.ts     # teams, projects, environments, services
    │   ├── environments.ts # environments, and creating services inside them
    │   ├── source.ts       # connected repos, GitHub App install, detectBuild
    │   ├── deployments.ts  # history, trigger, cancel, logs
    │   ├── domains.ts      # custom domains
    │   ├── env-vars.ts     # environment variables
    │   ├── database.ts     # write-capable query, tables, dump, export
    │   ├── static-sites.ts # presigned upload, deploy, redeploy
    │   ├── enterprise.ts   # plan, add-ons, regional failover, bucket project + edge
    │   └── index.ts        # barrel — callers import from here
    ├── auth
    │   └── credentials.ts  # the 0600 credential file and token resolution
    ├── commands
    │   ├── auth.ts         # login / logout / whoami
    │   ├── init.ts         # write a naijacloud.json without deploying
    │   ├── deploy.ts       # build → archive → upload → release → poll
    │   ├── launch.ts       # the guided project → environment → service flow
    │   ├── project.ts      # the interactive project → environment → service view
    │   ├── projects.ts     # projects ls | show | create
    │   ├── environments.ts # environments ls | create | rm
    │   ├── services.ts     # services ls | show | create
    │   ├── deployments.ts  # deployments ls|show|logs|cancel, redeploy
    │   ├── env.ts          # env ls | set | rm, and the masking
    │   ├── env-import.ts   # env import, and the shared "hand me your .env" step
    │   ├── domains.ts      # domains ls | add | verify | rm
    │   ├── plan.ts         # plan show | set, addons ls | add | rm
    │   ├── failover.ts     # failover status | on | off | set | switch | buckets
    │   ├── buckets.ts      # buckets ls | project | edge
    │   ├── db.ts           # the SQL console and its confirmation rules
    │   ├── argus.ts        # argus sourcemaps|deploys|test|whoami (upload token)
    │   ├── resolve.ts      # name or id → the UUID the API wants
    │   ├── wait.ts         # polling a deployment to a terminal state
    │   └── schema.ts       # JSON Schema generation + the `schema` command
    ├── deploy-static
    │   ├── manifest.ts     # naijacloud.json: schema, detection, file selection
    │   ├── configure.ts    # the questions init and the first deploy share
    │   ├── target.ts       # "where should this site live?" — the environment
    │   └── zip.ts          # dependency-free ZIP writer (node:zlib)
    ├── mcp
    │   └── server.ts       # the MCP server and its tools
    └── scripts
        └── write-schema.ts # build step emitting schema/naijacloud.schema.json
```

Built with **TypeScript 7** (the Go-native compiler). Note that TS 7 no longer includes `@types/*` packages automatically — `tsconfig.json` names them explicitly under `types`.

```bash
npm run build       # compile src/ -> build/, regenerate schema/naijacloud.schema.json
npm run typecheck   # types only, no emit
npm run inspector   # build/cli.js mcp under the MCP Inspector
npm run binary      # standalone executable for this platform, into dist-bin/
npm run binary:all  # cross-compile every platform from this one
npm run packaging   # render the Homebrew / Scoop / WinGet manifests
```

The binary builds shell out to [Bun](https://bun.sh) — `bun build --compile`
bundles `src/cli.ts` into a copy of the Bun runtime. Unlike Node's SEA support
it **cross-compiles**, so one Linux runner produces every platform's artifact,
and Bun ad-hoc signs its own Mach-O output, which is why nothing here needs a
macOS host or a `codesign` step. Only the binary targets need Bun; `npm run
build`, `typecheck` and the published npm package are plain Node.

The Windows `.zip` is written by the CLI's own archiver
([`src/deploy-static/zip.ts`](src/deploy-static/zip.ts)) rather than an external
tool, because no external one exists in both places it has to work: `zip` is
absent from the Windows runner image, and `Compress-Archive` cannot run on the
Linux box that cross-builds the Windows target. That means the binary build
needs `npm run build` to have run first, which `npm run binary` and the
workflows all do.

CI pins the same Bun version the release uses, and compiles the binary on Linux,
macOS and Windows on every push, because a packaging break is invisible to `tsc`
and only shows up when the executable is assembled.
