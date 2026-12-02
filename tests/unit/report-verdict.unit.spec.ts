import { describe, expect, it } from "vitest";

import type { ConformanceCheck } from "@/report/types";

import {
  assessedCount,
  blockingCount,
  countResults,
  failedCount,
  isCompleteRun,
  resolveSessionStatus,
} from "@/report/verdict";

type Result = ConformanceCheck["result"];

const counts = (...results: Result[]) => countResults(results);

describe("verdict model", () => {
  it("counts PASS, FAIL and ERROR as assessed, FAIL and ERROR as failed, NOT_REACHED and NOT_CONFIGURED as blocking", () => {
    const c = counts(
      "PASS",
      "FAIL",
      "ERROR",
      "NOT_REACHED",
      "NOT_CONFIGURED",
      "NOT_APPLICABLE",
    );

    expect(c).toEqual({
      error: 1,
      fail: 1,
      notApplicable: 1,
      notConfigured: 1,
      notReached: 1,
      pass: 1,
    });
    expect(assessedCount(c)).toBe(3);
    expect(failedCount(c)).toBe(2);
    expect(blockingCount(c)).toBe(2);
  });

  it.each<[string, Result[], boolean, string]>([
    ["only PASS", ["PASS"], true, "PASSED"],
    ["PASS with NOT_APPLICABLE", ["PASS", "NOT_APPLICABLE"], true, "PASSED"],
    ["a FAIL", ["PASS", "FAIL"], false, "FAILED"],
    ["an ERROR", ["PASS", "ERROR"], false, "FAILED"],
    ["a NOT_REACHED", ["PASS", "NOT_REACHED"], false, "INCOMPLETE"],
    ["a NOT_CONFIGURED", ["PASS", "NOT_CONFIGURED"], false, "INCOMPLETE"],
    ["only NOT_APPLICABLE", ["NOT_APPLICABLE"], false, "INCOMPLETE"],
    ["no check at all", [], false, "INCOMPLETE"],
  ])("with %s: complete %s, session %s", (_, results, complete, status) => {
    expect(isCompleteRun(counts(...results), false, "V1_4")).toBe(complete);
    expect(resolveSessionStatus(counts(...results), false, "V1_4")).toBe(
      status,
    );
  });

  it("calls only a V1_4 run complete, not one that recorded no version", () => {
    expect(resolveSessionStatus(counts("PASS"), false, "V1_4")).toBe("PASSED");
    for (const version of ["V1_0", "V1_3", undefined]) {
      expect(isCompleteRun(counts("PASS"), false, version)).toBe(false);
      expect(resolveSessionStatus(counts("PASS"), false, version)).toBe(
        "INCOMPLETE",
      );
    }
  });

  it("never calls a partial selection of tests complete, and still fails it on a FAIL", () => {
    expect(isCompleteRun(counts("PASS"), true, "V1_4")).toBe(false);
    expect(resolveSessionStatus(counts("PASS"), true, "V1_4")).toBe(
      "INCOMPLETE",
    );
    expect(resolveSessionStatus(counts("PASS", "FAIL"), true, "V1_4")).toBe(
      "FAILED",
    );
  });
});
