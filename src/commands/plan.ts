/**
 * `naijacloud plan` and `naijacloud addons` — what a project pays for
 * (TGL-3188).
 *
 * A project is on Standard or Enterprise. Enterprise is a monthly fee taken
 * from the wallet by the hour and turns on regional failover, the Nigerian
 * Edge and image optimisation; on Standard the edge and image optimisation can
 * be bought one at a time as add-ons. Only the workspace owner may change
 * either, and every change that starts or stops a fee asks first.
 */

import process from "node:process";

import {
  addProjectAddon,
  getProjectAddons,
  getProjectPlan,
  removeProjectAddon,
  setProjectPlan,
} from "../api/index.js";
import type { ProjectAddon, ProjectAddonName, ProjectPlan, ProjectPlanName } from "../api/index.js";
import { formatWhen, printDetail, printJson, printTable } from "../output.js";
import { programName } from "../program-name.js";
import { confirmChange, write } from "../terminal.js";
import { formatNaira } from "../tiers.js";
import { resolveProjectId } from "./resolve.js";

export interface PlanOptions {
  project: string | undefined;
  json: boolean;
}

/** The project a plan or add-on command acts on; there is no default. */
async function requireProject(reference: string | undefined, example: string): Promise<string> {
  if (reference === undefined) {
    throw new Error(
      `This needs a project. Name one:\n  ${programName()} ${example} --project <name|id>\n` +
        `Run \`${programName()} projects ls\` to see them.`,
    );
  }
  return await resolveProjectId(reference);
}

/** "Enterprise", from the API's own label when it sent one. */
function planLabel(plan: ProjectPlan, name: ProjectPlanName = plan.plan): string {
  return plan.options.find((option) => option.plan === name)?.label ?? name.charAt(0) + name.slice(1).toLowerCase();
}

/** Features as words: REGIONAL_FAILOVER → regional failover. */
function featureList(features: readonly string[]): string {
  return features.map((feature) => feature.toLowerCase().replace(/_/g, " ")).join(", ");
}

/**
 * What a move from Enterprise to Standard does beyond stopping the fee, as the
 * API documents it. Shared with the MCP tool so an agent is told the same.
 */
export const DOWNGRADE_WARNING =
  "Nigerian Edge addresses of the project's buckets stop serving within minutes unless the " +
  "project has the Nigerian Edge add-on (their settings are kept for a later upgrade). A regional " +
  "failover that is already on keeps running, its standby billed as usage, but once turned off it " +
  "cannot be turned on again on Standard.";

/** `standard`/`enterprise`, in any case. */
export function parsePlan(raw: string): ProjectPlanName {
  const wanted = raw.trim().toUpperCase();
  if (wanted === "STANDARD" || wanted === "ENTERPRISE") return wanted;
  throw new Error(`'${raw}' is not a plan. Use standard or enterprise.`);
}

/* -------------------------------------------------------------------------- */
/* Plan                                                                       */
/* -------------------------------------------------------------------------- */

export async function planShow(options: PlanOptions): Promise<void> {
  const projectId = await requireProject(options.project, "plan show");
  const plan = await getProjectPlan(projectId);

  if (options.json) {
    printJson(plan);
    return;
  }

  const current = plan.options.find((option) => option.plan === plan.plan);
  printDetail([
    ["plan", `${planLabel(plan)}${plan.enterpriseSince ? ` (since ${formatWhen(plan.enterpriseSince)})` : ""}`],
    [
      "fee",
      current && current.monthlyKobo > 0
        ? `${formatNaira(current.monthlyKobo)}/month, billed hourly from the wallet`
        : "none",
    ],
    ["this month", formatNaira(plan.accruedThisMonthKobo)],
    ["paused", plan.paused ? `yes — ${plan.unavailableReason ?? "the wallet ran out; a top-up resumes it"}` : "no"],
    ["can change", plan.canChange ? "yes" : "no (the workspace owner only)"],
  ]);

  process.stdout.write("\n");
  printTable(
    plan.options,
    [
      { header: "PLAN", value: (option) => option.label },
      { header: "PRICE", value: (option) => (option.monthlyKobo > 0 ? `${formatNaira(option.monthlyKobo)}/month` : "₦0") },
      { header: "INCLUDES", value: (option) => featureList(option.features) },
    ],
    "The API listed no plans.",
  );
  if (!plan.available) write("\nPlans cannot be chosen yet.\n");
}

