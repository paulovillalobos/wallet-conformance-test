import type { Jwk } from "@pagopa/io-wallet-oauth2";
import type { ItWalletCredentialVerifierMetadata } from "@pagopa/io-wallet-oid-federation";

import {
  ClientIdPrefix,
  createAuthorizationResponse,
  type CreateAuthorizationResponseResult,
  type CreateAuthorizationResponseVersionedOptions,
  fetchAuthorizationRequest,
  type FetchAuthorizationRequestOptions,
  type Openid4vpAuthorizationRequestHeader,
  parseAuthorizeRequest,
  ParsedAuthorizeRequestResult,
  type ParsedQrCode,
} from "@pagopa/io-wallet-oid4vp";
import { ItWalletSpecsVersion } from "@pagopa/io-wallet-utils";
import { DcqlQuery } from "dcql";

import type { AttestationResponse, CredentialWithKey } from "@/types";

import { createVerifyJwtCallback, getEncryptJweCallback } from "@/logic/jwt";
import {
  fetchWithConfig,
  partialCallbacksWithTrustAnchorUrls,
} from "@/logic/utils";
import { buildVpToken } from "@/logic/vpToken";
import {
  appendWalletProviderPath,
  resolveNormalizedWalletProviderBaseUrl,
} from "@/logic/wallet-provider-url";
import { StepFlow, type StepResponse } from "@/step/step-flow";

const selectEncryptionJwk = (keys: Jwk[]): Jwk | undefined =>
  keys.find((key) => key.use === "enc") ??
  keys.find((key) => key.use !== "sig");

export interface AuthorizationRequestExecuteStepResponse {
  authorizationRequestHeader: Openid4vpAuthorizationRequestHeader;
  authorizationResponse: CreateAuthorizationResponseResult;
  authorizeRequestUrl: string;
  parsedQrCode: ParsedQrCode;
  requestObject: ParsedAuthorizeRequestResult["payload"];
  requestObjectFetch?: RequestObjectFetchDetails;
  responseUri: string;
  walletMetadata: WalletMetadata;
  walletNonce: string;
}

export interface AuthorizationRequestOptions {
  /**
   * Authorization request URL for this execution.
   */
  authorizeRequestUrl: string;

  /**
   * Credentials along with their associated DPoP keys.
   */
  credentials: CredentialWithKey[];

  /**
   * Metadata about the verifier from the wallet's perspective.
   */
  verifierMetadata?: ItWalletCredentialVerifierMetadata;

  /**
   * Attestation response from the wallet.
   */
  walletAttestation: AttestationResponse;
}

export type AuthorizationRequestStepResponse = StepResponse & {
  response?: AuthorizationRequestExecuteStepResponse;
};

type RequestObjectClientMetadata =
  ParsedAuthorizeRequestResult["payload"]["client_metadata"];

interface RequestObjectFetchDetails {
  body?: string;
  contentType?: string;
  method: string;
  url: string;
}

// IT-Wallet 1.4 remote-flow.rst: "AES-GCM content encryption (A128GCM or A256GCM ...)".
const v14ResponseEncValues = ["A128GCM", "A256GCM"];

interface ResponseEncryptionParameters {
  alg: string;
  enc: string;
  encValuesSupported?: string[];
}

type WalletMetadata = NonNullable<
  FetchAuthorizationRequestOptions["walletMetadata"]
>;

/**
 * Implementation of the Authorization Request Step for OpenID4VP flow.
 * This step handles fetching the authorization request, building the VP token,
 * and creating the authorization response to be sent back to the verifier.
 */
export class AuthorizationRequestDefaultStep extends StepFlow {
  static readonly tag = "AUTHORIZATION_REQUEST";

