import {
  AccessTokenRequest,
  AccessTokenResponse,
  createTokenDPoP,
  CreateTokenDPoPOptions,
  fetchTokenResponse,
  FetchTokenResponseOptions,
  Jwk,
} from "@pagopa/io-wallet-oauth2";
import { randomUUID } from "node:crypto";

import {
  createKeys,
  fetchWithConfig,
  partialCallbacks,
  signJwtCallback,
} from "@/logic";
import { StepFlow, StepResponse } from "@/step";
import { AttestationResponse, KeyPair } from "@/types";

export type TokenRequestExecuteResponse = AccessTokenResponse & {
  /**
   * DPoP key pair selected for this token request.
   * This key MUST be reused in Credential Request for the DPoP proof there.
   */
  dPoPKey: KeyPair;
};

export type TokenRequestResponse = StepResponse & {
  response?: TokenRequestExecuteResponse;
};

export interface TokenRequestStepOptions {
  /**
   * Access Token Endpoint URL
   */
  accessTokenEndpoint: string;

  /**
   * Body to be sent as part of the Access Token Request
   */
  accessTokenRequest: AccessTokenRequest;

  /**
   * Existing DPoP key pair to reuse for token binding.
   * If omitted, this step generates a fresh ephemeral key pair.
   */
  dPoPKey?: KeyPair;

  /**
   * Client attestation DPoP JWT used to authenticate the client at the
   * Access Token Endpoint (derived from the wallet attestation flow).
   *
   * Note: this is NOT the DPoP key used for token binding. The token-binding
   * DPoP is created in this step using either the provided `dPoPKey` or a fresh
   * ephemeral key pair, then returned as `dPoPKey` so it can be reused later in
   * the flow. Custom proofs must be coherent with the selected key pair.
   */
  dpopProof?: { jwt: string; signerJwk: Jwk };

  /**
   * DPoP JWT used to authenticate the client,
   * if not provided, the DPoP will be created using the wallet attestation
   */
  popAttestation: string;

  /**
   * Wallet Attestation used to authenticate the client,
   * if not provided, the attestation will be loaded from the configuration
   */
  walletAttestation: Omit<AttestationResponse, "created">;
}

/**
 * Flow step to request an access token from the issuer's token endpoint.
 */
export class TokenRequestDefaultStep extends StepFlow {
  static readonly tag = "TOKEN_REQUEST";

  async run(options: TokenRequestStepOptions): Promise<TokenRequestResponse> {
    const log = this.log;

    log.debug(`Starting Token Request Step`);

    return this.execute<TokenRequestExecuteResponse>(async () => {
      const dPoPKey = options.dPoPKey ?? (await createKeys());
      if (options.dPoPKey) {
        log.info("Reusing provided DPoP key pair...");
      } else {
        log.info("Generated ephemeral DPoP key pair...");
      }

      log.info(`Fetching access token from: ${options.accessTokenEndpoint}`);
      const createTokenDPoPOptions: CreateTokenDPoPOptions = {
        callbacks: {
          ...partialCallbacks,
          signJwt: signJwtCallback([dPoPKey.privateKey]),
        },
        jti: randomUUID(),
        signer: {
          alg: "ES256",
          method: "jwk",
          publicJwk: dPoPKey.publicKey,
        },
        tokenRequest: {
          method: "POST",
          url: options.accessTokenEndpoint,
        },
      };
      const tokenDPoP =
        options.dpopProof ?? (await createTokenDPoP(createTokenDPoPOptions));

      const fetchTokenResponseOptions: FetchTokenResponseOptions = {
        accessTokenEndpoint: options.accessTokenEndpoint,
        accessTokenRequest: options.accessTokenRequest,
        callbacks: {
          fetch: fetchWithConfig(this.config.network),
        },
        clientAttestationDPoP: options.popAttestation,
        dPoP: tokenDPoP.jwt,
        walletAttestation: options.walletAttestation.attestation,
      };

      log.debug(
        "Token request options:",
        JSON.stringify(fetchTokenResponseOptions, null, 2),
      );

      const tokenResponse = await fetchTokenResponse(fetchTokenResponseOptions);

      log.debug("Token response:", JSON.stringify(tokenResponse, null, 2));

      return {
        ...tokenResponse,
        dPoPKey,
      };
    });
  }

