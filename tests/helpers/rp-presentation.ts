import type { Jwk } from "@pagopa/io-wallet-oauth2";

import {
  ClientIdPrefix,
  extractClientIdPrefix,
} from "@pagopa/io-wallet-oid4vp";
import { decodeSdJwt } from "@sd-jwt/core";
import { digest } from "@sd-jwt/crypto-nodejs";
import { decodeProtectedHeader } from "jose";

import type { AuthorizationRequestExecuteStepResponse } from "@/step/presentation/authorization-request-step";

import { normalizeUriBasePath } from "@/logic";
import { getEncryptJweCallback } from "@/logic/jwt";
import { notConfigured } from "@/report/check-notes";

// Re-exported so specs keep a single import site for URI comparison helpers.
export { normalizeUriBasePath };

export interface RequestedPresentation {
  format: string;
  id: string;
}

export type RpSessionResult<T> = { session: T } | { skipReason: string };

export interface SdJwtKbJwtPresentation {
  id: string;
  kbJwt: string;
  presentation: string;
}

export function assertSignedPresentation(
  requestedPresentation: RequestedPresentation,
  presentation: unknown,
): void {
  const { format, id } = requestedPresentation;
  if (format === "dc+sd-jwt") {
    readSdJwtPresentationParts(id, presentation);
    return;
  }

  if (typeof presentation !== "string" || presentation.length === 0) {
    throw new Error(`vp_token.${id} contains an empty presentation`);
  }

  if (format === "mso_mdoc") {
    if (!/^[A-Za-z0-9_-]+$/.test(presentation)) {
      throw new Error(`vp_token.${id} is not a base64url mdoc VP`);
    }
    return;
  }

  throw new Error(`Unsupported requested presentation format: ${format}`);
}

export function assertVpTokenRecord(
  vpToken: unknown,
): asserts vpToken is Record<string, string | string[] | undefined> {
  if (!vpToken || typeof vpToken !== "object" || Array.isArray(vpToken)) {
    throw new Error("vp_token must be an object keyed by DCQL credential id");
  }
}

// Authorization Error Response of an RP session; state is echoed when the
// Request Object had one (RFC 6749 §4.1.2.1: "REQUIRED if a "state" parameter
// was present in the client authorization request").
export function buildAuthorizationErrorResponse(
  requestObject: { state?: string },
  error: string,
  errorDescription: string,
): URLSearchParams {
  return new URLSearchParams({
    error,
    error_description: errorDescription,
    ...(requestObject.state ? { state: requestObject.state } : {}),
  });
}

// RPR-03: request_uri uses https (relying-party-metadata.rst: "These URLs MUST
// use the https scheme") under a metadata request_uris entry, and a federation
// client_id names the Entity Configuration sub. Returns the checks not run.
export function checkQrCodeBaseUrl(options: {
  clientId: string;
  entityId: string;
  requestUri: string | undefined;
  requestUris: string[] | undefined;
}): { notRun: string[]; skipReason?: string } {
  const notRun: string[] = [];
  const { requestUri } = options;
  if (!requestUri) {
    throw new Error("The QR-Code URL has no request_uri");
  }
  if (new URL(requestUri).protocol !== "https:") {
    throw new Error(`request_uri ${requestUri} does not use the https scheme`);
  }

  const published = options.requestUris ?? [];
  const requestUris = published.filter((declared) => URL.canParse(declared));
  if (requestUris.length < published.length) {
    notRun.push(
      published.length - requestUris.length === 1
        ? "1 voce di request_uris nei metadati non è un URL ed è stata ignorata"
        : `${published.length - requestUris.length} voci di request_uris nei metadati non sono URL e sono state ignorate`,
    );
  }
  const baseUrlCompared = requestUris.length > 0;
  if (!baseUrlCompared) {
    notRun.push(
      "i metadati della Relying Party non hanno request_uris che siano URL: request_uri non è stato confrontato con un URL di base pubblicato",
    );
  } else if (
    !requestUris.some((declared) =>
      uriMatchesDeclaredBasePath(requestUri, declared),
    )
  ) {
    throw new Error(
      `request_uri ${requestUri} is not under any metadata request_uris entry (${requestUris.join(", ")})`,
    );
  }

  const entityId = federationEntityIdFromClientId(options.clientId);
  if (entityId === undefined) {
    notRun.push(
      "client_id usa il prefisso x509_hash: è l'hash di un certificato e non è stato confrontato con il sub della Entity Configuration",
    );
  } else if (entityId !== extractClientIdPrefix(options.entityId).clientId) {
    throw new Error(
      `client_id ${options.clientId} does not name the Entity Configuration sub ${options.entityId}`,
    );
  }

  if (!baseUrlCompared && entityId === undefined) {
    return {
      notRun,
      skipReason: `RPR-03 non verificato: l'URL del QR-Code non è stato confrontato con i metadati della Relying Party (${notRun.join("; ")})`,
    };
  }
  return { notRun };
}

