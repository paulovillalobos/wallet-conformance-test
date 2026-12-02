import { beforeEach } from "vitest";

import { setSkippedTestDetector } from "@/logic/logs";

let runningTestSkipped = false;

/**
 * True when the running test called `skip()`. The test's `finally` block,
 * which calls `log.testCompleted`, runs after `skip()` threw and asks this.
 */
export function isRunningTestSkipped(): boolean {
  return runningTestSkipped;
}

/**
 * Starts a test: wraps the `skip` of its test context so that the wrapper
 * records the skip before Vitest's own `skip()` throws. It uses only the test
 * context Vitest documents (beforeEach and the test receive the same context
 * object, which a beforeEach hook may extend), not Vitest's internal task
 * result fields.
 *
 * @param context The test context passed to beforeEach
 */
export function trackSkip(context: {
  skip: (...args: never[]) => unknown;
}): void {
  runningTestSkipped = false;
  const skip = context.skip;
  context.skip = ((...args: never[]) => {
    runningTestSkipped = true;
    return skip(...args);
  }) as typeof context.skip;
}

// Must run as a setupFile so every conformance suite logs its skipped tests as
// skipped rather than failed.
beforeEach((context) => {
  trackSkip(context as unknown as Parameters<typeof trackSkip>[0]);
});
setSkippedTestDetector(isRunningTestSkipped);
