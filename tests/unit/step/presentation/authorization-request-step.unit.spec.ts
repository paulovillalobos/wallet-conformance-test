/* eslint-disable max-lines-per-function */
/**
 * Unit tests for AuthorizationRequestDefaultStep.
 *
 * Focuses on:
 *  1. enc algorithm selection — the step must forward the correct enc value
 *     to createAuthorizationResponse via rpJwks / authorization_encrypted_response_enc
 *  2. Guard clauses — missing enc key, missing response_uri, missing dcql_query
 *  3. Step contract — failures are always returned as { success: false }, never thrown
 *
 */

import type { ItWalletCredentialVerifierMetadata } from "@pagopa/io-wallet-oid-federation";

import {
  createAuthorizationResponse,
  fetchAuthorizationRequest,
  parseAuthorizeRequest,
} from "@pagopa/io-wallet-oid4vp";
import { ItWalletSpecsVersion } from "@pagopa/io-wallet-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Config } from "@/types";

import { createQuietLogger } from "@/logic/logs";
import { buildVpToken } from "@/logic/vpToken";
import { AuthorizationRequestDefaultStep } from "@/step/presentation/authorization-request-step";

// ---------------------------------------------------------------------------
// Module-level mocks — hoisted before imports by Vitest
// ---------------------------------------------------------------------------

vi.mock("@pagopa/io-wallet-oid4vp", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@pagopa/io-wallet-oid4vp")>();
  return {
    ...actual,
    createAuthorizationResponse: vi.fn(),
    fetchAuthorizationRequest: vi.fn(),
    parseAuthorizeRequest: vi.fn(),
  };
});

vi.mock("@/logic/vpToken", () => ({
  buildVpToken: vi.fn(),
}));

vi.mock("@/logic/jwt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/logic/jwt")>();
  return {
    ...actual,
    getEncryptJweCallback: vi.fn().mockReturnValue(vi.fn()),
  };
});

