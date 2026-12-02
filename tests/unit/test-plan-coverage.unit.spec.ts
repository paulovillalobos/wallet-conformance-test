import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  readTestIds,
  readTestPlanIds,
  resolveTestPlanCoverage,
} from "@/report/test-plan-coverage";
import { implementedTestIds } from "@/report/test-plan-ids";

const specSources = (dir: string) =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => readFileSync(path.join(dir, file), "utf-8"));

describe("test plan coverage", () => {
  it("lists the ids of the tests as they are (run pnpm test-plan:ids after adding or renaming a test)", () => {
    expect(implementedTestIds.issuance).toEqual(
      readTestIds(specSources("tests/conformance/issuance")),
    );
    expect(implementedTestIds.presentation).toEqual(
      readTestIds(specSources("tests/conformance/presentation")),
    );
  });

  it("reads the test plan rows, leaving the voided ones out", () => {
    const rst = [
      "  * - Test Case ID",
      "    - Purpose",
      "  * - CI_006",
      "    - Trust, Interoperability",
      "  * - CI_007",
      "    - Voided",
      "  * - CI_015a",
      "    - Issuance, Security",
    ].join("\n");

    expect(readTestPlanIds(rst)).toEqual(["CI_006", "CI_015a"]);
  });

  it("counts a tool sub-case for its test plan id and names tests the plan does not define", () => {
    const coverage = resolveTestPlanCoverage(
      "issuance",
      ["CI_015", "CI_015a", "CI_083", "CI_090"],
      ["CI_015a", "CI_079", "CI_083a", "CI_083b"],
    );

    expect(coverage.implemented).toEqual(["CI_015a", "CI_083"]);
    expect(coverage.missing).toEqual(["CI_015", "CI_090"]);
    expect(coverage.notInPlan).toEqual(["CI_079"]);
    expect(coverage.total).toBe(4);
  });
});
