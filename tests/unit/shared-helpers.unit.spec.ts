import { shiftClock } from "#/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

const TEN_MINUTES = 10 * 60 * 1000;

describe("shiftClock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves Date.now() by the given offset", () => {
    const before = Date.now();

    shiftClock(TEN_MINUTES);
    expect(Date.now() - before).toBeGreaterThanOrEqual(TEN_MINUTES);

    shiftClock(-2 * TEN_MINUTES);
    expect(before - Date.now()).toBeGreaterThanOrEqual(TEN_MINUTES - 1000);
  });

  it("leaves timers real, so HTTP timeouts and waits still fire", async () => {
    shiftClock(TEN_MINUTES);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const signal = AbortSignal.timeout(5);
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );

    expect(signal.aborted).toBe(true);
  }, 2000);
});
