import type { ConformanceCheck, ConformanceSession } from "@/report/types";

/**
 * How many checks of a run ended in each state:
 * - PASS / FAIL: the check ran.
 * - ERROR: its suite setup failed on the target's answer; counts as failed.
 * - NOT_REACHED: not run, and not the target's fault (a runtime
 *   precondition, a ToolError, the run's configuration); blocks a complete
 *   verdict.
 * - NOT_CONFIGURED: required, but disabled by the run's configuration;
 *   blocks a complete verdict.
 * - NOT_APPLICABLE: the target does not use the OPTIONAL feature the check
 *   needs; does not block.
 *
 * README "Reports" says which check gets which state.
 */
export interface ResultCounts {
  error: number;
  fail: number;
  notApplicable: number;
  notConfigured: number;
  notReached: number;
  pass: number;
}

type CheckResult = ConformanceCheck["result"];

/** Checks the rate is computed on: PASS, and FAIL and ERROR as failed. */
export function assessedCount(counts: ResultCounts): number {
  return counts.pass + failedCount(counts);
}

/** Checks that did not run and block a complete verdict. */
export function blockingCount(counts: ResultCounts): number {
  return counts.notReached + counts.notConfigured;
}

export function countResults(results: readonly CheckResult[]): ResultCounts {
  const count = (result: CheckResult) =>
    results.filter((r) => r === result).length;
  return {
    error: count("ERROR"),
    fail: count("FAIL"),
    notApplicable: count("NOT_APPLICABLE"),
    notConfigured: count("NOT_CONFIGURED"),
    notReached: count("NOT_REACHED"),
    pass: count("PASS"),
  };
}

/** Checks the target failed: FAIL, and ERROR (its answer broke a setup). */
export function failedCount(counts: ResultCounts): number {
  return counts.fail + counts.error;
}

/**
 * A run is complete when it ran every test (no partial selection), at least
 * one check passed, nothing failed or errored, no check was left
 * NOT_REACHED or NOT_CONFIGURED, and it tested the IT-Wallet version of the
 * test plan. Only NOT_APPLICABLE checks may stay out.
 */
export function isCompleteRun(
  counts: ResultCounts,
  partialSelection = false,
  walletVersion?: string,
): boolean {
  return (
    !partialSelection &&
    isTestPlanVersion(walletVersion) &&
    counts.pass > 0 &&
    failedCount(counts) === 0 &&
    blockingCount(counts) === 0
  );
}

/**
 * The tool maps its checks to the IT-Wallet 1.4.7 test plan only
 * (src/report/test-plan-ids.ts). A V1_0 or V1_3 run runs that version's
 * checks, but no coverage of its own test plan is known, so it cannot read
 * "Conformità Completa"; nor can a run that recorded no version.
 */
export function isTestPlanVersion(walletVersion: string | undefined): boolean {
  return walletVersion === "V1_4";
}

export function resolveSessionStatus(
  counts: ResultCounts,
  partialSelection = false,
  walletVersion?: string,
): Exclude<ConformanceSession["status"], "OPEN"> {
  if (failedCount(counts) > 0) {
    return "FAILED";
  }

  return isCompleteRun(counts, partialSelection, walletVersion)
    ? "PASSED"
    : "INCOMPLETE";
}
