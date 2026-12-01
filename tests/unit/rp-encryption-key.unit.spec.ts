import type { Jwk } from "@pagopa/io-wallet-oauth2";

import {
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
import { describe, expect, it } from "vitest";

import type { AuthorizationRequestExecuteStepResponse } from "@/step/presentation/authorization-request-step";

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

  it("returns undefined for an x509_hash client_id (RPR-03 does not compare it with sub)", () => {
    expect(
      federationEntityIdFromClientId(
        "x509_hash:Uvo3HtuIxuhC92rShpgqcT3YXwrqRxWEviRiA0OZszk",
      ),
    ).toBeUndefined();
  });
});
