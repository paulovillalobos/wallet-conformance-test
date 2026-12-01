/**
 * Unit tests for the credential proof built by CredentialRequestDefaultStep
 * when a conformance test overrides createCredentialRequest options.
 *
 * The negative credential tests change one proof claim through
 * `withCredentialRequestOverrides`; these tests check that only that claim
 * changes and that the proof is still signed by the credential key named in
 * its `jwk` header, so the issuer can only reject it for the claim under test.
 */

import {
  withCredentialRequestOverrides,
  withProofMissingNonce,
} from "#/helpers/credential-validation-helpers";
import { CredentialRequest } from "@pagopa/io-wallet-oid4vci";
import { ItWalletSpecsVersion } from "@pagopa/io-wallet-utils";
import { decodeProtectedHeader, EmbeddedJWK, jwtVerify } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Config } from "@/types";

import { createKeys } from "@/logic";
import { createQuietLogger } from "@/logic/logs";
import {
  CredentialRequestDefaultStep,
  CredentialRequestStepOptions,
} from "@/step/issuance/credential-request-step";

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

const sdkMocks = vi.hoisted(() => ({
  fetchCredentialResponse: vi.fn(),
}));

vi.mock("@pagopa/io-wallet-oid4vci", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@pagopa/io-wallet-oid4vci")>();
  return {
    ...actual,
    fetchCredentialResponse: sdkMocks.fetchCredentialResponse,
  };
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CREDENTIAL_ISSUER = "https://issuer.example.com";
const CREDENTIAL_ENDPOINT = "https://issuer.example.com/credential";
const C_NONCE = "c-nonce-from-nonce-endpoint";

const makeConfig = (walletVersion: ItWalletSpecsVersion): Config =>
  ({
    issuance: { save_credential: false },
    logging: {
      log_file: "",
      log_file_format: "json",
      log_format: "pretty",
      log_level: "silent",
    },
    network: { max_retries: 1, timeout: 10, user_agent: "test" },
    wallet: {
      backup_storage_path: "./backup",
      credentials_storage_path: "./credentials",
      wallet_version: walletVersion,
    },
  }) as unknown as Config;

/** Skips the Wallet Provider certificate lookup needed only for v1.3+. */
class StubKeyAttestationStep extends CredentialRequestDefaultStep {
  async createKeyAttestation(): Promise<string> {
    return "stub-key-attestation";
  }
}

async function runAndCaptureProof(
  StepClass: typeof CredentialRequestDefaultStep,
  walletVersion: ItWalletSpecsVersion,
): Promise<string> {
  const request = (await runAndCaptureRequest(StepClass, walletVersion)) as {
    proof?: { jwt: string };
    proofs?: { jwt: string[] };
  };
  const proof = request.proof?.jwt ?? request.proofs?.jwt[0];
  if (!proof) throw new Error("no proof JWT was sent");
  return proof;
}

async function runAndCaptureRequest(
  StepClass: typeof CredentialRequestDefaultStep,
  walletVersion: ItWalletSpecsVersion,
  extraOptions: Partial<CredentialRequestStepOptions> = {},
): Promise<CredentialRequest> {
  const walletUnitKey = await createKeys();
  const options: CredentialRequestStepOptions = {
    accessToken: "access-token",
    clientId: walletUnitKey.publicKey.kid,
    credentialIdentifier: "dc_sd_jwt_PersonIdentificationData",
    credentialIssuer: CREDENTIAL_ISSUER,
    credentialRequestEndpoint: CREDENTIAL_ENDPOINT,
    dPoPKey: await createKeys(),
    dPoPOverride: "dpop-jwt",
    nonce: C_NONCE,
    walletAttestation: {
      attestation: "wallet-attestation",
      providerKey: await createKeys(),
      unitKey: walletUnitKey,
    },
    ...extraOptions,
  };

  const step = new StepClass(makeConfig(walletVersion), createQuietLogger());
  const result = await step.run(options);
  expect(result.error).toBeUndefined();

  const call = sdkMocks.fetchCredentialResponse.mock.calls[0]?.[0] as
    | undefined
    | { credentialRequest: CredentialRequest };
  if (!call) throw new Error("no credential request was sent");
  return call.credentialRequest;
}

/** Verifies the proof against the key in its own `jwk` header. */
async function verifyWithHeaderKey(proof: string) {
  const header = decodeProtectedHeader(proof);
  expect(header.typ).toBe("openid4vci-proof+jwt");
  const { payload } = await jwtVerify(proof, EmbeddedJWK);
  return payload;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.each([
  ItWalletSpecsVersion.V1_0,
  ItWalletSpecsVersion.V1_3,
  ItWalletSpecsVersion.V1_4,
])("CredentialRequestDefaultStep proof overrides (%s)", (walletVersion) => {
  beforeEach(() => {
    sdkMocks.fetchCredentialResponse.mockReset();
    sdkMocks.fetchCredentialResponse.mockResolvedValue({
      credentials: [{ credential: "issued-credential" }],
    });
  });

  it("sets aud to the Credential Issuer identifier by default", async () => {
    const proof = await runAndCaptureProof(
      StubKeyAttestationStep,
      walletVersion,
    );

    const payload = await verifyWithHeaderKey(proof);
    expect(payload.aud).toBe(CREDENTIAL_ISSUER);
    expect(payload.nonce).toBe(C_NONCE);
  });

  it("changes only aud when issuerIdentifier is overridden (CI_083a, CI_083b)", async () => {
    const proof = await runAndCaptureProof(
      withCredentialRequestOverrides(StubKeyAttestationStep, {
        issuerIdentifier: CREDENTIAL_ENDPOINT,
      }),
      walletVersion,
    );

    const payload = await verifyWithHeaderKey(proof);
    expect(payload.aud).toBe(CREDENTIAL_ENDPOINT);
    expect(payload.nonce).toBe(C_NONCE);
  });

  it("withProofMissingNonce drops only nonce, still signed by the key in the proof's jwk header (CI_071)", async () => {
    const proof = await runAndCaptureProof(
      withProofMissingNonce(StubKeyAttestationStep),
      walletVersion,
    );

    const payload = await verifyWithHeaderKey(proof);
    expect(payload).not.toHaveProperty("nonce");
    expect(payload.aud).toBe(CREDENTIAL_ISSUER);
    expect(payload.iat).toBeTypeOf("number");
  });

  it("sends credential_identifier when the Token Response returned one", async () => {
    const request = await runAndCaptureRequest(
      StubKeyAttestationStep,
      walletVersion,
    );

    expect(request.credential_identifier).toBe(
      "dc_sd_jwt_PersonIdentificationData",
    );
    expect(request).not.toHaveProperty("credential_configuration_id");
  });

  it("sends credential_configuration_id, not credential_identifier, when the Token Response returned no credential_identifiers", async () => {
    const request = await runAndCaptureRequest(
      StubKeyAttestationStep,
      walletVersion,
      { useCredentialConfigurationId: true },
    );

    expect(request.credential_configuration_id).toBe(
      "dc_sd_jwt_PersonIdentificationData",
    );
    expect(request).not.toHaveProperty("credential_identifier");
  });
});