// RPR-81, remote-flow.rst wallet_nonce: "REQUIRED if previously provided by
// Wallet Instance". The Wallet sends one only with request_uri_method=post.
export function checkWalletNonceBinding(
  requestObjectFetch: undefined | { body?: string; method: string },
  requestObjectWalletNonce: unknown,
): { skipReason: string } | { walletNonce: string } {
  const walletNonce =
    requestObjectFetch?.method.toUpperCase() === "POST"
      ? new URLSearchParams(requestObjectFetch.body ?? "").get("wallet_nonce")
      : null;
  if (!walletNonce) {
    return {
      skipReason:
        "il Wallet non ha inviato wallet_nonce (request_uri_method non è post): la verifica non si applica",
    };
  }
  if (requestObjectWalletNonce !== walletNonce) {
    throw new Error(
      requestObjectWalletNonce === undefined
        ? `Request Object has no wallet_nonce although the Wallet sent ${walletNonce}`
        : `Request Object wallet_nonce ${String(requestObjectWalletNonce)} differs from the ${walletNonce} the Wallet sent`,
    );
  }
  return { walletNonce };
}

// Gives each test its own Relying Party session, since an RP may accept one
// response per session (OpenID4VP 1.0 §13.3). A static authorize_request_url
// that cannot open a new session, or serves a used one, skips the test.
export function createRpSessionSource<T>(options: {
  first: T;
  hasSessionScript: boolean;
  open: () => Promise<T>;
  sessionKey: (session: T) => string;
}): () => Promise<RpSessionResult<T>> {
  let firstTaken = false;
  const usedKeys = new Set([options.sessionKey(options.first)]);
  // Required of the RP, disabled by the configuration: NOT_CONFIGURED.
  const skipReason = (why: string) => ({
    skipReason: notConfigured(
      "questo test richiede una propria sessione della Relying Party e il presentation.authorize_request_url statico " +
        `${why}: ` +
        "per valutarlo impostare presentation.authorize_request_script, così che ogni test riceva un nuovo URL di richiesta",
    ),
  });
  return async () => {
    if (!firstTaken) {
      firstTaken = true;
      return { session: options.first };
    }
    let session: T;
    try {
      session = await options.open();
    } catch (error) {
      if (options.hasSessionScript) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return skipReason(`non ha permesso di aprirne un'altra (${message})`);
    }
    const key = options.sessionKey(session);
    if (!options.hasSessionScript && usedKeys.has(key)) {
      return skipReason(
        "ha restituito il Request Object di una sessione già usata da un test precedente (stessi nonce e state)",
      );
    }
    usedKeys.add(key);
    return { session };
  };
}

// Encrypts a crafted response payload for an RP session as the wallet encrypted
// that session's valid response (see readRpSessionEncryption).
export async function encryptForRpSession(
  jarm: { encryptionJwk: Jwk; responseJwe: string },
  payload: string,
): Promise<string> {
  const { alg, enc, jwk } = readRpSessionEncryption(jarm);
  const { jwe } = await getEncryptJweCallback()(
    { alg, enc, method: "jwk", publicJwk: jwk },
    payload,
  );
  return jwe;
}

// The Entity Identifier an RP client_id names: after openid_federation, or a
// plain https client_id (remote-flow.rst: it "implicitly follow[s] the OpenID
// Federation client identifier prefix"); undefined for x509_hash; else throws.
export function federationEntityIdFromClientId(
  clientId: string,
): string | undefined {
  const { clientId: identifier, prefix } = extractClientIdPrefix(clientId);
  if (prefix === ClientIdPrefix.X509_HASH) return undefined;
  if (!identifier.startsWith("https://")) {
    throw new Error(
      `client_id ${clientId} is neither an openid_federation nor an x509_hash client identifier, nor an https Entity Identifier`,
    );
  }
  return identifier;
}

