/**
 * The MCP server exposed by `naijacloud mcp`.
 *
 * Transport is stdio: stdout carries protocol frames only, so every diagnostic
 * in this file goes to stderr. Tool descriptions are written for an agent
 * choosing between them — they state the resource the tool needs, what the
 * defaults are, and which calls have side effects.
 */

import process from "node:process";
import { stripVTControlCharacters } from "node:util";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  addDomain,
  addFailoverBucket,
  addProjectAddon,
  getBucketEdge,
  getEnvironmentFailover,
  getProjectAddons,
  getProjectPlan,
  getProjectWorkspaceId,
  getServiceFailover,
  listBuckets,
  listTeams,
  purgeBucketEdge,
  removeFailoverBucket,
  removeProjectAddon,
  setBucketEdge,
  setBucketProject,
  setProjectPlan,
  switchServiceFailover,
  turnOffFailover,
  turnOnFailover,
  updateFailover,
  createRuntimeService,
  dnsRecordsFor,
  CANCELLABLE_STATUSES,
  cancelDeployment,
  deleteCloudFunction,
  getCloudFunction,
  getDeployment,
  getDeploymentLogs,
  getProject,
  getService,
  getServiceTierPrices,
  resizeService,
  getServiceSize,
  listDeploymentsByProject,
  listDeploymentsByService,
  listDomainsByProject,
  listCloudFunctions,
  listDomainsByService,
  listEnvVarKeysByProject,
  listEnvVarsByService,
  listProjects,
  CLIENT_VERSION,
  NaijaCloudError,
  NotLoggedInError,
  SCOPE_BY_TARGET,
  TARGET_BY_SCOPE,
  setClientTag,
  setEnvVar,
  triggerDeploy,
} from "../api/index.js";
import type { BucketEdgeSettings, EnvTarget, FailoverSettings, ServiceEnvVar } from "../api/index.js";
import { BACKEND_TEMPLATES, createBackend, getBackendKeys } from "../api/backends.js";
import { scopeForService } from "../commands/env.js";
import { checkSupabaseProject } from "../commands/supabase-import.js";
import {
  listApplied,
  migrationTarget,
  planMigrations,
  readMigrationDir,
  runMigrations,
} from "../commands/migrate.js";
import type { MigrationFile } from "../commands/migrate.js";
import { deployFunction } from "../commands/functions.js";
import { DOWNGRADE_WARNING } from "../commands/plan.js";
import { pickSource } from "../commands/services.js";
import { getServiceRequests } from "../api/requests.js";
import { getServiceLogs, SERVICE_LOGS_MAX } from "../api/service-logs.js";
import { appTierOrFree, familyOf, formatMonthly, formatNaira, parseTier, pricesFor, tierLabel } from "../tiers.js";

const SERVER_NAME = "naijacloud";
const SERVER_VERSION = CLIENT_VERSION;

/** stdout belongs to the MCP protocol; diagnostics go to stderr. */
export function logStderr(message: string): void {
  process.stderr.write(`[naijacloud-mcp] ${message}\n`);
}

/* -------------------------------------------------------------------------- */
/* Result helpers                                                             */
/* -------------------------------------------------------------------------- */

type ToolResult = CallToolResult;

