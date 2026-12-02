import type { Jwk } from "@pagopa/io-wallet-oauth2";

import {
  buildAuthorizationErrorResponse,
  checkQrCodeBaseUrl,
  checkWalletNonceBinding,
  createRpSessionSource,
  encryptForRpSession,
  federationEntityIdFromClientId,
  findRpEncryptionKey,
  readRpSessionEncryption,
} from "#/helpers/rp-presentation";
import {
  compactDecrypt,
  CompactEncrypt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
} from "jose";
import { describe, expect, it, vi } from "vitest";

import type { AuthorizationRequestExecuteStepResponse } from "@/step/presentation/authorization-request-step";

import { isNotConfiguredNote } from "@/report/check-notes";

const buildJwk = (kid: string, x: string) => ({
  crv: "P-256",
  kid,
  kty: "EC",
  use: "enc",
  x,
  y: "y-coordinate",
});

const buildResponse = (keys: unknown[]) =>
  ({
    requestObject: { client_metadata: { jwks: { keys } } },
  }) as unknown as AuthorizationRequestExecuteStepResponse;

const EMPTY_LISTS_ERROR =
  "RP JWKS is missing or empty in both verifier metadata and request object client_metadata";

describe("findRpEncryptionKey", () => {
  it("returns the federation key when the kid is in the federation JWKS (federation wins over client_metadata)", () => {
    const federationKey = buildJwk("fed-kid", "x-federation");
    const clientMetadataKey = buildJwk("fed-kid", "x-client-metadata");

    const result = findRpEncryptionKey(
      "fed-kid",
      [federationKey],
      buildResponse([clientMetadataKey]),
    );

    expect(result.key).toBe(federationKey);
    expect(result.source).toBe("RP JWKS (federation metadata)");
  });

  it("returns the ephemeral key when the kid is only in client_metadata.jwks", () => {
    const federationKey = buildJwk("fed-kid", "x-federation");
    const ephemeralKey = buildJwk("eph-kid", "x-ephemeral");

    const result = findRpEncryptionKey(
      "eph-kid",
      [federationKey],
      buildResponse([ephemeralKey]),
    );

    expect(result.key).toBe(ephemeralKey);
    expect(result.source).toBe(
      "client_metadata JWKS (request object, ephemeral key)",
    );
  });

  it("returns key undefined when the kid is in neither list", () => {
    const result = findRpEncryptionKey(
      "unknown-kid",
      [buildJwk("fed-kid", "x-federation")],
      buildResponse([buildJwk("eph-kid", "x-ephemeral")]),
    );

    expect(result.key).toBeUndefined();
  });

  it("throws when both lists are empty or missing", () => {
    const noClientMetadata = {
      requestObject: {},
    } as unknown as AuthorizationRequestExecuteStepResponse;

    expect(() => findRpEncryptionKey("kid", [], buildResponse([]))).toThrow(
      EMPTY_LISTS_ERROR,
    );
    expect(() =>
      findRpEncryptionKey("kid", undefined, buildResponse([])),
    ).toThrow(EMPTY_LISTS_ERROR);
    expect(() => findRpEncryptionKey("kid", [], undefined)).toThrow(
      EMPTY_LISTS_ERROR,
    );
    expect(() => findRpEncryptionKey("kid", [], noClientMetadata)).toThrow(
      EMPTY_LISTS_ERROR,
    );
  });
});

describe("encryptForRpSession", () => {
  async function buildSessionJarm(enc: string) {
    const { privateKey, publicKey } = await generateKeyPair("ECDH-ES", {
      crv: "P-256",
      extractable: true,
    });
    const encryptionJwk = {
      ...(await exportJWK(publicKey)),
      kid: "request-specific-kid",
      use: "enc",
    } as Jwk;
    const responseJwe = await new CompactEncrypt(
      new TextEncoder().encode('{"state":"s"}'),
    )
      .setProtectedHeader({ alg: "ECDH-ES", enc, kid: encryptionJwk.kid })
      .encrypt(publicKey);
    return { jarm: { encryptionJwk, responseJwe }, privateKey };
  }

  it("encrypts with the session key and the alg/enc of the session response", async () => {
    const { jarm, privateKey } = await buildSessionJarm("A256GCM");

    const jwe = await encryptForRpSession(jarm, '{"vp_token":{}}');

    expect(decodeProtectedHeader(jwe)).toMatchObject({
      alg: "ECDH-ES",
      enc: "A256GCM",
      kid: "request-specific-kid",
    });
    const { plaintext } = await compactDecrypt(jwe, privateKey);
    expect(new TextDecoder().decode(plaintext)).toBe('{"vp_token":{}}');
  });

  it("reads A128GCM from the session response instead of an A128CBC-HS256 fallback", async () => {
    const { jarm } = await buildSessionJarm("A128GCM");

    expect(readRpSessionEncryption(jarm)).toMatchObject({
      alg: "ECDH-ES",
      enc: "A128GCM",
      jwk: jarm.encryptionJwk,
    });
  });
});

