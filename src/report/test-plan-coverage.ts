import type { Phase } from "@/report/types";

import { implementedTestIds, testPlan } from "@/report/test-plan-ids";

export interface TestPlanCoverage {
  /** Test plan ids at least one test of this tool checks. */
  implemented: string[];
  /** Test plan ids no test of this tool checks. */
  missing: string[];
  /** Ids of this tool's tests the test plan does not define (e.g. voided). */
  notInPlan: string[];
  total: number;
  version: string;
}

const TEST_PLAN_ROW = /^\s*\* - ((?:CI_|RPR-)\d+[a-z]*)\s*$/;
const TEST_TITLE_ID = /["'`]((?:CI_|RPR-)\d+[a-z]*):/g;

/**
 * Test ids of this tool's spec files, read from the test titles
 * ("CI_001: ...").
 */
export function readTestIds(specSources: readonly string[]): string[] {
  const ids = specSources.flatMap((source) =>
    [...source.matchAll(TEST_TITLE_ID)].map((match) => match[1] ?? ""),
  );
  return sortIds([...new Set(ids)].filter((id) => id !== ""));
}

/**
 * Test case ids of an IT-Wallet test plan table (list-table rows
 * "* - CI_001"), without the rows whose purpose is "Voided".
 */
export function readTestPlanIds(rst: string): string[] {
  const lines = rst.split("\n");
  return lines.flatMap((line, index) => {
    const id = TEST_PLAN_ROW.exec(line)?.[1];
    const purpose = lines[index + 1] ?? "";
    return id && !/Voided/.test(purpose) ? [id] : [];
  });
}

/**
 * How much of the IT-Wallet test plan of a phase this tool implements. A tool
 * sub-case (CI_083a, RPR-84b) counts for its test plan id (CI_083, RPR-84).
 */
export function resolveTestPlanCoverage(
  phase: Phase,
  plan: readonly string[] = testPlan[phase],
  testIds: readonly string[] = implementedTestIds[phase],
): TestPlanCoverage {
  const planIds = new Set(plan);
  const implemented = new Set<string>();
  const notInPlan: string[] = [];
  for (const id of testIds) {
    const planId = planIds.has(id) ? id : id.replace(/[a-z]+$/, "");
    if (planIds.has(planId)) implemented.add(planId);
    else notInPlan.push(id);
  }
  return {
    implemented: plan.filter((id) => implemented.has(id)),
    missing: plan.filter((id) => !implemented.has(id)),
    notInPlan,
    total: plan.length,
    version: testPlan.version,
  };
}

export function sortIds(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
  );
}