// RPR-13 accepts the JARM encryption key either from the RP's federation JWKS or from an
// ephemeral key carried in client_metadata.jwks of the Request Object: under
// openid_federation, client_metadata.jwks may exclusively transport request-specific
// (ephemeral) encryption keys (eid-wallet-it-docs/docs/it/remote-flow.rst:588-592, WP_092).
// The normative definition of RPR-13 (test-plans-remote-presentation.rst:70) only requires
// "one of the RP's keys", not one published in federation.
export function findRpEncryptionKey(
  kid: string | undefined,
  rpJwksKeys: Jwk[] | undefined,
  authorizationRequestResponse:
    | AuthorizationRequestExecuteStepResponse
    | undefined,
): { key: Jwk | undefined; source: string } {
  const rpKeys = rpJwksKeys ?? [];
  const clientMetadataJwksKeys =
    authorizationRequestResponse?.requestObject.client_metadata?.jwks?.keys ??
    [];
  if (rpKeys.length === 0 && clientMetadataJwksKeys.length === 0) {
    throw new Error(
      "RP JWKS is missing or empty in both verifier metadata and request object client_metadata",
    );
  }
  const rpKey = rpKeys.find((key) => key.kid === kid);
  if (rpKey) {
    return { key: rpKey, source: "RP JWKS (federation metadata)" };
  }
  const clientMetadataKey = clientMetadataJwksKeys.find(
    (key) => key.kid === kid,
  );
  return {
    key: clientMetadataKey,
    source: "client_metadata JWKS (request object, ephemeral key)",
  };
}

export function isCompactJwt(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 3 && parts.every((part) => part.length > 0);
}

export function normalizePresentationArray(
  id: string,
  presentationOrArray: string | string[] | undefined,
): string[] {
  if (!presentationOrArray) {
    throw new Error(`vp_token.${id} is missing`);
  }

  // OpenID4VP DCQL: value is a string unless the credential query set
  // `multiple: true`, in which case it is a non-empty string array.
  const presentations = Array.isArray(presentationOrArray)
    ? presentationOrArray
    : [presentationOrArray];
  if (presentations.length === 0) {
    throw new Error(`vp_token.${id} must contain at least one presentation`);
  }

  return presentations;
}

export function readDcqlClaimPaths(
  credential: unknown,
  credentialIndex: number,
): string[][] {
  if (!credential || typeof credential !== "object") {
    throw new Error(
      `dcql_query.credentials[${credentialIndex}] must be an object`,
    );
  }

  const claims = (credential as { claims?: unknown }).claims;
  if (claims === undefined) {
    return [];
  }
  if (!Array.isArray(claims)) {
    throw new Error(
      `dcql_query.credentials[${credentialIndex}].claims must be an array`,
    );
  }

  return claims.map((claim, claimIndex) => {
    if (!claim || typeof claim !== "object") {
      throw new Error(
        `dcql_query.credentials[${credentialIndex}].claims[${claimIndex}] must be an object`,
      );
    }

    const path = (claim as { path?: unknown }).path;
    if (!Array.isArray(path) || path.length === 0) {
      throw new Error(
        `dcql_query.credentials[${credentialIndex}].claims[${claimIndex}].path must be a non-empty array`,
      );
    }

    return path.map((segment) => {
      if (typeof segment !== "string" && typeof segment !== "number") {
        throw new Error(
          `dcql_query.credentials[${credentialIndex}].claims[${claimIndex}].path contains an unsupported segment`,
        );
      }
      return String(segment);
    });
  });
}

export function readDcqlCredentials(requestObject: unknown): unknown[] {
  if (!requestObject || typeof requestObject !== "object") {
    throw new Error("requestObject is missing");
  }

  const dcqlQuery = (requestObject as { dcql_query?: unknown }).dcql_query;
  if (!dcqlQuery || typeof dcqlQuery !== "object") {
    throw new Error("requestObject.dcql_query is missing");
  }

  const credentials = (dcqlQuery as { credentials?: unknown }).credentials;
  if (!Array.isArray(credentials) || credentials.length === 0) {
    throw new Error("dcql_query.credentials must contain at least one entry");
  }

  return credentials;
}