export interface PlanSetOptions extends PlanOptions {
  yes: boolean;
}

/**
 * Moves a project to Standard or Enterprise. Enterprise's fee starts the
 * moment this returns, so the prompt says what it costs and how it is taken.
 */
export async function planSet(raw: string, options: PlanSetOptions): Promise<void> {
  const wanted = parsePlan(raw);
  const projectId = await requireProject(options.project, `plan set ${raw}`);
  const before = await getProjectPlan(projectId);

  if (before.plan === wanted) {
    if (options.json) printJson({ ok: true, changed: false, plan: before });
    else write(`The project is already on ${planLabel(before)}.\n`);
    return;
  }
  if (!before.available) throw new Error("Plans cannot be chosen yet.");
  if (!before.canChange) {
    throw new Error("Only the workspace owner can change a project's plan.");
  }

  const target = before.options.find((option) => option.plan === wanted);
  const leaving = before.options.find((option) => option.plan === before.plan);
  const consequence =
    wanted === "ENTERPRISE"
      ? `${planLabel(before, wanted)} costs ${formatNaira(target?.monthlyKobo ?? 0)}/month` +
        (target ? ` (${formatNaira(target.hourlyKobo)} an hour)` : "") +
        ", taken from the wallet by the hour from now. The wallet must hold at least a day of it." +
        (target && target.features.length > 0 ? `\nIt turns on: ${featureList(target.features)}.` : "")
      : `${planLabel(before)}'s fee stops now` +
        (leaving && leaving.features.length > 0
          ? `, and with it: ${featureList(leaving.features)}.`
          : ".") +
        `\n${DOWNGRADE_WARNING}`;

  const confirmed = await confirmChange({
    yes: options.yes,
    consequence,
    question: `Move the project to ${planLabel(before, wanted)}?`,
    refusal: `Changing the plan to ${planLabel(before, wanted)} changes what the project is billed.`,
  });
  if (!confirmed) return;

  const after = await setProjectPlan(projectId, wanted);
  if (options.json) {
    printJson({ ok: true, changed: true, plan: after });
    return;
  }
  process.stdout.write(`${planLabel(after)}\n`);
  if (after.paused && after.unavailableReason) write(`Paused: ${after.unavailableReason}\n`);
}

/* -------------------------------------------------------------------------- */
/* Add-ons                                                                    */
/* -------------------------------------------------------------------------- */

const ADDON_NAMES: Readonly<Record<string, ProjectAddonName>> = {
  "nigerian-edge": "NIGERIAN_EDGE",
  edge: "NIGERIAN_EDGE",
  "image-optimisation": "IMAGE_OPTIMISATION",
  "image-optimization": "IMAGE_OPTIMISATION",
  images: "IMAGE_OPTIMISATION",
};

/** `nigerian-edge`, `image-optimisation` (or the API's own NIGERIAN_EDGE). */
export function parseAddon(raw: string): ProjectAddonName {
  const key = raw.trim().toLowerCase().replace(/_/g, "-");
  const found = ADDON_NAMES[key];
  if (found) return found;
  throw new Error(`'${raw}' is not an add-on. Use nigerian-edge or image-optimisation.`);
}

/** The name `addons add` takes. */
function addonFlag(addon: ProjectAddonName): string {
  return addon.toLowerCase().replace(/_/g, "-");
}

/** What an add-on costs, in one line. */
function addonPrice(addon: ProjectAddon): string {
  const parts: string[] = [];
  parts.push(addon.monthlyKobo > 0 ? `${formatNaira(addon.monthlyKobo)}/month` : "no monthly fee");
  if (addon.includedEdgeGb > 0) parts.push(`${addon.includedEdgeGb} GB of edge traffic included`);
  if (addon.koboPerEdgeGb > 0) parts.push(`then ${formatNaira(addon.koboPerEdgeGb)}/GB`);
  if (addon.koboPer1000Resizes > 0) parts.push(`${formatNaira(addon.koboPer1000Resizes)} per 1,000 resizes`);
  return parts.join(", ");
}

