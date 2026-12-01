import {
  assertCredentialErrorResponse,
  DPOP_PROOF_REJECTED,
} from "#/helpers/credential-validation-helpers";
import { UnexpectedStatusCodeError } from "@pagopa/io-wallet-utils";
import { describe, expect, it } from "vitest";

const rejected = (
  statusCode: number,
  reason: Record<string, unknown> | string,
) => ({
  error: new UnexpectedStatusCodeError({
    message: "Http request failed",
    reason,
    statusCode,
  }),
  success: false,
});

const INVALID_PROOF = { error: "invalid_proof", status: 400 };

describe("assertCredentialErrorResponse", () => {
  it("passes on HTTP 400 invalid_proof", () => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(400, { error: "invalid_proof", error_description: "aud" }),
        INVALID_PROOF,
      ),
    ).not.toThrow();
  });

  it("reads the error code from a JSON body served as text", () => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(400, '{"error":"invalid_proof"}'),
        INVALID_PROOF,
      ),
    ).not.toThrow();
  });

  it("fails when the issuer refuses with another status", () => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(401, { error: "invalid_proof" }),
        INVALID_PROOF,
      ),
    ).toThrow("HTTP 401 invalid_proof; expected HTTP 400 invalid_proof");
  });

  it("fails when the issuer refuses for another reason", () => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(400, { error: "unknown_credential_identifier" }),
        INVALID_PROOF,
      ),
    ).toThrow("HTTP 400 unknown_credential_identifier");
  });

  it("checks the status alone when no error code is expected (CI_083)", () => {
    expect(() =>
      assertCredentialErrorResponse(rejected(401, ""), { status: 401 }),
    ).not.toThrow();
    expect(() =>
      assertCredentialErrorResponse(rejected(500, ""), { status: 401 }),
    ).toThrow("HTTP 500 (no error code); expected HTTP 401");
    expect(() =>
      assertCredentialErrorResponse(
        { error: new Error("fetch failed"), success: false },
        { status: 401 },
      ),
    ).toThrow("without an HTTP error response");
  });

  it("fails when the request failed before any HTTP error response", () => {
    expect(() =>
      assertCredentialErrorResponse(
        { error: new Error("fetch failed"), success: false },
        INVALID_PROOF,
      ),
    ).toThrow("without an HTTP error response");
  });

  it("fails when the issuer accepted the request", () => {
    expect(() =>
      assertCredentialErrorResponse({ success: true }, INVALID_PROOF),
    ).toThrow("accepted the request");
  });
});

describe("DPOP_PROOF_REJECTED (CI_083, CI_085)", () => {
  it.each([
    [400, { error: "invalid_dpop_proof" }],
    [401, ""],
    [401, { error: "invalid_dpop_proof" }],
    [401, { error: "invalid_token" }],
  ] as const)("accepts HTTP %i %j", (status, body) => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(status, body),
        DPOP_PROOF_REJECTED,
      ),
    ).not.toThrow();
  });

  it.each([
    [400, { error: "invalid_request" }],
    [400, ""],
    [401, { error: "invalid_client" }],
    [403, ""],
  ] as const)("refuses HTTP %i %j", (status, body) => {
    expect(() =>
      assertCredentialErrorResponse(
        rejected(status, body),
        DPOP_PROOF_REJECTED,
      ),
    ).toThrow(
      "expected HTTP 400 invalid_dpop_proof or HTTP 401 invalid_dpop_proof|invalid_token",
    );
  });
});
