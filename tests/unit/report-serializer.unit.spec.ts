import { describe, expect, it } from "vitest";

import type { ConformanceCheck } from "@/report/types";

import { serializeToVitestJson } from "@/report/serializer";

function check(
  requirementId: string,
  result: ConformanceCheck["result"],
  errorMessage?: string,
): ConformanceCheck {
  return {
    description: `${requirementId} description`,
    errorMessage,
    phase: "issuance",
    requirementId,
    result,
    timestamp: "2026-12-02T00:00:00.000Z",
  };
}

describe("serializeToVitestJson", () => {
  it("reports an ERROR check as a failed assertion with its setup failure, the other skips as pending", () => {
    const report = serializeToVitestJson({
      checks: [
        check("CI_001", "PASS"),
        check("CI_088", "ERROR", "suite setup failed: PAR refused (400)"),
        check("CI_003", "NOT_CONFIGURED", "not configured: verify = false"),
        check("CI_137", "NOT_APPLICABLE", "not applicable: dc+sd-jwt"),
        check("CI_035", "NOT_REACHED", "no trust_chain"),
      ],
      entityName: "Issuer under test",
      id: "00000000-0000-4000-8000-000000000000",
      phase: "issuance",
      startedAt: "2026-12-02T00:00:00.000Z",
      status: "FAILED",
    });

    const statuses = report.testResults[0]?.assertionResults.map((a) => [
      a.meta.requirementId,
      a.status,
      a.failureMessages,
    ]);
    expect(statuses).toEqual([
      ["CI_001", "passed", []],
      ["CI_088", "failed", ["suite setup failed: PAR refused (400)"]],
      ["CI_003", "pending", []],
      ["CI_137", "pending", []],
      ["CI_035", "pending", []],
    ]);
    expect(report.numFailedTests).toBe(1);
    expect(report.numPendingTests).toBe(3);
    expect(report.success).toBe(false);
  });
});