  async run(
    options: AuthorizationRequestOptions,
  ): Promise<AuthorizationRequestStepResponse> {
    const log = this.log;
    log.debug("Starting authorization request step...");

    return this.execute<AuthorizationRequestExecuteStepResponse>(async () => {
      const authorizeRequestUrl = options.authorizeRequestUrl;

      log.info(`Fetching authorization request from: ${authorizeRequestUrl}`);

      const walletNonce = crypto.randomUUID();
      const walletMetadata = buildWalletMetadata(
        resolveNormalizedWalletProviderBaseUrl(this.config.wallet),
      );
      let requestObjectFetch: RequestObjectFetchDetails | undefined;

      const fetchCallback = fetchWithConfig(this.config.network, {
        onRequest: ({ body, headers, method, url }) => {
          requestObjectFetch = {
            body: typeof body === "string" ? body : undefined,
            contentType: headers.get("content-type") ?? undefined,
            method,
            url,
          };
        },
      });

      const { parsedQrCode, requestObjectJwt } =
        await fetchAuthorizationRequest({
          authorizeRequestUrl,
          callbacks: { fetch: fetchCallback },
          walletMetadata,
          walletNonce,
        });

      log.debug("Parsed QR Code:", JSON.stringify(parsedQrCode, null, 2));
      log.debug("Request Object JWT:", requestObjectJwt);

      const federationVerifyJwt = createVerifyJwtCallback({
        trustAnchorUrls: this.config.trust.federation_trust_anchors,
      });
      const metadataJwks = options.verifierMetadata?.jwks?.keys ?? [];
      const parsedAuthorizeRequest = await parseAuthorizeRequest({
        callbacks: {
          verifyJwt: async (signer, jwt) => {
            const federationResult = await federationVerifyJwt(signer, jwt);
            if (federationResult.verified) {
              return federationResult;
            }

            // Demo stacks often expose an HTTP trust anchor. When verify is
            // disabled, fall back to JWKS already retrieved from verifier metadata.
            if (
              this.config.trust_anchor.verify !== false ||
              metadataJwks.length === 0 ||
              !("kid" in signer) ||
              typeof signer.kid !== "string"
            ) {
              return federationResult;
            }

            const metadataKey = metadataJwks.find(
              (key) => key.kid === signer.kid,
            );
            if (!metadataKey) {
              return federationResult;
            }

            return createVerifyJwtCallback()(
              {
                alg: signer.alg,
                method: "jwk",
                publicJwk: metadataKey,
              } as Parameters<typeof federationVerifyJwt>[0],
              jwt,
            );
          },
        },
        config: this.ioWalletSdkConfig,
        requestObjectJwt,
      });

      const requestObject = parsedAuthorizeRequest.payload;
      log.info(
        `Authorization request fetched: ${JSON.stringify(requestObject)}.`,
      );

      const responseUri = requestObject.response_uri;
      if (!responseUri) {
        throw new Error("response_uri is missing in the request object");
      }

      const dcqlQuery = requestObject.dcql_query as DcqlQuery | undefined;
      if (!dcqlQuery) {
        throw new Error("dcql_query is missing in the request object");
      }

      const clientMetadata = this.resolveClientMetadata(requestObject);
      const verifierJwks =
        clientMetadata?.jwks ?? options.verifierMetadata?.jwks;

      const verifierEncryptionPublicJwk = selectEncryptionJwk(
        verifierJwks?.keys ?? [],
      );

      const vp_token = await buildVpToken(
        options.credentials,
        dcqlQuery,
        {
          client_id: parsedQrCode.clientId,
          nonce: requestObject.nonce,
          responseUri,
          verifierEncryptionPublicJwk,
        },
        this.config.wallet.wallet_version,
        this.log,
      );
      log.info("VP Token built successfully from DCQL query.");

      const responseEncryption = resolveResponseEncryption(
        clientMetadata,
        options.verifierMetadata,
        verifierEncryptionPublicJwk,
        this.config.wallet.wallet_version,
      );

      const authorizationResponse = await createAuthorizationResponse({
        authorization_encrypted_response_alg: responseEncryption.alg,
        authorization_encrypted_response_enc: responseEncryption.enc,
        callbacks: {
          ...partialCallbacksWithTrustAnchorUrls(
            this.config.trust.federation_trust_anchors,
          ),
          encryptJwe: getEncryptJweCallback(),
        },
        config: this.ioWalletSdkConfig,
        requestObject,
        rpJwks: {
          encrypted_response_enc_values_supported:
            responseEncryption.encValuesSupported,
          // Trust Chain metadata; the versioned SDK decides whether
          // client_metadata.jwks takes precedence.
          jwks: options.verifierMetadata?.jwks ?? { keys: [] },
        },
        vp_token,
      } as CreateAuthorizationResponseVersionedOptions);
      log.debug(
        "Authorization Response created:",
        JSON.stringify(authorizationResponse, null, 2),
      );

      return {
        authorizationRequestHeader: parsedAuthorizeRequest.header,
        authorizationResponse,
        authorizeRequestUrl,
        parsedQrCode,
        requestObject,
        requestObjectFetch,
        responseUri,
        walletMetadata,
        walletNonce,
      };
    });
  }

  tag(): string {
    return AuthorizationRequestDefaultStep.tag;
  }

  /**
   * client_metadata the Wallet may use for response encryption: ignored up to
   * 1.3 for an openid_federation client (Trust Chain metadata), its jwks and
   * encryption parameters allowed from 1.4, as in @pagopa/io-wallet-oid4vp.
   */
  private resolveClientMetadata(
    requestObject: ParsedAuthorizeRequestResult["payload"],
  ): RequestObjectClientMetadata {
    const isFederationClient = requestObject.client_id.startsWith(
      `${ClientIdPrefix.OPENID_FEDERATION}:`,
    );
    if (
      isFederationClient &&
      !this.ioWalletSdkConfig.isVersion(ItWalletSpecsVersion.V1_4)
    ) {
      return undefined;
    }

    return requestObject.client_metadata;
  }
}