export function readRequestedPresentation(
  credential: unknown,
  index: number,
): RequestedPresentation {
  if (!credential || typeof credential !== "object") {
    throw new Error(`dcql_query.credentials[${index}] must be an object`);
  }

  const { format, id } = credential as { format?: unknown; id?: unknown };
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`dcql_query.credentials[${index}].id must be a string`);
  }
  if (typeof format !== "string" || format.length === 0) {
    throw new Error(`dcql_query.credentials[${index}].format must be a string`);
  }

  return { format, id };
}

export function readRequiredStringProperty(
  value: unknown,
  property: string,
  label: string,
): string {
  if (!value || typeof value !== "object") {
    throw new Error(`${label} is missing`);
  }

  const propertyValue = (value as Record<string, unknown>)[property];
  if (typeof propertyValue !== "string" || propertyValue.length === 0) {
    throw new Error(`${label}.${property} must be a non-empty string`);
  }

  return propertyValue;
}

// The RP key and JWE alg/enc the wallet used for a session's valid response:
// the key may be a request-specific one in client_metadata.jwks (remote-flow.rst,
// WP_092); enc is A128GCM or A256GCM, never read from verifier metadata.
export function readRpSessionEncryption(jarm: {
  encryptionJwk: Jwk;
  responseJwe: string;
}): { alg: string; enc: string; jwk: Jwk } {
  const { alg, enc } = decodeProtectedHeader(jarm.responseJwe);
  return {
    alg: alg ?? "ECDH-ES",
    enc: typeof enc === "string" ? enc : "A128GCM",
    jwk: jarm.encryptionJwk,
  };
}

export async function readSdJwtDisclosedClaimNames(
  presentation: string,
): Promise<Set<string>> {
  const decodedPresentation = await decodeSdJwt(presentation, digest);

  return new Set(
    decodedPresentation.disclosures.flatMap((disclosure) => {
      const disclosureData = disclosure.decode();
      const claimName = disclosureData[1];
      return typeof claimName === "string" ? [claimName] : [];
    }),
  );
}

export function readSdJwtKbJwtPresentations(
  vpToken: Record<string, string | string[] | undefined>,
  requestedPresentations: RequestedPresentation[],
): SdJwtKbJwtPresentation[] {
  const sdJwtRequests = requestedPresentations.filter(
    ({ format }) => format === "dc+sd-jwt",
  );
  if (sdJwtRequests.length === 0) {
    throw new Error("KB-JWT tests require at least one dc+sd-jwt presentation");
  }

  return sdJwtRequests.flatMap(({ id }) => {
    const presentations = normalizePresentationArray(id, vpToken[id]);

    return presentations.map((presentation) => {
      const { kbJwt } = readSdJwtPresentationParts(id, presentation);
      return { id, kbJwt, presentation };
    });
  });
}

export function readSdJwtKbJwtPresentationsForRequest(
  requestObject: unknown,
  vpToken: unknown,
): SdJwtKbJwtPresentation[] {
  const requestedPresentations = readDcqlCredentials(requestObject).map(
    (credential, index) => readRequestedPresentation(credential, index),
  );
  assertVpTokenRecord(vpToken);

  return readSdJwtKbJwtPresentations(vpToken, requestedPresentations);
}

export function readSdJwtPresentationParts(
  id: string,
  presentation: unknown,
): { issuerJwt: string; kbJwt: string; presentation: string } {
  if (typeof presentation !== "string" || presentation.length === 0) {
    throw new Error(`vp_token.${id} contains an empty presentation`);
  }

  const sdJwtParts = presentation.split("~");
  const issuerJwt = sdJwtParts[0];
  const kbJwt = sdJwtParts[sdJwtParts.length - 1];
  if (sdJwtParts.length < 2 || !issuerJwt || !kbJwt) {
    throw new Error(`vp_token.${id} is not a signed SD-JWT VP`);
  }
  if (!isCompactJwt(issuerJwt) || !isCompactJwt(kbJwt)) {
    throw new Error(`vp_token.${id} is missing signed JWT segments`);
  }

  return { issuerJwt, kbJwt, presentation };
}

export function uriMatchesDeclaredBasePath(
  uri: string,
  declaredBasePath: string,
): boolean {
  const actualBasePath = normalizeUriBasePath(uri);
  const normalizedDeclaredBasePath = normalizeUriBasePath(declaredBasePath);
  return (
    actualBasePath === normalizedDeclaredBasePath ||
    actualBasePath.startsWith(`${normalizedDeclaredBasePath}/`)
  );
}