  tag(): string {
    return TokenRequestDefaultStep.tag;
  }
}

/**
 * Returns the credential_identifier the Token Response made available for
 * the credential configuration under test: the first `credential_identifiers`
 * entry of the `authorization_details` object whose
 * `credential_configuration_id` is that configuration. When no entry is for
 * it but another entry has identifiers (a refresh token granted for another
 * configuration, as in re-issuance), its first identifier: once the Token
 * Response returned credential_identifiers, credential_configuration_id "MUST
 * NOT be used" (IT-Wallet 1.4.7). `undefined` when the Token Response
 * returned none. The Credential Request must use one of these values
 * (OpenID4VCI 1.0 §8.2).
 */
export function getTokenResponseCredentialIdentifier(
  response: TokenRequestExecuteResponse | undefined,
  credentialConfigurationId: string,
): string | undefined {
  const detail =
    findAuthorizationDetail(response, credentialConfigurationId) ??
    response?.authorization_details?.find(
      (entry) => (entry.credential_identifiers?.length ?? 0) > 0,
    );
  return detail?.credential_identifiers?.[0];
}

/**
 * The identifier a Credential Request uses after this Token Response: the
 * Token Response credential_identifier when it returned one, otherwise the
 * configuration id, to be sent as `credential_configuration_id`.
 * IT-Wallet 1.4.7 credential-issuance-endpoint.rst, credential_configuration_id:
 * "REQUIRED if credential_identifiers parameter is absent in the Token
 * Response. It MUST NOT be used otherwise." A V1_4 Token Response without them
 * fails CI_064 (tokenResponseAuthorizationDetailsProblem); the fallback only
 * lets the later steps run.
 */
export function resolveCredentialRequestIdentifier(
  response: TokenRequestExecuteResponse | undefined,
  credentialConfigurationId: string,
): { credentialIdentifier: string; useCredentialConfigurationId: boolean } {
  const credentialIdentifier = getTokenResponseCredentialIdentifier(
    response,
    credentialConfigurationId,
  );
  return credentialIdentifier
    ? { credentialIdentifier, useCredentialConfigurationId: false }
    : {
        credentialIdentifier: credentialConfigurationId,
        useCredentialConfigurationId: true,
      };
}

/**
 * What is wrong with the Token Response `authorization_details` for the
 * credential configuration under test, or undefined when it is right.
 * IT-Wallet 1.4.7 credential-issuance-endpoint.rst, Token Response:
 * authorization_details "REQUIRED. ... it MUST include the following claim:
 * credential_identifiers".
 */
export function tokenResponseAuthorizationDetailsProblem(
  response: TokenRequestExecuteResponse | undefined,
  credentialConfigurationId: string,
): string | undefined {
  if (!response?.authorization_details?.length) {
    return "The Token Response has no authorization_details, which IT-Wallet 1.4.7 makes REQUIRED";
  }
  const detail = findAuthorizationDetail(response, credentialConfigurationId);
  if (!detail) {
    return `The Token Response authorization_details has no entry for credential_configuration_id ${credentialConfigurationId}`;
  }
  if (!detail.credential_identifiers?.length) {
    return `The Token Response authorization_details entry for ${credentialConfigurationId} has no credential_identifiers, which IT-Wallet 1.4.7 requires`;
  }
  return undefined;
}

function findAuthorizationDetail(
  response: TokenRequestExecuteResponse | undefined,
  credentialConfigurationId: string,
):
  | NonNullable<TokenRequestExecuteResponse["authorization_details"]>[number]
  | undefined {
  return response?.authorization_details?.find(
    (detail) =>
      detail.credential_configuration_id === credentialConfigurationId,
  );
}