describe("federationEntityIdFromClientId", () => {
  it("returns the Entity Identifier of an openid_federation or plain https client_id", () => {
    expect(
      federationEntityIdFromClientId(
        "openid_federation:https://relying-party.example.org",
      ),
    ).toBe("https://relying-party.example.org");
    expect(
      federationEntityIdFromClientId("https://relying-party.example.org"),
    ).toBe("https://relying-party.example.org");
  });

  it("throws for a client_id that has no valid prefix and is not an https Entity Identifier", () => {
    expect(() => federationEntityIdFromClientId("relying-party")).toThrow(
      "is neither an openid_federation nor an x509_hash",
    );
    expect(() =>
      federationEntityIdFromClientId("http://relying-party.example.org"),
    ).toThrow("is neither an openid_federation nor an x509_hash");
    expect(() =>
      federationEntityIdFromClientId(
        "openid_federation:http://relying-party.example.org",
      ),
    ).toThrow("is neither an openid_federation nor an x509_hash");
  });

  it("returns undefined for an x509_hash client_id (RPR-03 does not compare it with sub)", () => {
    expect(
      federationEntityIdFromClientId(
        "x509_hash:Uvo3HtuIxuhC92rShpgqcT3YXwrqRxWEviRiA0OZszk",
      ),
    ).toBeUndefined();
  });
});

