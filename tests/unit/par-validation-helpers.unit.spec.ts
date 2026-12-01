import { requestUriLifetimeMs } from "#/helpers/par-validation-helpers";
import { describe, expect, it } from "vitest";

describe("requestUriLifetimeMs", () => {
  it("converts the PAR expires_in from seconds to milliseconds", () => {
    expect(requestUriLifetimeMs(60)).toBe(60_000);
    expect(requestUriLifetimeMs(90)).toBe(90_000);
  });

  it("assumes 60 seconds when the PAR response has no expires_in", () => {
    expect(requestUriLifetimeMs(undefined)).toBe(60_000);
  });
});