function getCreateAuthorizationResponseOptions() {
  const [firstCall] = vi.mocked(createAuthorizationResponse).mock.calls;
  if (!firstCall) {
    throw new Error("createAuthorizationResponse was not called");
  }
  return firstCall[0];
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const stubAuthorizeRequestUrl =
  "https://verifier.example.com/authorize?client_id=https://verifier.example.com";

/** Minimal Config that satisfies StepFlow constructor requirements. */
const makeConfig = (
  walletProviderBaseUrl?: string,
  walletVersion = "1.0",
): Config =>
  ({
    logging: {
      log_file: "",
      log_file_format: "json",
      log_format: "pretty",
      log_level: "silent",
    },
    network: { max_retries: 1, timeout: 10, user_agent: "test" },
    presentation: {
      authorize_request_url: stubAuthorizeRequestUrl,
      verifier: "https://verifier.example.com",
    },
    steps_mapping: { mapping: {} },
    trust: { trust_anchor_entity_configuration_url: "" },
    trust_anchor: { port: 3000, ta_url: "http://localhost:3000" },
    wallet: {
      backup_storage_path: "./backup",
      credentials_storage_path: "./credentials",
      port: 3002,
      wallet_provider_base_url: walletProviderBaseUrl,
      wallet_version: walletVersion,
    },
  }) as unknown as Config;

/** Encryption JWK stub used as the `enc` key inside verifier JWKS. */
const encKey = {
  crv: "P-256",
  kid: "enc-key-1",
  kty: "EC",
  use: "enc",
  x: "mock-x",
  y: "mock-y",
};

/** Signing JWK stub (use === "sig") that must NOT be selected as enc key. */
const sigKey = {
  crv: "P-256",
  kid: "sig-key-1",
  kty: "EC",
  use: "sig",
  x: "mock-sx",
  y: "mock-sy",
};

/**
 * Common fields for verifier metadata fixtures.
 *
 * Cast as unknown because the v1.0 type exported by the federation package
 * requires scalar enc/alg fields that are irrelevant to most test cases.
 * Individual test fixtures spread over this base and add only what they need.
 */
const baseVerifierMetadata = {
  application_type: "web" as const,
  client_id: "https://verifier.example.com",
  client_name: "Test Verifier",
  jwks: { keys: [sigKey, encKey] },
  logo_uri: "https://verifier.example.com/logo.png",
  request_uris: ["https://verifier.example.com/request"],
  response_uris: ["https://verifier.example.com/response"],
  vp_formats_supported: {},
} as unknown as ItWalletCredentialVerifierMetadata;

/** Stub request object returned by parseAuthorizeRequest. */
const stubRequestObject = {
  client_id: "https://verifier.example.com",
  dcql_query: { credentials: [] },
  nonce: "test-nonce",
  response_uri: "https://verifier.example.com/response",
  state: "test-state",
};

/** Stub QR code returned by fetchAuthorizationRequest. */
const stubParsedQrCode = {
  clientId: "https://verifier.example.com",
  requestUri: "https://verifier.example.com/request",
};

/** Stub authorization response returned by createAuthorizationResponse. */
const stubAuthorizationResponse = {
  authorizationResponsePayload: {},
  jarm: { header: {}, payload: {} },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStep(walletProviderBaseUrl?: string, walletVersion?: string) {
  return new AuthorizationRequestDefaultStep(
    makeConfig(walletProviderBaseUrl, walletVersion),
    createQuietLogger(),
  );
}

function setupHappyPathMocks() {
  vi.mocked(fetchAuthorizationRequest).mockResolvedValue({
    parsedQrCode: stubParsedQrCode,
    requestObjectJwt: "header.payload.sig",
  } as never);

  vi.mocked(parseAuthorizeRequest).mockResolvedValue({
    header: { alg: "ES256", kid: "sig-key-1", typ: "JWT" },
    payload: stubRequestObject,
  } as never);

  vi.mocked(buildVpToken).mockResolvedValue({} as never);

  vi.mocked(createAuthorizationResponse).mockResolvedValue(
    stubAuthorizationResponse as never,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AuthorizationRequestDefaultStep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // enc selection — the main fix
  // -------------------------------------------------------------------------

  describe("enc algorithm selection", () => {
    it("forwards encrypted_response_enc_values_supported to rpJwks and selects its value as enc when only the array is present", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(createAuthorizationResponse).toHaveBeenCalledOnce();
      const callArgs = getCreateAuthorizationResponseOptions();

      // The array must be forwarded to rpJwks so the SDK can pick the first value
      expect(callArgs.rpJwks.encrypted_response_enc_values_supported).toEqual([
        "A256GCM",
      ]);
      // OpenID4VP 1.0 §8.3: enc is obtained from encrypted_response_enc_values_supported
      expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
    });

    it("passes authorization_encrypted_response_enc scalar directly when present in V1_0 verifier metadata", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        // old schema — scalar field
        authorization_encrypted_response_enc: "A128CBC-HS256",
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      // authorization_encrypted_response_enc is the IT-Wallet 1.0 parameter
      const step = makeStep(undefined, ItWalletSpecsVersion.V1_0);
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      expect(callArgs.authorization_encrypted_response_enc).toBe(
        "A128CBC-HS256",
      );
    });

    it("prefers A256GCM when authorization_encrypted_response_enc lists both A128GCM and A256GCM", async () => {
      setupHappyPathMocks();

      // iam-proxy-italia publishes the supported values as an array
      const verifierMetadata = {
        ...baseVerifierMetadata,
        authorization_encrypted_response_enc: ["A128GCM", "A256GCM"],
        encrypted_response_enc_values_supported: ["A128GCM", "A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
    });

    it.each([ItWalletSpecsVersion.V1_3, ItWalletSpecsVersion.V1_4])(
      "takes enc from encrypted_response_enc_values_supported before the 1.0-only authorization_encrypted_response_enc on %s",
      async (walletVersion) => {
        setupHappyPathMocks();

        const verifierMetadata = {
          ...baseVerifierMetadata,
          authorization_encrypted_response_enc: "A128CBC-HS256",
          encrypted_response_enc_values_supported: ["A128GCM", "A256GCM"],
        } as unknown as ItWalletCredentialVerifierMetadata;

        await makeStep(undefined, walletVersion).run({
          authorizeRequestUrl: stubAuthorizeRequestUrl,
          credentials: [],
          verifierMetadata,
          walletAttestation: {} as never,
        });

        const callArgs = getCreateAuthorizationResponseOptions();
        expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
      },
    );

    it("falls back to authorization_encrypted_response_enc on V1_4 when no standard enc list is published", async () => {
      setupHappyPathMocks();

      // iam-proxy-italia publishes only the 1.0 parameter, as an array
      const verifierMetadata = {
        ...baseVerifierMetadata,
        authorization_encrypted_response_enc: ["A128GCM", "A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      await makeStep(undefined, ItWalletSpecsVersion.V1_4).run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
    });

    it("defaults authorization_encrypted_response_enc to A128GCM when no enc fields are set", async () => {
      setupHappyPathMocks();

      // Neither scalar nor array present
      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: [],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      // OpenID4VP 1.0 §8.3: "allowing for the default value of A128GCM when not explicitly set"
      expect(callArgs.authorization_encrypted_response_enc).toBe("A128GCM");
    });

    it("treats a scalar id_token_encrypted_response_enc as a single enc value", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        id_token_encrypted_response_enc: "A256GCM",
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
      expect(callArgs.rpJwks.encrypted_response_enc_values_supported).toEqual([
        "A256GCM",
      ]);
    });

    it("prefers A256GCM when the verifier lists both A128GCM and A256GCM", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A128GCM", "A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
    });

    it("encrypts V1_4 responses only with A128GCM or A256GCM", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A128CBC-HS256", "A128GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      await makeStep(undefined, ItWalletSpecsVersion.V1_4).run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      expect(callArgs.authorization_encrypted_response_enc).toBe("A128GCM");
      expect(callArgs.rpJwks.encrypted_response_enc_values_supported).toEqual([
        "A128GCM",
      ]);
    });

    it("fails a V1_4 response when the Relying Party offers neither A128GCM nor A256GCM", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A128CBC-HS256"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const result = await makeStep(undefined, ItWalletSpecsVersion.V1_4).run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain("requires A128GCM or A256GCM");
      expect(createAuthorizationResponse).not.toHaveBeenCalled();
    });

    it("passes multiple enc values from the supported array to rpJwks intact", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM", "A128CBC-HS256"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();

      expect(callArgs.rpJwks.encrypted_response_enc_values_supported).toEqual([
        "A256GCM",
        "A128CBC-HS256",
      ]);
    });
  });

  describe("client_metadata of openid_federation clients", () => {
    /** Request-specific (ephemeral) key carried in client_metadata.jwks. */
    const requestKey = {
      crv: "P-256",
      kid: "request-enc-key",
      kty: "EC",
      use: "enc",
      x: "mock-rx",
      y: "mock-ry",
    };
    const federationRequestObject = {
      ...stubRequestObject,
      client_id: "openid_federation:https://verifier.example.com",
      client_metadata: {
        encrypted_response_enc_values_supported: ["A128GCM"],
        jwks: { keys: [requestKey] },
      },
    };
    const trustChainMetadata = {
      ...baseVerifierMetadata,
      encrypted_response_enc_values_supported: ["A256GCM"],
    } as unknown as ItWalletCredentialVerifierMetadata;

    async function runWithVersion(walletVersion: ItWalletSpecsVersion) {
      setupHappyPathMocks();
      vi.mocked(parseAuthorizeRequest).mockResolvedValue({
        header: { alg: "ES256", kid: "sig-key-1", typ: "JWT" },
        payload: federationRequestObject,
      } as never);

      await makeStep(undefined, walletVersion).run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata: trustChainMetadata,
        walletAttestation: {} as never,
      });

      const [vpTokenCall] = vi.mocked(buildVpToken).mock.calls;
      return {
        callArgs: getCreateAuthorizationResponseOptions(),
        vpTokenEncryptionJwk: vpTokenCall?.[2].verifierEncryptionPublicJwk,
      };
    }

    it.each([ItWalletSpecsVersion.V1_0, ItWalletSpecsVersion.V1_3])(
      "ignores client_metadata for %s and uses Trust Chain metadata",
      async (walletVersion) => {
        const { callArgs, vpTokenEncryptionJwk } =
          await runWithVersion(walletVersion);

        expect(callArgs.rpJwks.jwks).toEqual(
          (baseVerifierMetadata as unknown as { jwks: unknown }).jwks,
        );
        expect(callArgs.rpJwks.encrypted_response_enc_values_supported).toEqual(
          ["A256GCM"],
        );
        expect(callArgs.authorization_encrypted_response_enc).toBe("A256GCM");
        expect(vpTokenEncryptionJwk).toEqual(encKey);
      },
    );

    it("uses the request-specific client_metadata keys for V1_4", async () => {
      const { callArgs, vpTokenEncryptionJwk } = await runWithVersion(
        ItWalletSpecsVersion.V1_4,
      );

      // Trust Chain keys stay in rpJwks; the V1_4 SDK prefers client_metadata.jwks.
      expect(callArgs.rpJwks.jwks).toEqual(
        (baseVerifierMetadata as unknown as { jwks: unknown }).jwks,
      );
      expect(callArgs.authorization_encrypted_response_enc).toBe("A128GCM");
      expect(vpTokenEncryptionJwk).toEqual(requestKey);
    });
  });

  describe("wallet metadata", () => {
    it("includes the wallet authorization endpoint for request_uri POST", async () => {
      setupHappyPathMocks();
      vi.mocked(fetchAuthorizationRequest).mockResolvedValue({
        parsedQrCode: {
          ...stubParsedQrCode,
          requestUriMethod: "post",
        },
        requestObjectJwt: "header.payload.sig",
      } as never);

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata: baseVerifierMetadata,
        walletAttestation: {} as never,
      });

      const [fetchCall] = vi.mocked(fetchAuthorizationRequest).mock.calls;
      expect(fetchCall?.[0].walletMetadata?.authorization_endpoint).toBe(
        "https://wallet-provider.wct.example.org:3002/authorize",
      );
    });

    it("preserves the configured Wallet Provider path in the authorization endpoint", async () => {
      setupHappyPathMocks();
      vi.mocked(fetchAuthorizationRequest).mockResolvedValue({
        parsedQrCode: {
          ...stubParsedQrCode,
          requestUriMethod: "post",
        },
        requestObjectJwt: "header.payload.sig",
      } as never);

      const step = makeStep(
        "https://dev.eid.wallet.it/1-3/test-wallet-provider/",
      );
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata: baseVerifierMetadata,
        walletAttestation: {} as never,
      });

      const [fetchCall] = vi.mocked(fetchAuthorizationRequest).mock.calls;
      expect(fetchCall?.[0].walletMetadata?.authorization_endpoint).toBe(
        "https://dev.eid.wallet.it/1-3/test-wallet-provider/authorize",
      );
    });
  });

  // -------------------------------------------------------------------------
  // alg selection
  // -------------------------------------------------------------------------

  describe("alg algorithm selection", () => {
    it("passes authorization_encrypted_response_alg scalar when present in verifier metadata before V1_4", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        authorization_encrypted_response_alg: "ECDH-ES+A256KW",
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep(undefined, ItWalletSpecsVersion.V1_3);
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      expect(callArgs.authorization_encrypted_response_alg).toBe(
        "ECDH-ES+A256KW",
      );
    });

    it("uses ECDH-ES on V1_4 whatever alg the verifier metadata or key names", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        authorization_encrypted_response_alg: "ECDH-ES+A256KW",
        encrypted_response_enc_values_supported: ["A256GCM"],
        jwks: { keys: [{ ...encKey, alg: "ECDH-ES+A128KW" }] },
      } as unknown as ItWalletCredentialVerifierMetadata;

      await makeStep(undefined, ItWalletSpecsVersion.V1_4).run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      // IT-Wallet 1.4.7 remote-flow.rst: "requires the use of ECDH-ES key agreement on P-256 curve"
      expect(callArgs.authorization_encrypted_response_alg).toBe("ECDH-ES");
    });

    it("defaults authorization_encrypted_response_alg to ECDH-ES when neither metadata nor the encryption key sets it", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      // HAIP 1.0 / IT-Wallet 1.4.7 remote flow: ECDH-ES key agreement on P-256
      expect(callArgs.authorization_encrypted_response_alg).toBe("ECDH-ES");
    });
  });

  // -------------------------------------------------------------------------
  // Guard clauses
  // -------------------------------------------------------------------------

  describe("guard clauses", () => {
    it("proceeds and calls createAuthorizationResponse even when no enc key is found in verifier jwks", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        // Only a signing key — no enc key
        encrypted_response_enc_values_supported: ["A256GCM"],
        jwks: { keys: [sigKey] },
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      const result = await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(result.success).toBe(true);
      expect(createAuthorizationResponse).toHaveBeenCalledOnce();
    });

    it("returns success: false when response_uri is missing from the request object", async () => {
      setupHappyPathMocks();

      vi.mocked(parseAuthorizeRequest).mockResolvedValue({
        header: {},
        payload: { ...stubRequestObject, response_uri: undefined },
      } as never);

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      const result = await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain("response_uri is missing");
    });

    it("returns success: false when dcql_query is missing from the request object", async () => {
      setupHappyPathMocks();

      vi.mocked(parseAuthorizeRequest).mockResolvedValue({
        header: {},
        payload: { ...stubRequestObject, dcql_query: undefined },
      } as never);

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      const result = await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain("dcql_query is missing");
    });
  });

  // -------------------------------------------------------------------------
  // Step contract
  // -------------------------------------------------------------------------

  describe("step contract", () => {
    it("never throws — fetchAuthorizationRequest failure is captured in result.error", async () => {
      vi.mocked(fetchAuthorizationRequest).mockRejectedValue(
        new Error("network error"),
      );

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();

      await expect(
        step.run({
          authorizeRequestUrl: stubAuthorizeRequestUrl,
          credentials: [],
          verifierMetadata,
          walletAttestation: {} as never,
        }),
      ).resolves.toMatchObject({
        error: expect.objectContaining({ message: "network error" }),
        success: false,
      });
    });

    it("returns success: true and the full response on the happy path", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      const result = await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      expect(result.success).toBe(true);
      expect(result.response).toMatchObject({
        authorizationResponse: stubAuthorizationResponse,
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        parsedQrCode: stubParsedQrCode,
        requestObject: stubRequestObject,
        responseUri: stubRequestObject.response_uri,
      });
    });

    it("forwards the correct jwks from verifier metadata to rpJwks", async () => {
      setupHappyPathMocks();

      const verifierMetadata = {
        ...baseVerifierMetadata,
        encrypted_response_enc_values_supported: ["A256GCM"],
      } as unknown as ItWalletCredentialVerifierMetadata;

      const step = makeStep();
      await step.run({
        authorizeRequestUrl: stubAuthorizeRequestUrl,
        credentials: [],
        verifierMetadata,
        walletAttestation: {} as never,
      });

      const callArgs = getCreateAuthorizationResponseOptions();
      expect(callArgs.rpJwks.jwks).toEqual(
        (baseVerifierMetadata as unknown as { jwks: unknown }).jwks,
      );
    });
  });
});