describe("createRpSessionSource", () => {
  it("gives the beforeAll session to the first test and a new session to each later test", async () => {
    let opened = 0;
    const open = vi.fn(async () => `session-${++opened}`);
    const nextSession = createRpSessionSource({
      first: "session-0",
      hasSessionScript: true,
      open,
      sessionKey: (session) => session,
    });

    await expect(nextSession()).resolves.toEqual({ session: "session-0" });
    await expect(nextSession()).resolves.toEqual({ session: "session-1" });
    await expect(nextSession()).resolves.toEqual({ session: "session-2" });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("skips, with the reason, when a static authorize_request_url cannot open another session", async () => {
    const nextSession = createRpSessionSource({
      first: "session-0",
      hasSessionScript: false,
      open: () => Promise.reject(new Error("request_uri already used")),
      sessionKey: (session) => session,
    });

    await nextSession();
    const result = await nextSession();

    expect(result).not.toHaveProperty("session");
    expect(result).toHaveProperty(
      "skipReason",
      expect.stringContaining("request_uri already used"),
    );
  });

  it("skips when a static authorize_request_url serves a session already used", async () => {
    const nextSession = createRpSessionSource({
      first: { nonce: "n-0", state: "s-0" },
      hasSessionScript: false,
      // The RP re-serves the Request Object of the beforeAll session.
      open: async () => ({ nonce: "n-0", state: "s-0" }),
      sessionKey: ({ nonce, state }) => `${nonce}|${state}`,
    });

    await nextSession();
    const result = await nextSession();

    expect(result).not.toHaveProperty("session");
    expect(result).toHaveProperty(
      "skipReason",
      expect.stringContaining(
        "già usata da un test precedente (stessi nonce e state)",
      ),
    );
    // A required test the static URL configuration disabled: NOT_CONFIGURED.
    expect(
      isNotConfiguredNote((result as { skipReason: string }).skipReason),
    ).toBe(true);
  });

  it("gives a static authorize_request_url session to the test when it is new", async () => {
    const nextSession = createRpSessionSource({
      first: { nonce: "n-0", state: "s-0" },
      hasSessionScript: false,
      open: async () => ({ nonce: "n-1", state: "s-1" }),
      sessionKey: ({ nonce, state }) => `${nonce}|${state}`,
    });

    await nextSession();
    await expect(nextSession()).resolves.toEqual({
      session: { nonce: "n-1", state: "s-1" },
    });
  });

  it("fails when authorize_request_script cannot open a new session", async () => {
    const nextSession = createRpSessionSource({
      first: "session-0",
      hasSessionScript: true,
      open: () => Promise.reject(new Error("script failed")),
      sessionKey: (session) => session,
    });

    await nextSession();
    await expect(nextSession()).rejects.toThrow("script failed");
  });
});

describe("buildAuthorizationErrorResponse", () => {
  it("echoes the Request Object state in the Authorization Error Response", () => {
    const body = buildAuthorizationErrorResponse(
      { state: "3be39b69-6ac1-41aa-921b-3e6c07ddcb03" },
      "access_denied",
      "User denied the presentation request",
    );

    expect(Object.fromEntries(body)).toEqual({
      error: "access_denied",
      error_description: "User denied the presentation request",
      state: "3be39b69-6ac1-41aa-921b-3e6c07ddcb03",
    });
  });

  it("omits state when the Request Object has none", () => {
    const body = buildAuthorizationErrorResponse(
      {},
      "invalid_request",
      "Wallet rejected the authorization Request Object as invalid",
    );

    expect(body.has("state")).toBe(false);
  });
});

describe("checkWalletNonceBinding (RPR-81)", () => {
  const post = (body: string) => ({ body, method: "POST" });

  it("fails when the Wallet sent wallet_nonce and the Request Object has none", () => {
    expect(() =>
      checkWalletNonceBinding(post("wallet_nonce=n-1"), undefined),
    ).toThrow("Request Object has no wallet_nonce");
  });

  it("fails when the Request Object carries another wallet_nonce", () => {
    expect(() =>
      checkWalletNonceBinding(post("wallet_nonce=n-1"), "n-2"),
    ).toThrow("differs");
  });

  it("passes when the Request Object echoes the wallet_nonce the Wallet sent", () => {
    expect(
      checkWalletNonceBinding(
        post("wallet_metadata=%7B%7D&wallet_nonce=n-1"),
        "n-1",
      ),
    ).toEqual({ walletNonce: "n-1" });
  });

  it("skips only when the Wallet sent no wallet_nonce", () => {
    expect(
      checkWalletNonceBinding({ method: "GET" }, undefined),
    ).toHaveProperty("skipReason");
    expect(checkWalletNonceBinding(undefined, undefined)).toHaveProperty(
      "skipReason",
    );
    expect(
      checkWalletNonceBinding(post("wallet_metadata=%7B%7D"), undefined),
    ).toHaveProperty("skipReason");
  });
});

describe("checkQrCodeBaseUrl (RPR-03)", () => {
  const RP = "https://relying-party.example.org";
  const base = {
    clientId: `openid_federation:${RP}`,
    entityId: RP,
    requestUri: `${RP}/request-uri/abc`,
    requestUris: [`${RP}/request-uri`],
  };
  const X509 = "x509_hash:Uvo3HtuIxuhC92rShpgqcT3YXwrqRxWEviRiA0OZszk";

  it("passes a federation client with an https request_uri under request_uris", () => {
    expect(checkQrCodeBaseUrl(base)).toEqual({ notRun: [] });
  });

  it("fails an http request_uri, also for an x509_hash client", () => {
    expect(() =>
      checkQrCodeBaseUrl({
        ...base,
        clientId: X509,
        requestUri: "http://relying-party.example.org/request-uri/abc",
      }),
    ).toThrow("does not use the https scheme");
  });

  it("fails a request_uri outside the metadata request_uris, also for an x509_hash client", () => {
    expect(() =>
      checkQrCodeBaseUrl({
        ...base,
        clientId: X509,
        requestUri: "https://elsewhere.example.org/request-uri/abc",
      }),
    ).toThrow("is not under any metadata request_uris entry");
  });

  it("fails a federation client_id that does not name the sub", () => {
    expect(() =>
      checkQrCodeBaseUrl({
        ...base,
        clientId: "openid_federation:https://other.example.org",
      }),
    ).toThrow("does not name the Entity Configuration sub");
  });

  it("skips, without passing, when neither comparison with the metadata can run", () => {
    const result = checkQrCodeBaseUrl({
      ...base,
      clientId: X509,
      requestUris: undefined,
    });

    expect(result.notRun).toHaveLength(2);
    expect(result.notRun[0]).toContain("non hanno request_uris");
    expect(result.notRun[1]).toContain("x509_hash");
    expect(result.skipReason).toContain("RPR-03 non verificato");
  });

  it("runs when one of the two comparisons can run", () => {
    const result = checkQrCodeBaseUrl({ ...base, clientId: X509 });

    expect(result.notRun).toEqual([expect.stringContaining("x509_hash")]);
    expect(result.skipReason).toBeUndefined();
  });

  it("ignores request_uris entries that are not URLs instead of throwing", () => {
    const result = checkQrCodeBaseUrl({
      ...base,
      requestUris: ["not a url", `${RP}/request-uri`],
    });

    expect(result.notRun).toEqual([
      expect.stringContaining(
        "1 voce di request_uris nei metadati non è un URL ed è stata ignorata",
      ),
    ]);
    expect(result.skipReason).toBeUndefined();
  });

  it("does not compare when every request_uris entry is unparseable", () => {
    const result = checkQrCodeBaseUrl({
      ...base,
      clientId: X509,
      requestUris: ["::"],
    });

    expect(result.skipReason).toContain("non hanno request_uris che siano URL");
  });
});