function ok(data: unknown): ToolResult {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/**
 * Turns any thrown value into a short, actionable message. Auth problems keep
 * their specific wording; nothing here ever includes a stack trace or a token.
 */
function toMessage(error: unknown): string {
  if (error instanceof NotLoggedInError) return error.message;
  if (error instanceof NaijaCloudError) {
    return error.statusCode ? `NaijaCloud API error ${error.statusCode}: ${error.message}` : error.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Every handler funnels through here so no exception escapes as a protocol error. */
async function run(handler: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await handler();
  } catch (error) {
    return fail(toMessage(error));
  }
}

/** Rejects a call that supplied neither or both of the two scoping ids. */
function requireOneTarget(
  serviceId: string | undefined,
  projectId: string | undefined,
): ToolResult | null {
  if (!serviceId && !projectId) {
    return fail(
      "Provide either serviceId or projectId. Use list_projects to find a project, " +
        "then get_project to see the services inside it.",
    );
  }
  if (serviceId && projectId) {
    return fail("Provide only one of serviceId or projectId, not both.");
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Env var masking                                                            */
/* -------------------------------------------------------------------------- */

interface MaskedEnvVar {
  key: string;
  scope: string;
  secret: boolean;
  linked: boolean;
  value: string;
  valueLength: number;
}

/**
 * NaijaCloud returns environment variable values in full, so masking is this
 * server's job. Only the length survives, which is enough to confirm a write
 * landed without putting the secret into the transcript.
 */
function maskEnvVar(variable: ServiceEnvVar): MaskedEnvVar {
  return {
    key: variable.key,
    scope: variable.scope,
    secret: variable.secret,
    linked: variable.linked,
    value: "********",
    valueLength: variable.value.length,
  };
}

/* -------------------------------------------------------------------------- */
/* Server                                                                     */
/* -------------------------------------------------------------------------- */

export interface CreateServerOptions {
  /**
   * Hosted by NaijaCloud (TGL-3202) rather than run on the user's machine. Tools
   * that read the server's own disk are left out: on a laptop that disk is the
   * user's project, on a hosted server it is ours.
   */
  remote?: boolean;
}

/** Tools that read local files, so make no sense on a hosted server. */
export const LOCAL_ONLY_TOOLS: readonly string[] = ["deploy_function"];

export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Manage NaijaCloud hosting. The resource hierarchy is " +
        "Team > Project > Environment > Service > Deployment. Deployments, custom " +
        "domains and environment variables all belong to a SERVICE, not to a project. " +
        "Start with list_projects, then get_project to read a project's environments " +
        "and the services inside them — that is where serviceId values come from. " +
        "An Enterprise project (get_project_plan) can turn on regional failover per environment " +
        "(get_failover); buckets belong to the workspace and must be put on the project " +
        "(set_bucket_project) before failover can copy them. Money is in kobo (100 kobo = ₦1). " +
        "Tools that start a fee, delete a standby or move regions need confirm: true.",
    },
  );

  /* ---------------------------------------------------------------------- */
  /* Projects                                                               */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "List every NaijaCloud project the logged-in user can access, across all of " +
        "their teams. Returns each project's id, name, team and region. Read-only. " +
        "Call this first when you do not yet have a projectId; to get the serviceId " +
        "needed by most other tools, follow up with get_project.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () =>
      await run(async () => {
        const projects = await listProjects();
        if (projects.length === 0) {
          return ok("No projects found for this account.");
        }
        return ok({ count: projects.length, projects });
      }),
  );

  server.registerTool(
    "get_project",
    {
      title: "Get project details",
      description:
        "Get one project by id, including every environment (for example 'prod') and " +
        "the services inside each environment, with each service's id, type, status, " +
        "health and live URL. Read-only. This is the tool that turns a projectId into " +
        "the serviceId that list_deployments, create_deployment, list_domains, " +
        "add_domain, list_env_vars and set_env_var all need.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, as returned by list_projects."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projectId }) =>
      await run(async () => ok(await getProject(projectId))),
  );

  /* ---------------------------------------------------------------------- */
  /* Deployments                                                            */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "list_deployments",
    {
      title: "List deployments",
      description:
        "List deployments, newest first as returned by the platform. Pass serviceId " +
        "for one service's deployments, or projectId to gather deployments across " +
        "every service in the project (each result is then tagged with its service " +
        "and environment). Exactly one of the two is required. Read-only.",
      inputSchema: {
        serviceId: z
          .string()
          .min(1)
          .optional()
          .describe("Service id — the precise scope. Get it from get_project."),
        projectId: z
          .string()
          .min(1)
          .optional()
          .describe("Project id — fans out across all services in the project."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId, projectId }) =>
      await run(async () => {
        const invalid = requireOneTarget(serviceId, projectId);
        if (invalid) return invalid;

        const deployments = serviceId
          ? await listDeploymentsByService(serviceId)
          : await listDeploymentsByProject(projectId!);

        return ok({ count: deployments.length, deployments });
      }),
  );

  server.registerTool(
    "get_deployment",
    {
      title: "Get deployment",
      description:
        "Get one deployment's status and metadata: build status (QUEUED, BUILDING, " +
        "TESTING, DEPLOYING, RUNNING, FAILED, CANCELLED, SUPERSEDED), branch, commit, " +
        "author, and the error and errorCode when a build failed. Read-only. Use " +
        "get_deployment_logs for the actual build output.",
      inputSchema: {
        deploymentId: z.string().min(1).describe("Deployment id from list_deployments."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deploymentId }) =>
      await run(async () => ok(await getDeployment(deploymentId))),
  );

  server.registerTool(
    "create_deployment",
    {
      title: "Trigger a deployment",
      description:
        "Trigger a new build-and-release of a service from its currently configured " +
        "source. NOT preview-by-default: NaijaCloud services live inside a specific " +
        "project environment, so this deploys into whichever environment the service " +
        "belongs to — deploying a service in the 'prod' environment IS a production " +
        "deploy. The release is zero-downtime; the previous version keeps serving if " +
        "the build or health check fails. Side effect: starts a real build and, on " +
        "success, moves live traffic. The branch and commit parameters exist only to " +
        "be validated: NaijaCloud always deploys the branch configured on the service, " +
        "and rejects a mismatch rather than silently deploying something else.",
      inputSchema: {
        serviceId: z
          .string()
          .min(1)
          .describe(
            "Service id to deploy. Deployments are per-service; get_project lists a " +
              "project's services.",
          ),
        branch: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional assertion only. Must equal the service's configured branch, " +
              "otherwise the call is rejected. NaijaCloud cannot deploy an arbitrary branch.",
          ),
        commit: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional. NaijaCloud always deploys the branch tip, so supplying this is " +
              "rejected rather than ignored.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ serviceId, branch, commit }) =>
      await run(async () => {
        if (commit) {
          return fail(
            "NaijaCloud deploys the tip of the service's configured branch and has no " +
              "per-deploy commit override, so 'commit' cannot be honoured. Re-invoke " +
              "without it to deploy the current branch tip.",
          );
        }

        const service = await getService(serviceId);

        if (branch && service.branch && branch !== service.branch) {
          return fail(
            `Service '${service.name}' is configured to deploy branch '${service.branch}', ` +
              `not '${branch}'. NaijaCloud has no per-deploy branch override — change the ` +
              "service's source branch in the dashboard first, then deploy.",
          );
        }

        const deployment = await triggerDeploy(serviceId);
        return ok({
          triggered: true,
          deployment,
          service: {
            id: service.id,
            name: service.name,
            branch: service.branch,
            url: service.url,
          },
          environment: service.environment?.name ?? null,
          isPreviewEnvironment: service.isPreview,
          note: service.isPreview
            ? "Deploying into a preview environment."
            : "Deploying into a non-preview environment — treat this as production.",
        });
      }),
  );

  server.registerTool(
    "delete_deployment",
    {
      title: "Cancel a deployment",
      description:
        "Stop an in-flight deployment. IMPORTANT: NaijaCloud's API has no delete " +
        "operation for deployments — history is immutable — so this CANCELS the " +
        "deployment instead, which only has an effect while it is QUEUED, BUILDING, " +
        "TESTING or DEPLOYING. Cancelling does not roll back an already-live release; " +
        "the previously running version simply keeps serving. Destructive: requires " +
        "confirm=true, and returns an error without acting if confirm is not true.",
      inputSchema: {
        deploymentId: z.string().min(1).describe("Deployment id to cancel."),
        confirm: z
          .boolean()
          .describe(
            "Must be true to proceed. Set it only after the user has agreed to cancel " +
              "this specific deployment.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ deploymentId, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          return fail(
            `Refusing to cancel deployment ${deploymentId}: this is a destructive action. ` +
              "Confirm with the user, then re-invoke delete_deployment with confirm: true.",
          );
        }

        // The API answers a cancel of a finished deployment with the record
        // unchanged, so check first: "cancelled: true" next to a RUNNING status
        // would tell the agent it stopped something it did not.
        const current = await getDeployment(deploymentId);
        if (!CANCELLABLE_STATUSES.has(current.status)) {
          return fail(
            `Deployment ${deploymentId} is ${current.status}, so there is nothing to cancel: ` +
              "cancelling only stops a deployment that is QUEUED, BUILDING, TESTING or DEPLOYING. " +
              "It does not roll back a live release; `naijacloud rollback <deploymentId>` does.",
          );
        }

        const deployment = await cancelDeployment(deploymentId);
        return ok({ cancelled: deployment.status === "CANCELLED", deployment });
      }),
  );

  server.registerTool(
    "get_deployment_logs",
    {
      title: "Get deployment logs",
      description:
        "Fetch one deployment's log: its build, and what the app printed while it was " +
        "starting, each line with its level (INFO, WARN, ERROR) and stream (STDOUT, " +
        "STDERR, SYSTEM). Read-only. This is the tool to reach for when a deployment " +
        "reports FAILED and you need the cause. It stops once the app is live: for what " +
        "a running app prints, use get_service_logs.",
      inputSchema: {
        deploymentId: z.string().min(1).describe("Deployment id to read logs for."),
        limit: z
          .number()
          .int()
          .positive()
          .max(2000)
          .optional()
          .describe("Return only the last N lines. Omit for all lines the platform returns."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deploymentId, limit }) =>
      await run(async () => {
        const logs = await getDeploymentLogs(deploymentId);
        const selected = limit ? logs.slice(-limit) : logs;
        if (selected.length === 0) {
          return ok(`No log lines available for deployment ${deploymentId} yet.`);
        }
        return ok({
          deploymentId,
          totalLines: logs.length,
          returnedLines: selected.length,
          logs: selected,
        });
      }),
  );

  server.registerTool(
    "get_service_logs",
    {
      title: "Get a service's runtime logs",
      description:
        "Read what a web service or background worker is printing now, oldest line first, " +
        "each with the time it was printed. Read-only. Returns the newest lines. To watch " +
        "for new output, call again with `after` set to the last line's timestamp; to go " +
        "further back, set `before` to the first line's. Covers the container running now: " +
        "a new deploy starts a new log. For a failed build or start, use get_deployment_logs.",
      inputSchema: {
        serviceId: z.string().min(1).describe("The service's id."),
        after: z
          .string()
          .optional()
          .describe("Only lines printed after this time, e.g. 2026-12-22T19:15:51.861204518Z."),
        before: z.string().optional().describe("Only lines printed before this time (same format)."),
        limit: z.number().int().min(1).max(SERVICE_LOGS_MAX).optional().describe("Default 100."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId, after, before, limit }) =>
      await run(async () => {
        const page = await getServiceLogs(serviceId, { after, before, limit });
        if (!page.available) {
          return ok("The logs can't be read right now. Try again in a minute.");
        }
        if (!page.running) {
          return ok(
            "The service is not running, so there is nothing to read: it has not started yet, " +
              "is asleep (a Free app wakes on its next visit), or is suspended. If its last " +
              "deployment failed, get_deployment_logs has the reason.",
          );
        }
        if (page.data.length === 0) {
          return ok(
            after || before
              ? "No lines were printed in that range."
              : "The service is running and has printed nothing yet.",
          );
        }
        return ok({
          serviceId,
          count: page.data.length,
          olderLinesExist: page.hasMore,
          logs: page.data.map((l) => ({ timestamp: l.timestamp, line: stripVTControlCharacters(l.line) })),
        });
      }),
  );

  server.registerTool(
    "get_service_requests",
    {
      title: "Get a service's recent requests",
      description:
        "List a web service's recent HTTP requests, newest first, every status: method, " +
        "path, status code, time taken and when. Read-only. Use it to see whether a " +
        "webhook or an API call actually reached the app and what the app answered " +
        "(the app's own logs may say nothing). Filter by path prefix, method and status.",
      inputSchema: {
        serviceId: z.string().min(1).describe("The web service's id."),
        pathPrefix: z
          .string()
          .startsWith("/")
          .optional()
          .describe("Only paths starting with this, e.g. /api/v1/webhooks."),
        method: z
          .enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
          .optional(),
        status: z
          .enum(["OK", "REDIRECTED", "NOT_FOUND", "CLIENT_ERROR", "FAILED"])
          .optional()
          .describe("OK 2xx, REDIRECTED 3xx, NOT_FOUND 404, CLIENT_ERROR any 4xx, FAILED 5xx."),
        range: z
          .enum(["LAST_30_MIN", "LAST_HOUR", "LAST_6H", "LAST_24H", "LAST_7D", "LAST_30D"])
          .optional()
          .describe("How far back. Default LAST_24H."),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId, pathPrefix, method, status, range, limit }) =>
      await run(async () => {
        const list = await getServiceRequests(serviceId, {
          pathPrefix,
          method,
          status,
          range,
          limit,
        });
        if (!list.available) {
          return ok("Request history isn't available right now. Try again in a minute.");
        }
        if (list.data.length === 0) {
          return ok("No requests match those filters in that time range.");
        }
        return ok({ serviceId, count: list.data.length, requests: list.data });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Domains                                                                */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "list_domains",
    {
      title: "List custom domains",
      description:
        "List custom domains, with verification status (PENDING or ACTIVE) and the DNS " +
        "records the domain must point at. Pass serviceId for one service, or projectId " +
        "to list every domain across the project's services. Exactly one of the two is " +
        "required. Read-only. Note this covers custom domains only — the automatic " +
        "*.naijacloud.com URL is on the service itself, via get_project.",
      inputSchema: {
        serviceId: z.string().min(1).optional().describe("Service id — domains attach to services."),
        projectId: z.string().min(1).optional().describe("Project id — lists across all its services."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId, projectId }) =>
      await run(async () => {
        const invalid = requireOneTarget(serviceId, projectId);
        if (invalid) return invalid;

        const domains = serviceId
          ? await listDomainsByService(serviceId)
          : await listDomainsByProject(projectId!);

        return ok({ count: domains.length, domains });
      }),
  );

  server.registerTool(
    "add_domain",
    {
      title: "Add a custom domain",
      description:
        "Attach a custom domain to a service. The domain starts PENDING and only goes " +
        "ACTIVE once its DNS matches what is returned here. The response's `records` " +
        "(A records on a direct region; a CNAME plus ownership/certificate TXT records on " +
        "a tunnel region) are the instruction to hand back to the user verbatim, with any " +
        "`conflicts` to remove first. Side effect: changes the service's public routing once DNS " +
        "resolves. Does not register or buy the domain, and does not change DNS for you.",
      inputSchema: {
        serviceId: z
          .string()
          .min(1)
          .describe("Service id the domain should route to. Domains attach to services, not projects."),
        domain: z
          .string()
          .min(1)
          .describe("Fully-qualified domain, e.g. 'app.example.com' or the apex 'example.com'."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ serviceId, domain }) =>
      await run(async () => {
        const created = await addDomain(serviceId, domain);
        return ok({
          added: true,
          domain: created,
          records: dnsRecordsFor(created),
          conflicts: created.dnsTarget.conflicts ?? [],
          nextStep:
            `Create ${dnsRecordsFor(created).length === 1 ? "this DNS record" : "these DNS records"} ` +
            `for ${created.domain}: ${dnsRecordsFor(created)
              .map((record) => `${record.type} ${record.name} → ${record.value}`)
              .join("; ")}` +
            `${(created.dnsTarget.conflicts ?? []).length > 0 ? ", and remove the records listed in conflicts" : ""}` +
            ", then it verifies automatically.",
        });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Services                                                               */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "create_service",
    {
      title: "Create a web service, background worker or cron job",
      description:
        "Create a web service, background worker or cron job in an environment and queue its first build, " +
        "from exactly one source: repoFullName (a repository the team's NaijaCloud GitHub " +
        "App can reach), gitUrl (any public https git URL, no GitHub App needed) or image " +
        "(a prebuilt public Docker image, run as-is). Created at the Free size unless tier " +
        "names a paid one; each account has one free app, and when it is in use the call " +
        "fails without creating anything. A worker (Celery, Sidekiq, a queue consumer) serves no " +
        "traffic, has no Free size and needs startCommand for a repository. Side effect: creates a real service and starts a " +
        "build in that environment. Requires confirm=true.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id to create the service in (get_project lists them)."),
        name: z.string().min(1).describe("Service name, also used for its *.naijacloud.app subdomain."),
        type: z
          .enum(["web", "worker", "cron"])
          .default("web")
          .describe("web (serves HTTP), worker (runs all the time, no port or URL) or cron (runs on a schedule)."),
        repoFullName: z.string().min(1).optional().describe("owner/repo, built through the GitHub App."),
        gitUrl: z.string().min(1).optional().describe("Public https git URL, e.g. https://github.com/acme/api."),
        image: z.string().min(1).optional().describe("Docker image reference, e.g. ghcr.io/acme/api:1.8.0."),
        branch: z.string().min(1).optional().describe("Branch to build (git sources only)."),
        buildCommand: z.string().optional().describe("Build command (git sources only)."),
        startCommand: z
          .string()
          .optional()
          .describe("Web: start command (for an image, overrides the image's command). Cron: the command run on each schedule."),
        schedule: z.string().optional().describe("Cron expression; required for type cron, e.g. '0 3 * * *'."),
        port: z.number().int().min(1).max(65535).optional().describe("Port the web service listens on."),
        tier: z
          .enum(["free", "starter", "pro", "pro-max", "pro-ultra"])
          .default("free")
          .describe("Size. Free unless a paid size is named; prices at naijacloud.com/pricing."),
        confirm: z.boolean().describe("Must be true: this creates a service and starts a build."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) =>
      await run(async () => {
        if (input.confirm !== true) {
          return fail("create_service creates a real service and starts a build. Re-invoke with confirm=true.");
        }
        const source = pickSource({ repo: input.repoFullName, git: input.gitUrl, image: input.image });
        const type = input.type === "cron" ? "CRON" : input.type === "worker" ? "WORKER" : "WEB";
        if (type === "WORKER") {
          if (!input.tier || appTierOrFree(input.tier) === "FREE") {
            return fail("A background worker has no Free size. Pass tier: starter, pro, pro-max or pro-ultra.");
          }
          if (input.port !== undefined) return fail("A background worker serves no traffic, so port does not apply.");
          if (input.schedule) return fail("A background worker runs all the time. For a schedule, use type cron.");
          if (source.sourceType !== "DOCKER_IMAGE" && !input.startCommand?.trim()) {
            return fail("A background worker built from a repository needs startCommand, e.g. 'celery -A app worker'.");
          }
        }
        if (type === "CRON" && !input.schedule) return fail("A cron job needs a schedule, e.g. '0 3 * * *'.");
        if (type === "CRON" && source.sourceType !== "DOCKER_IMAGE" && !input.startCommand?.trim()) {
          return fail("A cron job built from a repository needs startCommand, the command run on each schedule.");
        }
        const spec: Parameters<typeof createRuntimeService>[0] = {
          environmentId: input.environmentId,
          name: input.name,
          type,
          ...source,
          tier: appTierOrFree(input.tier),
        };
        if (input.branch && source.sourceType !== "DOCKER_IMAGE") spec.branch = input.branch;
        if (input.buildCommand && source.sourceType !== "DOCKER_IMAGE") spec.buildCommand = input.buildCommand;
        if (input.startCommand?.trim()) {
          if (type === "CRON") spec.command = input.startCommand;
          else if (source.sourceType === "DOCKER_IMAGE") spec.imageCommand = input.startCommand;
          else spec.startCommand = input.startCommand;
        }
        if (input.schedule) spec.schedule = input.schedule;
        if (input.port !== undefined) spec.port = input.port;
        const service = await createRuntimeService(spec);
        return ok({
          created: true,
          service,
          nextStep:
            "The first build is queued. list_deployments with this serviceId shows its progress; " +
            "get_deployment_logs shows the build output.",
        });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Environment variables                                                  */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "list_env_vars",
    {
      title: "List environment variables",
      description:
        "List a service's environment variables. VALUES ARE ALWAYS MASKED — only the " +
        "key, scope, secret flag and value length are returned, never the value itself, " +
        "so this is safe to call without leaking secrets. Pass serviceId for one " +
        "service, or projectId to list variable KEYS across every service in the " +
        "project. Exactly one of the two is required. Read-only.",
      inputSchema: {
        serviceId: z.string().min(1).optional().describe("Service id — env vars belong to services."),
        projectId: z
          .string()
          .min(1)
          .optional()
          .describe("Project id — returns key names per service, no values at all."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId, projectId }) =>
      await run(async () => {
        const invalid = requireOneTarget(serviceId, projectId);
        if (invalid) return invalid;

        if (serviceId) {
          const variables = await listEnvVarsByService(serviceId);
          return ok({
            serviceId,
            count: variables.length,
            note: "Values are masked by this MCP server and never returned.",
            envVars: variables.map(maskEnvVar),
          });
        }

        const perService = await listEnvVarKeysByProject(projectId!);
        return ok({
          projectId,
          note: "Key names only — no values are read from the platform for project-wide listings.",
          services: perService,
        });
      }),
  );

  server.registerTool(
    "set_env_var",
    {
      title: "Set an environment variable",
      description:
        "Create or update one environment variable on a service, upserting by key and " +
        "leaving the service's other variables untouched. The target parameter selects " +
        "the scope; when omitted it is the scope the service's environment reads (DEV in " +
        "an environment named dev, UAT in uat or a preview, PROD in prod), because a " +
        "dev environment never receives PROD-scoped variables. 'production' maps to PROD, " +
        "'development' to DEV and 'preview' to UAT, NaijaCloud's pre-production scope. " +
        "Sensitive and side-effecting: it writes a value that may be a credential, and " +
        "the response reports needsRedeploy when the service must redeploy to pick the " +
        "change up. Requires confirm=true and returns an error without writing " +
        "otherwise. The value is never echoed back.",
      inputSchema: {
        serviceId: z.string().min(1).describe("Service id to set the variable on."),
        key: z
          .string()
          .min(1)
          .regex(
            /^[A-Za-z_][A-Za-z0-9_]*$/,
            "Environment variable names must start with a letter or underscore and contain only letters, digits and underscores.",
          )
          .describe("Variable name, e.g. 'DATABASE_URL'."),
        value: z.string().describe("Value to store. Never echoed back in the response."),
        target: z
          .enum(["production", "preview", "development", "all"])
          .optional()
          .describe(
            "Scope to write. Omit it to use the scope the service's environment reads. " +
              "'preview' means UAT; 'all' applies the variable to every scope.",
          ),
        secret: z
          .boolean()
          .optional()
          .describe("Mark the variable as a secret on the platform. Recommended for credentials."),
        confirm: z
          .boolean()
          .describe(
            "Must be true to proceed. Set it only after the user has agreed to this " +
              "specific write.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ serviceId, key, value, target, secret, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          return fail(
            `Refusing to set '${key}' on service ${serviceId}: writing an environment ` +
              "variable is a sensitive action. Confirm with the user, then re-invoke " +
              "set_env_var with confirm: true.",
          );
        }

        const scope =
          target !== undefined ? SCOPE_BY_TARGET[target] : (await scopeForService(serviceId)).scope;
        const chosen: EnvTarget = target ?? TARGET_BY_SCOPE[scope];
        const result = await setEnvVar(serviceId, key, value, scope, secret);

        return ok({
          updated: true,
          serviceId,
          key,
          target: chosen,
          scope,
          needsRedeploy: result.needsRedeploy,
          warnings: result.warnings,
          note: result.needsRedeploy
            ? "Redeploy the service with create_deployment for this to take effect."
            : "Change is live; no redeploy required.",
          envVars: result.envVars.map(maskEnvVar),
        });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Functions                                                              */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "list_functions",
    {
      title: "List functions",
      description:
        "List one environment's functions (the project's production environment — production, else prod, else its oldest — unless " +
          "environmentId names another): name, status (DEPLOYING, LIVE, SLEEPING, FAILED, " +
        "ERRORING, STOPPED), URL, calls and errors in the last 24 hours, and the live " +
        "and latest versions. Read-only.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, from list_projects."),
        environmentId: z.string().min(1).optional().describe("Environment id. Omit for the project's production environment (production, else prod, else its oldest)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projectId, environmentId }) =>
      await run(async () => {
        const functions = await listCloudFunctions(projectId, { environmentId });
        return ok({ count: functions.length, functions });
      }),
  );

  // Reads code from the working directory: a hosted server has none of the user's.
  if (!options.remote) {
    server.registerTool(
      "deploy_function",
      {
        title: "Deploy a function",
        description:
          "Deploy a function from local code: one .ts/.js/.mjs file or a folder with " +
          "index.ts (Supabase-compatible: Deno.serve(handler) or export default handler). " +
          "Without path it looks for ./<name>.ts, ./supabase/functions/<name>/, " +
          "./functions/<name>/ and ./<name>/ under the server's working directory. Creates " +
          "the function on first deploy, a new version after. Waits for the build and " +
          "returns the URL, or ok: false with the error and the build log tail; a failed " +
          "deploy leaves the previous version live. Name: lower-case letters, numbers and " +
          "dashes, up to 40 characters. Code limit 20 MB.",
        inputSchema: {
          projectId: z.string().min(1).describe("Project id, from list_projects."),
          name: z.string().min(1).describe("Function name, e.g. send-receipt."),
          path: z.string().min(1).optional().describe("File or folder holding the code."),
          environmentId: z
            .string()
            .min(1)
            .optional()
            .describe("Environment id. Omit for the project's production environment (production, else prod, else its oldest)."),
          entrypoint: z.string().min(1).optional().describe("A folder's entry file, if not index.ts."),
          tier: z
            .enum(["free", "starter", "pro", "pro-max", "pro-ultra"])
            .optional()
            .describe(
              "Size of the functions runtime, used only when this deploy creates it. Without it " +
                "the runtime is Free while the workspace has its one free runtime.",
            ),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ projectId, name, path, environmentId, entrypoint, tier }) =>
        await run(async () => {
          const outcome = await deployFunction({
            name,
            project: projectId,
            env: environmentId,
            file: path,
            entry: entrypoint,
            tier: tier === undefined ? undefined : parseTier(tier, "compute"),
            cwd: process.cwd(),
            command: `naijacloud functions deploy ${name} --project ${projectId} (MCP)`,
          });
          return outcome.ok ? ok(outcome) : { ...ok(outcome), isError: true };
        }),
    );
  }

  server.registerTool(
    "delete_function",
    {
      title: "Delete a function",
      description:
        "Delete a function by id (from list_functions). Its URL stops working at once and " +
        "its logs are removed with it. Destructive and irreversible: requires confirm=true.",
      inputSchema: {
        functionId: z.string().min(1).describe("Function id, from list_functions."),
        confirm: z
          .boolean()
          .describe("Must be true. Set it only after the user agreed to delete this function."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ functionId, confirm }) =>
      await run(async () => {
        const fn = await getCloudFunction(functionId);
        if (confirm !== true) {
          return fail(
            `Refusing to delete ${fn.name}: its URL stops working at once. Confirm with ` +
              "the user, then call delete_function again with confirm: true.",
          );
        }
        await deleteCloudFunction(functionId);
        return ok({ deleted: true, id: fn.id, name: fn.name });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Enterprise: plan, add-ons, regional failover, buckets (TGL-3188)       */
  /* ---------------------------------------------------------------------- */

  /** The workspace a bucket tool acts in: given, the project's, or the only one. */
  async function workspaceFor(workspaceId: string | undefined, projectId: string | undefined): Promise<string> {
    if (workspaceId) return workspaceId;
    if (projectId) return await getProjectWorkspaceId(projectId);
    const teams = await listTeams();
    const only = teams[0];
    if (teams.length === 1 && only) return only.id;
    throw new Error(
      `This account has ${teams.length} workspaces; pass workspaceId (the teamId from list_projects) ` +
        "or the projectId the bucket belongs with.",
    );
  }

  const bucketTarget = {
    bucket: z.string().min(1).describe("Bucket name."),
    workspaceId: z
      .string()
      .min(1)
      .optional()
      .describe("Workspace (team) id the bucket is in. Omit to use projectId's workspace, or your only one."),
    projectId: z.string().min(1).optional().describe("A project in the bucket's workspace, to find the workspace."),
    region: z
      .string()
      .min(1)
      .optional()
      .describe("The bucket's region key (e.g. af-west). Omit for environmentId's failover region, else the workspace default."),
    environmentId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "An environment whose failover sets the region when region is omitted: its home region " +
          "(homeRegionKey) for listing and set_bucket_project, the region serving now for the edge tools.",
      ),
  };

  /** region, else the environment's failover region key, else the workspace default. */
  async function regionFor(
    region: string | undefined,
    environmentId: string | undefined,
    use: "home" | "serving",
  ): Promise<string | undefined> {
    if (region) return region;
    if (!environmentId) return undefined;
    const failover = await getEnvironmentFailover(environmentId);
    const key = use === "serving" ? failover.protection?.servingRegionKey ?? failover.homeRegionKey : failover.homeRegionKey;
    return key ?? undefined;
  }

  const confirmField = (what: string) =>
    z.boolean().describe(`Must be true. Set it only after the user agreed to ${what}.`);

  server.registerTool(
    "get_project_plan",
    {
      title: "Get a project's plan",
      description:
        "A project's plan: STANDARD or ENTERPRISE, since when, whether Enterprise is paused for an " +
        "empty wallet (and the least top-up that resumes it), the fee accrued this month, whether the " +
        "caller may change it (workspace owner only), and each plan's price and features. Money is in " +
        "kobo (100 kobo = ₦1). Read-only.",
      inputSchema: { projectId: z.string().min(1).describe("Project id, from list_projects.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projectId }) => await run(async () => ok(await getProjectPlan(projectId))),
  );

  server.registerTool(
    "set_project_plan",
    {
      title: "Change a project's plan",
      description:
        "Move a project to ENTERPRISE or STANDARD. ENTERPRISE costs ₦150,000 a month, taken from the " +
        "wallet by the hour from now (the wallet must hold at least a day of it), and turns on regional " +
        "failover, the Nigerian Edge and image optimisation. STANDARD stops the fee at once; the " +
        "project's bucket edge addresses stop serving unless it has the Nigerian Edge add-on, and a " +
        "failover already on keeps running (billed) but cannot be turned on again once off. Those " +
        "features with it. Workspace owner only. Billable: requires confirm=true; without it the call " +
        "returns the price and changes nothing.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, from list_projects."),
        plan: z.enum(["STANDARD", "ENTERPRISE"]).describe("The plan to move to."),
        confirm: confirmField("this plan change and its cost"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ projectId, plan, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          const current = await getProjectPlan(projectId);
          const option = current.options.find((entry) => entry.plan === plan);
          return fail(
            `Refusing to move the project to ${plan} without confirm: true. It is on ${current.plan} now. ` +
              (plan === "ENTERPRISE"
                ? `Enterprise costs ${option ? `${formatNaira(option.monthlyKobo)}/month` : "a monthly fee"} from the wallet, by the hour. `
                : `Standard stops the Enterprise fee at once. ${DOWNGRADE_WARNING} `) +
              "Confirm with the user, then call set_project_plan again with confirm: true.",
          );
        }
        return ok({ ok: true, plan: await setProjectPlan(projectId, plan) });
      }),
  );

  server.registerTool(
    "list_project_addons",
    {
      title: "List a project's add-ons",
      description:
        "A project's add-ons (NIGERIAN_EDGE, IMAGE_OPTIMISATION): price in kobo, what is included, " +
        "which are on and this month's fee. includedInPlan is true on Enterprise, which includes them " +
        "all, so none can be added. Read-only.",
      inputSchema: { projectId: z.string().min(1).describe("Project id, from list_projects.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projectId }) => await run(async () => ok(await getProjectAddons(projectId))),
  );

  server.registerTool(
    "resize_service",
    {
      title: "Change a service's size",
      description:
        "Change an existing app, worker, cron job or database to another size, as Settings → Size does " +
        "in the dashboard. Sizes: starter (512 MB; dev for a database), pro (1 GB), pro-max (2 GB), " +
        "pro-ultra (4 GB; not for Redis/Valkey). Billed hourly at the new size from now; an app or worker " +
        "redeploys at once and a database restarts. Requires workspace ADMIN. Billable: requires " +
        "confirm=true; without it the call returns the new size's price and changes nothing.",
      inputSchema: {
        serviceId: z.string().min(1).describe("Service id, from list_services or get_project."),
        tier: z.string().min(1).describe("starter | dev | pro | pro-max | pro-ultra"),
        confirm: confirmField("the new size, its monthly price and the restart"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ serviceId, tier: raw, confirm }) =>
      await run(async () => {
        const service = await getServiceSize(serviceId);
        const family = familyOf(service.type);
        const tier = parseTier(raw, family);
        if (confirm !== true) {
          // The price is shown when the catalog answers; never a reason to fail.
          const row = await getServiceTierPrices()
            .then((all) => pricesFor(all, service.type).find((entry) => entry.tier === tier))
            .catch(() => undefined);
          return fail(
            `Refusing to resize ${service.name} to ${tierLabel(tier, family)} without confirm: true. ` +
              (row ? `It costs ${formatMonthly(row.priceKobo, row.currency)}, billed hourly. ` : "") +
              "It restarts the service. Confirm with the user, then call resize_service again with confirm: true.",
          );
        }
        return ok(await resizeService(serviceId, tier));
      }),
  );

  server.registerTool(
    "add_project_addon",
    {
      title: "Add an add-on to a project",
      description:
        "Add NIGERIAN_EDGE (₦30,000 a month from the wallet by the hour, plus traffic past what is " +
        "included) or IMAGE_OPTIMISATION (no monthly fee; resizes bill as usage) to a project on " +
        "Standard. Workspace owner only. Billable: requires confirm=true; without it the call returns " +
        "the price and changes nothing.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, from list_projects."),
        addon: z.enum(["NIGERIAN_EDGE", "IMAGE_OPTIMISATION"]),
        confirm: confirmField("adding this add-on and its cost"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ projectId, addon, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          const entry = (await getProjectAddons(projectId)).addons.find((row) => row.addon === addon);
          return fail(
            `Refusing to add ${addon} without confirm: true. ` +
              (entry ? `It costs ${formatNaira(entry.monthlyKobo)}/month. ` : "") +
              "Confirm with the user, then call add_project_addon again with confirm: true.",
          );
        }
        return ok({ ok: true, addons: await addProjectAddon(projectId, addon) });
      }),
  );

  server.registerTool(
    "remove_project_addon",
    {
      title: "Remove an add-on from a project",
      description:
        "Remove an add-on: its fee stops at once and its feature switches off (for NIGERIAN_EDGE, the " +
        "project's buckets stop being served through the edge). Workspace owner only. Requires confirm=true.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, from list_projects."),
        addon: z.enum(["NIGERIAN_EDGE", "IMAGE_OPTIMISATION"]),
        confirm: confirmField("removing this add-on"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ projectId, addon, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          return fail(
            `Refusing to remove ${addon} without confirm: true: its feature switches off at once. ` +
              "Confirm with the user, then call remove_project_addon again with confirm: true.",
          );
        }
        return ok({ ok: true, addons: await removeProjectAddon(projectId, addon) });
      }),
  );

  server.registerTool(
    "get_failover",
    {
      title: "Get an environment's regional failover",
      description:
        "An environment's regional failover: whether the project is entitled (Enterprise), blockers " +
        "that stop it being turned on, home and standby regions, the database and apps it copies, the " +
        "project's buckets and whether each is copied, the standby's monthly cost in kobo, and — when " +
        "on — its protection (state, serving region, standby lag, auto-failover settings, whether a " +
        "switch can start, history, per-bucket sync). Read-only.",
      inputSchema: { environmentId: z.string().min(1).describe("Environment id, from get_project.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ environmentId }) => await run(async () => ok(await getEnvironmentFailover(environmentId))),
  );

  server.registerTool(
    "get_service_failover",
    {
      title: "Get a service's failover protection",
      description:
        "One service's regional failover protection: state, serving and standby regions, standby lag, " +
        "whether a planned switch can start, moves (newest first) and buckets copied. Returns " +
        "{ protected: false } when the service is not protected. Poll this after switch_failover_region. " +
        "Read-only.",
      inputSchema: { serviceId: z.string().min(1).describe("Service id, from get_project.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ serviceId }) =>
      await run(async () => {
        return ok({ serviceId, ...(await getServiceFailover(serviceId)) });
      }),
  );

  server.registerTool(
    "turn_on_failover",
    {
      title: "Turn on regional failover",
      description:
        "Turn on regional failover for an environment: a standby of its Postgres database and every " +
        "app in the other region, and copies of the project's buckets (all of its home-region buckets " +
        "unless `buckets` names some), set up in the background. Needs the project's Enterprise plan; " +
        "the standby bills as usage (see standbyMonthlyKobo from get_failover) and bucket copies as " +
        "storage. Billable: requires confirm=true; without it the call returns the cost and changes nothing.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id, from get_project."),
        buckets: z
          .array(z.string().min(1))
          .optional()
          .describe("The project's buckets to copy. Omit for every one in the home region."),
        confirm: confirmField("turning failover on and paying for the standby"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ environmentId, buckets, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          const failover = await getEnvironmentFailover(environmentId);
          return fail(
            "Refusing to turn failover on without confirm: true. The standby costs " +
              `${formatNaira(failover.standbyMonthlyKobo)}/month, billed as usage` +
              (failover.blockers.length > 0 ? `; it cannot be turned on yet: ${failover.blockers.join("; ")}` : "") +
              ". Confirm with the user, then call turn_on_failover again with confirm: true.",
          );
        }
        return ok({ ok: true, failover: await turnOnFailover(environmentId, buckets) });
      }),
  );

  server.registerTool(
    "turn_off_failover",
    {
      title: "Turn off regional failover",
      description:
        "Turn off an environment's regional failover: copying stops and the standby database and apps " +
        "are deleted; bucket copies stay. Refused while the environment runs from its standby region " +
        "(switch back first). Destructive: requires confirm=true.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id, from get_project."),
        confirm: confirmField("deleting the standby"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ environmentId, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          return fail(
            "Refusing to turn failover off without confirm: true: the standby database and apps are " +
              "deleted. Confirm with the user, then call turn_off_failover again with confirm: true.",
          );
        }
        await turnOffFailover(environmentId);
        return ok({ ok: true, environmentId, failover: "off" });
      }),
  );

  server.registerTool(
    "update_failover_settings",
    {
      title: "Change when an environment fails over by itself",
      description:
        "Automatic failover on or off. It moves only after the serving region has been down for 15 " +
        "minutes, never because it is slow; slowThresholdMs (500–60000) and slowWindowSeconds (60–3600) " +
        "only set what the status reports as slow. Omitted fields keep their value. " +
        "A planned switch is always possible either way. Not billable.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id, from get_project."),
        autoFailover: z.boolean().optional(),
        slowThresholdMs: z.number().int().min(500).max(60_000).optional(),
        slowWindowSeconds: z.number().int().min(60).max(3600).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ environmentId, autoFailover, slowThresholdMs, slowWindowSeconds }) =>
      await run(async () => {
        const settings: FailoverSettings = {};
        if (autoFailover !== undefined) settings.autoFailover = autoFailover;
        if (slowThresholdMs !== undefined) settings.slowThresholdMs = slowThresholdMs;
        if (slowWindowSeconds !== undefined) settings.slowWindowSeconds = slowWindowSeconds;
        if (Object.keys(settings).length === 0) {
          return fail("Nothing to change: pass autoFailover, slowThresholdMs or slowWindowSeconds.");
        }
        return ok({ ok: true, failover: await updateFailover(environmentId, settings) });
      }),
  );

  server.registerTool(
    "switch_failover_region",
    {
      title: "Switch a service to its standby region, or back",
      description:
        "A planned move of a protected service to its standby region, or back home, with no data lost: " +
        "writes pause while the standby catches up, then it takes over. Runs in the background; poll " +
        "get_service_failover. Check canSwitch there first. Disruptive: requires confirm=true.",
      inputSchema: {
        serviceId: z.string().min(1).describe("Service id, from get_project."),
        confirm: confirmField("pausing writes and moving the service to the other region"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ serviceId, confirm }) =>
      await run(async () => {
        if (confirm !== true) {
          return fail(
            "Refusing to switch regions without confirm: true: writes pause while it runs. Confirm with " +
              "the user, then call switch_failover_region again with confirm: true.",
          );
        }
        return ok({ ok: true, serviceId, failover: await switchServiceFailover(serviceId) });
      }),
  );

  server.registerTool(
    "add_failover_bucket",
    {
      title: "Copy one more bucket to the standby region",
      description:
        "For an environment with failover on: start copying one more of the project's buckets to the " +
        "standby region. The bucket must be on the project first (set_bucket_project). The copy keeps " +
        "the bucket's access and bills as storage.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id, from get_project."),
        bucket: z.string().min(1).describe("One of the project's buckets."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ environmentId, bucket }) =>
      await run(async () => ok({ ok: true, failover: await addFailoverBucket(environmentId, bucket) })),
  );

  server.registerTool(
    "remove_failover_bucket",
    {
      title: "Stop copying a bucket to the standby region",
      description:
        "Stop copying a bucket. Both copies are kept; nothing is deleted. Refused while the environment " +
        "runs from its standby region.",
      inputSchema: {
        environmentId: z.string().min(1).describe("Environment id, from get_project."),
        bucket: z.string().min(1).describe("A bucket failover copies now."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ environmentId, bucket }) =>
      await run(async () => ok({ ok: true, failover: await removeFailoverBucket(environmentId, bucket) })),
  );

  server.registerTool(
    "list_buckets",
    {
      title: "List buckets",
      description:
        "A workspace's buckets in one region (the workspace default unless region or environmentId " +
        "says otherwise): name, region, access (PRIVATE or PUBLIC_READ), public URL and projectId (the " +
        "project whose bill it is on, or null). With projectId, only that project's buckets. Read-only.",
      inputSchema: {
        workspaceId: bucketTarget.workspaceId,
        projectId: z.string().min(1).optional().describe("Only the buckets on this project (also finds the workspace)."),
        region: bucketTarget.region,
        environmentId: bucketTarget.environmentId,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ workspaceId, projectId, region, environmentId }) =>
      await run(async () => {
        const all = await listBuckets(
          await workspaceFor(workspaceId, projectId),
          await regionFor(region, environmentId, "home"),
        );
        const buckets = projectId ? all.filter((bucket) => bucket.projectId === projectId) : all;
        return ok({ count: buckets.length, buckets });
      }),
  );

  server.registerTool(
    "set_bucket_project",
    {
      title: "Put a bucket on a project",
      description:
        "Put a bucket on a project's bill — which is also what lets that project's regional failover " +
        "copy it — or take it off with targetProjectId: null. Costs from now on move; past months do not.",
      inputSchema: {
        ...bucketTarget,
        targetProjectId: z
          .string()
          .uuid()
          .nullable()
          .describe("The project to put the bucket on, or null to take it off any project."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ bucket, workspaceId, projectId, region, environmentId, targetProjectId }) =>
      await run(async () => {
        const workspace = await workspaceFor(workspaceId, projectId ?? targetProjectId ?? undefined);
        const where = await regionFor(region, environmentId, "home");
        return ok({ ok: true, ...(await setBucketProject(workspace, bucket, targetProjectId, where)) });
      }),
  );

  server.registerTool(
    "get_bucket_edge",
    {
      title: "Get a bucket's Nigerian Edge",
      description:
        "A bucket's Nigerian Edge: whether its project may use it (and why not), edge and image " +
        "optimisation on or off, the edge URL, image widths, caps, and this month's traffic and resizes. " +
        "Read-only.",
      inputSchema: bucketTarget,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ bucket, workspaceId, projectId, region, environmentId }) =>
      await run(async () =>
        ok(
          await getBucketEdge(
            await workspaceFor(workspaceId, projectId),
            bucket,
            await regionFor(region, environmentId, "serving"),
          ),
        ),
      ),
  );

  server.registerTool(
    "set_bucket_edge",
    {
      title: "Change a bucket's Nigerian Edge",
      description:
        "Switch the Nigerian Edge and image optimisation on or off for a public bucket, or change its " +
        "caps. Omitted fields keep their value. Needs the project's Enterprise plan or the Nigerian Edge " +
        "add-on; traffic and resizes past what is included bill as usage, up to the caps set here.",
      inputSchema: {
        ...bucketTarget,
        edgeEnabled: z.boolean().optional().describe("Serve the bucket through the edge. Public buckets only."),
        imagesEnabled: z.boolean().optional().describe("Resize images at /_img/w=<width>/<key>. Needs the edge on."),
        resizeCap: z.number().int().min(1000).max(10_000_000).optional().describe("Most resizes a calendar month."),
        trafficCapGb: z.number().min(0).optional().describe("Most edge traffic a calendar month, in GB; 0 removes it."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ bucket, workspaceId, projectId, region, environmentId, edgeEnabled, imagesEnabled, resizeCap, trafficCapGb }) =>
      await run(async () => {
        const settings: BucketEdgeSettings = {};
        if (edgeEnabled !== undefined) settings.edgeEnabled = edgeEnabled;
        if (imagesEnabled !== undefined) settings.imagesEnabled = imagesEnabled;
        if (resizeCap !== undefined) settings.resizeCap = resizeCap;
        if (trafficCapGb !== undefined) settings.trafficCapGb = trafficCapGb;
        if (Object.keys(settings).length === 0) {
          return fail("Nothing to change: pass edgeEnabled, imagesEnabled, resizeCap or trafficCapGb.");
        }
        const workspace = await workspaceFor(workspaceId, projectId);
        const where = await regionFor(region, environmentId, "serving");
        return ok({ ok: true, edge: await setBucketEdge(workspace, bucket, settings, where) });
      }),
  );

  server.registerTool(
    "purge_bucket_edge",
    {
      title: "Clear a bucket's Nigerian Edge cache",
      description: "Clear a bucket's edge cache: the next request for every file fetches it from storage again.",
      inputSchema: bucketTarget,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ bucket, workspaceId, projectId, region, environmentId }) =>
      await run(async () => {
        const workspace = await workspaceFor(workspaceId, projectId);
        const where = await regionFor(region, environmentId, "serving");
        return ok({ ok: true, edge: await purgeBucketEdge(workspace, bucket, where) });
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Backends and the Supabase import                                       */
  /* ---------------------------------------------------------------------- */

  server.registerTool(
    "create_backend",
    {
      title: "Create a backend",
      description:
        "Create a NaijaCloud backend in a project environment: a Postgres database with auth, " +
        "storage and keys in front of it, the shape a Supabase client expects. region and tier are " +
        "optional (the API picks defaults). template seeds it: EMPTY, PAYSTACK, FLUTTERWAVE or " +
        "WHATSAPP. Side effect: creates a real backend and its database. Requires confirm=true. " +
        "Returns the backend (state PROVISIONING at first) with its URL and anon key.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project id, from list_projects."),
        environmentId: z.string().min(1).describe("Environment id in that project (get_project lists them)."),
        name: z.string().min(1).describe("Backend name."),
        region: z.string().min(1).optional().describe("Region key; omitted, the API picks one."),
        tier: z
          .enum(["free", "dev", "pro", "pro-max", "pro-ultra"])
          .optional()
          .describe("Database size; omitted, the API default. Prices at naijacloud.com/pricing."),
        template: z.enum(BACKEND_TEMPLATES as [string, ...string[]]).default("EMPTY").describe("What it starts with."),
        confirm: z.boolean().describe("Must be true: this creates a backend and its database."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) =>
      await run(async () => {
        if (input.confirm !== true) {
          return fail("create_backend creates a real backend and its database. Re-invoke with confirm=true.");
        }
        const backend = await createBackend({
          projectId: input.projectId,
          environmentId: input.environmentId,
          name: input.name,
          region: input.region,
          tier: input.tier ? parseTier(input.tier, "data") : undefined,
          template: input.template as (typeof BACKEND_TEMPLATES)[number],
        });
        return ok({ created: true, backend });
      }),
  );

  server.registerTool(
    "get_backend_keys",
    {
      title: "Get a backend's keys",
      description:
        "A backend's URL, anon key and service-role key, read from the backend itself. The " +
        "service-role key is null unless the API key belongs to a workspace admin. " +
        "The service-role key bypasses row-level security: use it only in server-side code and " +
        "environment variables, never in a browser app or a commit, and do not repeat it to the " +
        "user unless they asked for it. Read-only.",
      inputSchema: {
        backendId: z.string().min(1).describe("Backend id, from create_backend."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ backendId }) =>
      await run(async () => {
        const keys = await getBackendKeys(backendId);
        return ok({
          ...keys,
          warning:
            keys.serviceRoleKey === null
              ? "serviceRoleKey is null: only a workspace admin may read it."
              : "serviceRoleKey bypasses row-level security. Keep it server-side and out of git.",
        });
      }),
  );

  server.registerTool(
    "import_supabase_dry_run",
    {
      title: "Check a Supabase project for import",
      description:
        "Dry run of a Supabase import: reads the Supabase project and reports what an import would " +
        "move — tables with row estimates and RLS policies, auth users and providers, storage buckets, " +
        "Edge Functions, extensions (supported or not), what cannot move, and warnings. Changes nothing " +
        "on either side and never starts an import; the user runs `njc import supabase --apply` for " +
        "that. connectionString must be Supabase's Session pooler string (host *.pooler.supabase.com, " +
        "port 5432): the direct host db.<ref>.supabase.co is IPv6-only and the Transaction pooler " +
        "(port 6543) cannot copy a database. The key and the connection string are sent to NaijaCloud " +
        "once and never returned. Waits for the check (usually under a minute).",
      inputSchema: {
        projectId: z.string().min(1).describe("NaijaCloud project id to import into, from list_projects."),
        environmentId: z.string().min(1).optional().describe("Environment id; omit for the API's default."),
        supabaseUrl: z.string().min(1).describe("https://<ref>.supabase.co"),
        serviceRoleKey: z.string().min(1).describe("The Supabase project's service-role key."),
        connectionString: z.string().min(1).describe("Supabase's Session pooler connection string."),
        jwtSecret: z
          .string()
          .optional()
          .describe("Optional: the project's legacy JWT secret. Keeps its keys and users' sessions working."),
        accessToken: z
          .string()
          .optional()
          .describe("Optional: a Supabase personal access token (sbp_…). Also carries auth settings and Edge Functions."),
      },
      // Records the import (so the user can --apply it later), but moves and changes nothing.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) =>
      await run(async () => {
        const checked = await checkSupabaseProject(input);
        const result = {
          importId: checked.id,
          status: checked.status,
          supabaseRef: checked.supabaseRef,
          error: checked.error,
          report: checked.report,
        };
        return checked.status === "CHECK_FAILED" ? { ...ok(result), isError: true } : ok(result);
      }),
  );

  /* ---------------------------------------------------------------------- */
  /* Schema migrations                                                      */
  /* ---------------------------------------------------------------------- */

  const migrationTargetSchema = {
    serviceId: z.string().min(1).optional().describe("The Postgres service to migrate (get_project lists services)."),
    backendId: z.string().min(1).optional().describe("Or a backend id (create_backend): its database is migrated."),
  };
  const migrationFilesSchema = {
    files: z
      .array(
        z.object({
          name: z.string().min(1).describe("File name, e.g. 20260101120000_create_todos.sql. Letters, digits, . _ -"),
          sql: z.string().min(1).describe("The file's SQL."),
        }),
      )
      .optional()
      .describe("Migration files in the order to apply them."),
    ...(options.remote
      ? {}
      : {
          directory: z
            .string()
            .min(1)
            .optional()
            .describe("Instead of files: a local directory; its .sql files run in name order (e.g. supabase/migrations)."),
        }),
  };

  const migrationFiles = (input: { files?: MigrationFile[] | undefined; directory?: string | undefined }): MigrationFile[] => {
    if (input.files && input.directory) throw new Error("Provide files or directory, not both.");
    if (input.directory) return readMigrationDir(input.directory);
    if (input.files) return input.files;
    throw new Error(options.remote ? "Provide files: [{ name, sql }]." : "Provide files: [{ name, sql }], or directory.");
  };

  server.registerTool(
    "run_migrations",
    {
      title: "Run schema migrations",
      description:
        "Apply SQL migration files to a Postgres database or a backend's database. This is how to change " +
        "a NaijaCloud database's schema: never by hand. Applied files are recorded in " +
        "public._naijacloud_migrations (name, checksum, applied_at), created if missing. Files already " +
        "applied are skipped; if an applied file's contents changed the run is refused (write a new file " +
        "instead). All pending files run in ONE transaction: if any fails, none is applied, and the result " +
        "names the failing file and the database's error. dry_run=true lists what would run and changes " +
        "nothing. Limits: 100,000 characters per request (split=true allows several transactions of whole " +
        "files, stopping at the first failure), about 15 s per request, no BEGIN/COMMIT inside files, no " +
        "CREATE INDEX CONCURRENTLY, no psql backslash commands. Side effect when not a dry run: changes the " +
        "database schema and data as the files say.",
      inputSchema: {
        ...migrationTargetSchema,
        ...migrationFilesSchema,
        dry_run: z.boolean().default(false).describe("List what would run; change nothing."),
        split: z
          .boolean()
          .default(false)
          .describe("Allow more than one transaction when the files exceed one request. Default false."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (input) =>
      await run(async () => {
        const files = migrationFiles(input as { files?: MigrationFile[]; directory?: string });
        const serviceId = await migrationTarget(input);
        const result = await runMigrations(serviceId, files, { dryRun: input.dry_run, split: input.split });
        return result.failed ? { ...ok(result), isError: true } : ok(result);
      }),
  );

  server.registerTool(
    "list_migrations",
    {
      title: "List schema migrations",
      description:
        "The migrations recorded as applied on a Postgres database (public._naijacloud_migrations), " +
        "oldest first. Give files (or a directory, locally) to also see which are pending and which " +
        "were edited after being applied. Read-only.",
      inputSchema: { ...migrationTargetSchema, ...migrationFilesSchema },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input) =>
      await run(async () => {
        const given = input as { files?: MigrationFile[]; directory?: string };
        const files = given.files || given.directory ? migrationFiles(given) : [];
        const serviceId = await migrationTarget(input);
        const { tableExists, applied } = await listApplied(serviceId);
        const body: Record<string, unknown> = { serviceId, tableExists, applied };
        if (files.length > 0) {
          const plan = planMigrations(files, applied);
          body["pending"] = plan.pending.map((f) => f.name);
          body["changedSinceApplied"] = plan.changed.map((c) => c.name);
          body["appliedNotInFiles"] = plan.appliedNotInFiles;
        }
        return ok(body);
      }),
  );

  return server;
}

/** Starts the server on stdio and resolves once the transport is connected. */
export async function startMcpServer(): Promise<void> {
  // Every API call from here on says it came from the MCP server, not the CLI.
  setClientTag(`njc-mcp/${CLIENT_VERSION}`);
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logStderr("MCP server ready on stdio.");
}
