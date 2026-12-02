import { isRunningTestSkipped, trackSkip } from "#/setup-logging";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger, setSkippedTestDetector } from "@/logic/logs";

function captureInfo() {
  const log = createLogger();
  const info = vi.spyOn(log, "info").mockImplementation(() => undefined);
  return { info, log };
}

describe("testCompleted", () => {
  afterEach(() => {
    setSkippedTestDetector(() => false);
  });

  it("logs a test that called skip() as skipped, not failed", () => {
    setSkippedTestDetector(() => true);
    const { info, log } = captureInfo();

    log.testCompleted("Relying Party checks wallet_nonce", false);

    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0]?.[0]).toContain("⏭️");
    expect(info.mock.calls[0]?.[0]).not.toContain("❌");
  });

  it("logs a failed test as failed", () => {
    setSkippedTestDetector(() => false);
    const { info, log } = captureInfo();

    log.testCompleted("Relying Party checks wallet_nonce", false);

    expect(info.mock.calls[0]?.[0]).toContain("❌");
  });

  it("logs a passed test as passed", () => {
    setSkippedTestDetector(() => true);
    const { info, log } = captureInfo();

    log.testCompleted("Relying Party checks wallet_nonce", true);

    expect(info.mock.calls[0]?.[0]).toContain("✅");
  });
});

describe("skip tracking of the logging setup file", () => {
  it("records a skip() of the running test, before Vitest's skip throws", () => {
    const context = {
      skip: vi.fn((): never => {
        throw new Error("test is skipped; abort execution");
      }),
    };
    trackSkip(context);

    expect(isRunningTestSkipped()).toBe(false);
    expect(() => context.skip()).toThrow("test is skipped");
    expect(isRunningTestSkipped()).toBe(true);
  });

  it("starts every test as not skipped", () => {
    const context = { skip: vi.fn() };
    trackSkip(context);
    context.skip();
    trackSkip({ skip: vi.fn() });

    expect(isRunningTestSkipped()).toBe(false);
  });
});
