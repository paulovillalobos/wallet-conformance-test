import {
  assertParErrorResponse,
  createUntrustedProviderAttestationResponse,
  requestUriLifetimeMs,
  UNTRUSTED_CLIENT_ATTESTATION,
  UNTRUSTED_WALLET_PROVIDER_URL,
} from "#/helpers/par-validation-helpers";
import {
  ItWalletSpecsVersion,
  UnexpectedStatusCodeError,
} from "@pagopa/io-wallet-utils";
import * as x509 from "@peculiar/x509";
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";

import {
  buildJwksPath,
  createKeys,
  loadConfigWithHierarchy,
  loadJwks,
} from "@/logic";
import { resolveWalletProviderEntityIdentifier } from "@/logic/wallet-provider-url";

describe("requestUriLifetimeMs", () => {
  it("converts the PAR expires_in from seconds to milliseconds", () => {
    expect(requestUriLifetimeMs(60)).toBe(60_000);
    expect(requestUriLifetimeMs(90)).toBe(90_000);
  });

  it("assumes 60 seconds when the PAR response has no expires_in", () => {
    expect(requestUriLifetimeMs(undefined)).toBe(60_000);
  });
});

describe("createUntrustedProviderAttestationResponse", () => {
  const config = loadConfigWithHierarchy();
  const wallet = {
    ...config.wallet,
    wallet_version: ItWalletSpecsVersion.V1_4,
  };

  const configuredTrustAnchorKeys = () =>
    Promise.all(
      ["trust_anchor", buildJwksPath("trust_anchor")].map((file) =>
        loadJwks(config.trust.federation_trust_anchors_jwks_path, file),
      ),
    );

  it("builds an attestation whose x5c and trust_chain do not lead to the configured Trust Anchor", async () => {
    const unitKey = await createKeys();
    const { attestation } = await createUntrustedProviderAttestationResponse(
      { trust: config.trust, trustAnchor: config.trust_anchor, wallet },
      unitKey,
      { walletProviderBaseUrl: UNTRUSTED_WALLET_PROVIDER_URL },
    );
    const header = decodeProtectedHeader(attestation);
    const payload = decodeJwt(attestation);

    expect(payload.iss).toBe(UNTRUSTED_WALLET_PROVIDER_URL);
    expect((payload.cnf as { jwk: unknown }).jwk).toStrictEqual(
      unitKey.publicKey,
    );

    const x5c = header.x5c ?? [];
    expect(x5c).toHaveLength(2);
    const intermediate = new x509.X509Certificate(
      Buffer.from(x5c[1] ?? "", "base64"),
    );
    const trustChain = header.trust_chain as string[];
    expect(trustChain).toHaveLength(2);

    for (const { publicKey } of await configuredTrustAnchorKeys()) {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        publicKey,
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["verify"],
      );
      await expect(
        intermediate.verify({
          publicKey: cryptoKey,
          signatureOnly: true,
        }),
      ).resolves.toBe(false);
      await expect(
        jwtVerify(trustChain[1] ?? "", await importJWK(publicKey, "ES256")),
      ).rejects.toThrow();
    }
  });

  it("signs in the configured Wallet Provider's name with a fresh key, behind a chain consistent with it (CI_035)", async () => {
    const options = {
      trust: config.trust,
      trustAnchor: config.trust_anchor,
      wallet,
    };
    const signingKeyOf = async (attestation: string) => {
      const header = decodeProtectedHeader(attestation);
      const [leaf, intermediate] = (header.x5c ?? []).map(
        (der) => new x509.X509Certificate(Buffer.from(der, "base64")),
      );
      if (!leaf || !intermediate) throw new Error("x5c must hold two certs");
      await expect(
        leaf.verify({ publicKey: intermediate, signatureOnly: true }),
      ).resolves.toBe(true);
      return crypto.subtle.exportKey("jwk", await leaf.publicKey.export());
    };

    const { attestation } = await createUntrustedProviderAttestationResponse(
      options,
      await createKeys(),
    );
    expect(decodeJwt(attestation).iss).toBe(
      resolveWalletProviderEntityIdentifier(wallet),
    );
    const signingKey = await signingKeyOf(attestation);
    const verifyKey = await importJWK(
      { crv: signingKey.crv, kty: "EC", x: signingKey.x, y: signingKey.y },
      "ES256",
    );
    await expect(jwtVerify(attestation, verifyKey)).resolves.toBeDefined();

    const [entityConfiguration, subordinateStatement] = decodeProtectedHeader(
      attestation,
    ).trust_chain as string[];
    await expect(
      jwtVerify(entityConfiguration ?? "", verifyKey),
    ).resolves.toBeDefined();
    const { jwks } = decodeJwt(subordinateStatement ?? "") as {
      jwks: { keys: { x?: string }[] };
    };
    expect(jwks.keys.map((key) => key.x)).toContain(signingKey.x);
    for (const { publicKey } of await configuredTrustAnchorKeys()) {
      await expect(
        jwtVerify(
          subordinateStatement ?? "",
          await importJWK(publicKey, "ES256"),
        ),
      ).rejects.toThrow();
    }

    const second = await createUntrustedProviderAttestationResponse(
      options,
      await createKeys(),
    );
    expect((await signingKeyOf(second.attestation)).x).not.toBe(signingKey.x);
  });
});

describe("UNTRUSTED_CLIENT_ATTESTATION", () => {
  const refused = (statusCode: number, error: string) => ({
    error: new UnexpectedStatusCodeError({
      message: "Http request failed",
      reason: { error },
      statusCode,
    }),
    success: false,
  });

  it("accepts 401 invalid_client and 400 or 401 invalid_client_attestation", () => {
    for (const [status, error] of [
      [401, "invalid_client"],
      [400, "invalid_client_attestation"],
      [401, "invalid_client_attestation"],
    ] as const) {
      expect(() =>
        assertParErrorResponse(
          refused(status, error),
          UNTRUSTED_CLIENT_ATTESTATION,
        ),
      ).not.toThrow();
    }
  });

  it("refuses other answers", () => {
    for (const [status, error] of [
      [400, "invalid_client"],
      [400, "invalid_request"],
      [403, "invalid_client_attestation"],
    ] as const) {
      expect(() =>
        assertParErrorResponse(
          refused(status, error),
          UNTRUSTED_CLIENT_ATTESTATION,
        ),
      ).toThrow(`HTTP ${status} ${error}`);
    }
  });
});