function buildWalletMetadata(walletProviderBaseUrl: string): WalletMetadata {
  const walletClientIdPrefixesSupported = [
    "redirect_uri",
    "x509_san_dns",
    "x509_san_uri",
  ];

  const walletVpFormatsSupported: WalletMetadata["vp_formats_supported"] = {
    "dc+sd-jwt": {
      "kb-jwt_alg_values": ["ES256"],
      "sd-jwt_alg_values": ["ES256"],
    },
    mso_mdoc: {
      alg: ["ES256"],
    },
  };

  return {
    authorization_endpoint: appendWalletProviderPath(
      walletProviderBaseUrl,
      "authorize",
    ),
    client_id_prefixes_supported: walletClientIdPrefixesSupported,
    request_object_signing_alg_values_supported: ["ES256"],
    response_modes_supported: ["direct_post.jwt"],
    response_types_supported: ["vp_token"],
    vp_formats_supported: walletVpFormatsSupported,
  };
}

// Key management alg (ECDH-ES), not content encryption (A128GCM).
// Metadata may expose these as string[] (values_supported style).
function pickAlg(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (Array.isArray(value)) {
    const first = value.find(
      (item) => typeof item === "string" && item.length > 0,
    );
    return typeof first === "string" ? first : undefined;
  }
  return undefined;
}

/**
 * JWE alg/enc of the Authorization Response (direct_post.jwt). enc comes from
 * encrypted_response_enc_values_supported (client_metadata, then RP metadata);
 * the 1.0 authorization_encrypted_response_enc is only a last fallback.
 */
function resolveResponseEncryption(
  clientMetadata: RequestObjectClientMetadata,
  verifierMetadata: ItWalletCredentialVerifierMetadata | undefined,
  verifierEncryptionPublicJwk: Jwk | undefined,
  walletVersion: ItWalletSpecsVersion,
): ResponseEncryptionParameters {
  const encValuesSupported =
    toEncValues(clientMetadata?.encrypted_response_enc_values_supported) ??
    toEncValues(verifierMetadata?.encrypted_response_enc_values_supported) ??
    toEncValues(verifierMetadata?.id_token_encrypted_response_enc);

  // IT-Wallet 1.4 fixes the key agreement: "This encryption requires the use
  // of ECDH-ES key agreement on P-256 curve" (remote-flow.rst).
  const alg =
    walletVersion === ItWalletSpecsVersion.V1_4
      ? "ECDH-ES"
      : pickAlg(verifierMetadata?.authorization_encrypted_response_alg) ||
        pickAlg(verifierMetadata?.id_token_encrypted_response_alg) ||
        pickAlg(verifierEncryptionPublicJwk?.alg) ||
        "ECDH-ES";

  const legacyEncValues = toEncValues(
    verifierMetadata?.authorization_encrypted_response_enc,
  );

  if (walletVersion === ItWalletSpecsVersion.V1_4) {
    return {
      alg,
      ...resolveV14ResponseEnc(encValuesSupported, legacyEncValues),
    };
  }

  const legacyEnc = selectPreferredEnc(legacyEncValues);
  const enc =
    (walletVersion === ItWalletSpecsVersion.V1_0
      ? legacyEnc || selectPreferredEnc(encValuesSupported)
      : selectPreferredEnc(encValuesSupported) || legacyEnc) || "A128GCM";

  return { alg, enc, encValuesSupported };
}

/**
 * 1.4 allows only "AES-GCM content encryption (A128GCM or A256GCM ...)"
 * (remote-flow.rst): other values are dropped, and none left fails the step.
 * With no enc published, OpenID4VP 1.0 §8.3's default A128GCM applies.
 */
function resolveV14ResponseEnc(
  encValuesSupported: string[] | undefined,
  legacyEncValues: string[] | undefined,
): Pick<ResponseEncryptionParameters, "enc" | "encValuesSupported"> {
  const offered = encValuesSupported ?? legacyEncValues;
  if (!offered || offered.length === 0) {
    return { enc: "A128GCM", encValuesSupported };
  }
  const aesGcm = offered.filter((value) =>
    v14ResponseEncValues.includes(value),
  );
  const enc = selectPreferredEnc(aesGcm);
  if (!enc) {
    throw new Error(
      `The Relying Party offers no IT-Wallet 1.4 response enc: it lists ${offered.join(", ")}, while 1.4 requires A128GCM or A256GCM (remote-flow.rst)`,
    );
  }
  return {
    enc,
    encValuesSupported: encValuesSupported?.filter((value) =>
      v14ResponseEncValues.includes(value),
    ),
  };
}

// HAIP 1.0 and IT-Wallet 1.4: with both AES-GCM variants available the
// Wallet prefers A256GCM; otherwise the verifier's first listed value.
function selectPreferredEnc(values: string[] | undefined): string | undefined {
  return values?.includes("A256GCM") ? "A256GCM" : values?.[0];
}

// enc metadata is either a values_supported array or, as for the OpenID
// Connect id_token_encrypted_response_enc, a single string value.
function toEncValues(value: unknown): string[] | undefined {
  if (typeof value === "string") {
    return value.length > 0 ? [value] : undefined;
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return undefined;
}