export async function addonsList(options: PlanOptions): Promise<void> {
  const projectId = await requireProject(options.project, "addons ls");
  const addons = await getProjectAddons(projectId);

  if (options.json) {
    printJson(addons);
    return;
  }

  printTable(
    addons.addons,
    [
      { header: "ADDON", value: (addon) => addonFlag(addon.addon) },
      { header: "ACTIVE", value: (addon) => (addons.includedInPlan ? "in plan" : addon.active ? "yes" : "no") },
      { header: "PRICE", value: addonPrice },
      { header: "THIS MONTH", value: (addon) => formatNaira(addon.accruedThisMonthKobo), align: "right" },
      { header: "SINCE", value: (addon) => formatWhen(addon.since) },
    ],
    "The API listed no add-ons.",
  );
  if (addons.includedInPlan) write("\nThe project is on Enterprise, which includes every add-on.\n");
  if (addons.paused) write(`\nPaused: ${addons.unavailableReason ?? "the wallet ran out; a top-up resumes them"}\n`);
}

export interface AddonsChangeOptions extends PlanOptions {
  yes: boolean;
}

/** Reads the add-ons and refuses what the API would refuse, before asking. */
async function addonFor(
  projectId: string,
  name: ProjectAddonName,
): Promise<{ addons: Awaited<ReturnType<typeof getProjectAddons>>; addon: ProjectAddon | undefined }> {
  const addons = await getProjectAddons(projectId);
  if (addons.includedInPlan) {
    throw new Error("The project is on Enterprise, which includes every add-on; there is nothing to add or remove.");
  }
  if (!addons.available) throw new Error("Add-ons cannot be bought yet.");
  if (!addons.canChange) throw new Error("Only the workspace owner can change a project's add-ons.");
  return { addons, addon: addons.addons.find((entry) => entry.addon === name) };
}

export async function addonsAdd(raw: string, options: AddonsChangeOptions): Promise<void> {
  const name = parseAddon(raw);
  const projectId = await requireProject(options.project, `addons add ${addonFlag(name)}`);
  const { addon } = await addonFor(projectId, name);
  const label = addon?.label ?? addonFlag(name);

  if (addon?.active) {
    if (options.json) printJson({ ok: true, changed: false, addon: name });
    else write(`${label} is already on.\n`);
    return;
  }

  const confirmed = await confirmChange({
    yes: options.yes,
    consequence:
      `${label}: ${addon ? addonPrice(addon) : "billed from the wallet"}.` +
      (addon && addon.monthlyKobo > 0
        ? " The fee is taken from the wallet by the hour from now; the wallet must hold a day of it."
        : ""),
    question: `Add ${label}?`,
    refusal: `Adding ${label} is billed from the wallet.`,
  });
  if (!confirmed) return;

  const after = await addProjectAddon(projectId, name);
  if (options.json) {
    printJson({ ok: true, changed: true, addons: after });
    return;
  }
  process.stdout.write(`${label} added\n`);
}

export async function addonsRemove(raw: string, options: AddonsChangeOptions): Promise<void> {
  const name = parseAddon(raw);
  const projectId = await requireProject(options.project, `addons rm ${addonFlag(name)}`);
  const { addon } = await addonFor(projectId, name);
  const label = addon?.label ?? addonFlag(name);

  if (addon && !addon.active) {
    if (options.json) printJson({ ok: true, changed: false, addon: name });
    else write(`${label} is not on.\n`);
    return;
  }

  const confirmed = await confirmChange({
    yes: options.yes,
    consequence:
      `Its fee stops now and the feature switches off` +
      (name === "NIGERIAN_EDGE"
        ? ": the project's buckets stop being served through the Nigerian Edge."
        : ": images stop being resized."),
    question: `Remove ${label}?`,
    refusal: `Removing ${label} switches the feature off.`,
  });
  if (!confirmed) return;

  const after = await removeProjectAddon(projectId, name);
  if (options.json) {
    printJson({ ok: true, changed: true, addons: after });
    return;
  }
  process.stdout.write(`${label} removed\n`);
}
