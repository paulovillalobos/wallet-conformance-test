import type { ConformanceCheck, ConformanceSession } from "@/report/types";

/**
 * How many checks of a run ended in each state.
 *
 * "Conformità Completa" means that every check this tool implements for
 * IT-Wallet 1.4.7 ran and passed; the tool does not implement the whole
 * test plan. A check may stay out of it only when the target legitimately
 * does not use an OPTIONAL feature (NOT_APPLICABLE); every other check that
 * did not run blocks it, whatever the reason.
 *
 * - PASS / FAIL: the check ran.
 * - ERROR: the check could not run because its suite setup (beforeAll)
 *   failed on the target's answer, e.g. the Issuer refused the PAR. It is a
 *   failure of the target: it counts as failed in the rate and fails the run.
 * - NOT_REACHED: the check did not run for a reason that is not the
 *   target's fault: a precondition could not be established at runtime, or a
 *   limitation of the tool or of the run's configuration (a ToolError, a
 *   missing backup file, no Trust Anchor configured). Outside the rate;
 *   blocks a complete verdict.
 * - NOT_CONFIGURED: a check the target must pass that this run's
 *   configuration disabled (trust_anchor.verify = false, a CI-only skip, the
 *   presentation flow not selected, an optional suite the target does use but
 *   the run did not configure). Outside the rate; blocks a complete verdict.
 * - NOT_APPLICABLE: the target legitimately does not use an OPTIONAL feature
 *   the check needs (no refresh token issued, another credential format, a
 *   requirement of another IT-Wallet version). Outside the rate; does not
 *   block.
 *
 * A partial run (ConformanceSession.selection) and a run still OPEN are
 * never complete, whatever their checks say.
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
 * one check passed, nothing failed or errored, and no check was left
 * NOT_REACHED or NOT_CONFIGURED. Only NOT_APPLICABLE checks may stay out.
 */
export function isCompleteRun(
  counts: ResultCounts,
  partialSelection = false,
): boolean {
  return (
    !partialSelection &&
    counts.pass > 0 &&
    failedCount(counts) === 0 &&
    blockingCount(counts) === 0
  );
}

export function resolveSessionStatus(
  counts: ResultCounts,
  partialSelection = false,
): Exclude<ConformanceSession["status"], "OPEN"> {
  if (failedCount(counts) > 0) {
    return "FAILED";
  }

  return isCompleteRun(counts, partialSelection) ? "PASSED" : "INCOMPLETE";
}
