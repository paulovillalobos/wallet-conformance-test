import type { JwtSigner } from "@pagopa/io-wallet-oauth2";

import { fetchAndValidateTrustChain } from "@pagopa/io-wallet-oid-federation";
import { importJWK, SignJWT } from "jose";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAndSaveKeys, createKeys, jwkFromSigner } from "@/logic/jwk";
import { pemToBase64Der } from "@/logic/pem";
import { loadJwks, loadJwksWithX5C } from "@/logic/utils";

vi.mock("@pagopa/io-wallet-oid-federation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@pagopa/io-wallet-oid-federation")>();
  return { ...actual, fetchAndValidateTrustChain: vi.fn() };
});

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("loadJwks", () => {
  // Test workers and the local servers load the Wallet Provider key at the
  // same time on a fresh ./data: each must get the key that stays on disk.
  it("gives every concurrent caller the key pair that is saved", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "wct-jwks-"));
    temporaryDirectories.push(directory);
    const jwksPath = path.join(directory, "backup");

    const keyPairs = await Promise.all(
      Array.from({ length: 8 }, () =>
        loadJwks(jwksPath, "wallet_provider_jwks"),
      ),
    );

    const saved = JSON.parse(
      readFileSync(path.join(jwksPath, "wallet_provider_jwks"), "utf-8"),
    );
    for (const keyPair of keyPairs) {
      expect(keyPair).toEqual(saved);
    }
    expect(readdirSync(jwksPath)).toEqual(["wallet_provider_jwks"]);
  });

  it("gives every concurrent caller the key pair with certificate that is saved, and its certificate file", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "wct-jwks-"));
    temporaryDirectories.push(directory);
    const jwksPath = path.join(directory, "trust_anchor");
    const caCertPath = path.join(directory, "ca");

    const keyPairs = await Promise.all(
      Array.from({ length: 8 }, () =>
        loadJwksWithX5C(jwksPath, "trust_anchor", caCertPath, "CN=test_ca"),
      ),
    );

    const saved = JSON.parse(
      readFileSync(path.join(jwksPath, "trust_anchor"), "utf-8"),
    );
    for (const keyPair of keyPairs) {
      expect(keyPair).toEqual(saved);
    }
    expect(saved.publicKey.x5c).toEqual([
      pemToBase64Der(
        readFileSync(path.join(caCertPath, "trust_anchor_cert"), "utf-8"),
      ),
    ]);
    expect(readdirSync(jwksPath)).toEqual(["trust_anchor"]);
    expect(readdirSync(caCertPath)).toEqual(["trust_anchor_cert"]);
  });

  it("replaces a saved file that is not a key pair", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "wct-jwks-"));
    temporaryDirectories.push(directory);
    writeFileSync(path.join(directory, "wallet_unit_jwks"), "{");

    const keyPair = await loadJwks(directory, "wallet_unit_jwks");

    expect(
      JSON.parse(
        readFileSync(path.join(directory, "wallet_unit_jwks"), "utf-8"),
      ),
    ).toEqual(keyPair);
    expect(readdirSync(directory)).toEqual(["wallet_unit_jwks"]);
  });
});

describe("JWK generation", () => {
  it("includes alg by default", async () => {
    const keyPair = await createKeys();

    expect(keyPair.privateKey.alg).toBe("ES256");
    expect(keyPair.publicKey.alg).toBe("ES256");
  });

  it("omits alg when generating credential binding keys", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "wct-jwk-"));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, "credential_jwks");

    const keyPair = await createAndSaveKeys(filePath, {
      includeAlgorithm: false,
    });
    const savedKeyPair = JSON.parse(
      readFileSync(filePath, "utf8"),
    ) as typeof keyPair;

    expect(keyPair.privateKey).not.toHaveProperty("alg");
    expect(keyPair.publicKey).not.toHaveProperty("alg");
    expect(savedKeyPair.privateKey).not.toHaveProperty("alg");
    expect(savedKeyPair.publicKey).not.toHaveProperty("alg");
  });
});

describe("JWK from a federation signer without trust_chain header", () => {
  const RP_ENTITY_ID = "https://relying-party.example.org";

  async function mockEntityConfiguration() {
    const keyPair = await createKeys();
    const entityConfiguration = await new SignJWT({
      iss: RP_ENTITY_ID,
      jwks: { keys: [keyPair.publicKey] },
      sub: RP_ENTITY_ID,
    })
      .setProtectedHeader({
        alg: "ES256",
        kid: keyPair.publicKey.kid,
        typ: "entity-statement+jwt",
      })
      .sign(await importJWK(keyPair.privateKey, "ES256"));
    vi.mocked(fetchAndValidateTrustChain).mockReset();
    vi.mocked(fetchAndValidateTrustChain).mockResolvedValue([
      entityConfiguration,
    ] as Awaited<ReturnType<typeof fetchAndValidateTrustChain>>);
    return keyPair;
  }

  it.each([
    ["the plain Entity Identifier", RP_ENTITY_ID],
    ["the openid_federation client_id", `openid_federation:${RP_ENTITY_ID}`],
  ])(
    "resolves the trust chain of the Entity Identifier when iss is %s",
    async (_label, iss) => {
      const keyPair = await mockEntityConfiguration();
      const signer = {
        alg: "ES256",
        kid: keyPair.publicKey.kid,
        method: "federation",
      } as JwtSigner;

      const jwk = await jwkFromSigner(signer, { iss });

      expect(vi.mocked(fetchAndValidateTrustChain)).toHaveBeenCalledWith(
        RP_ENTITY_ID,
        expect.anything(),
      );
      expect(jwk.kid).toBe(keyPair.publicKey.kid);
    },
  );
});
