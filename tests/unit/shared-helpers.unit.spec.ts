import {
  fetchTrustedSubordinateStatement,
  findSubordinateStatementProblems,
  shiftClock,
} from "#/helpers";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

const TEN_MINUTES = 10 * 60 * 1000;

describe("shiftClock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves Date.now() by the given offset", () => {
    const before = Date.now();

    shiftClock(TEN_MINUTES);
    expect(Date.now() - before).toBeGreaterThanOrEqual(TEN_MINUTES);

    shiftClock(-2 * TEN_MINUTES);
    expect(before - Date.now()).toBeGreaterThanOrEqual(TEN_MINUTES - 1000);
  });

  it("leaves timers real, so HTTP timeouts and waits still fire", async () => {
    shiftClock(TEN_MINUTES);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const signal = AbortSignal.timeout(5);
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );

    expect(signal.aborted).toBe(true);
  }, 2000);
});

const TA = "https://trust-anchor.example.org";
const ISSUER = "https://issuer.example.org";
const FETCH_ENDPOINT = `${TA}/fetch`;

interface Key {
  privateKey: CryptoKey;
  publicJwk: JWK;
}

/** A Trust Anchor with one subordinate, the issuer; parts can be swapped. */
async function federation(
  overrides: {
    statementClaims?: Record<string, unknown>;
    statementKey?: Key;
    taEntityConfiguration?: string;
  } = {},
) {
  const taKey = await newKey("ta-key");
  const issuerKey = await newKey("issuer-key");
  const taEntityConfiguration =
    overrides.taEntityConfiguration ??
    (await sign(
      {
        iss: TA,
        jwks: { keys: [taKey.publicJwk] },
        metadata: {
          federation_entity: { federation_fetch_endpoint: FETCH_ENDPOINT },
        },
        sub: TA,
      },
      taKey,
    ));
  const issuerEntityConfiguration = await sign(
    {
      authority_hints: [TA],
      iss: ISSUER,
      jwks: { keys: [issuerKey.publicJwk] },
      sub: ISSUER,
    },
    issuerKey,
  );
  const subordinateStatement = await sign(
    {
      iss: TA,
      jwks: { keys: [issuerKey.publicJwk] },
      sub: ISSUER,
      ...overrides.statementClaims,
    },
    overrides.statementKey ?? taKey,
  );
  const documents: Record<string, string> = {
    [`${FETCH_ENDPOINT}?sub=${encodeURIComponent(ISSUER)}`]:
      subordinateStatement,
    [`${ISSUER}/.well-known/openid-federation`]: issuerEntityConfiguration,
    [`${TA}/.well-known/openid-federation`]: taEntityConfiguration,
  };
  const fetch = vi.fn(async (input: Request | string | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = documents[url];
    return body === undefined
      ? new Response("not found", { status: 404 })
      : new Response(body, {
          headers: { "content-type": "application/entity-statement+jwt" },
        });
  });
  return {
    fetch,
    issuerEntityConfiguration,
    issuerKey,
    subordinateStatement,
  };
}

async function newKey(kid: string): Promise<Key> {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  return { privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid } };
}

function sign(claims: Record<string, unknown>, key: Key) {
  return new SignJWT(claims)
    .setProtectedHeader({
      alg: "ES256",
      kid: String(key.publicJwk.kid),
      typ: "entity-statement+jwt",
    })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key.privateKey);
}

describe("fetchTrustedSubordinateStatement (CI_004)", () => {
  it("returns the Subordinate Statement of a Trust Chain that ends at the configured Trust Anchor", async () => {
    const { fetch, subordinateStatement } = await federation();

    const result = await fetchTrustedSubordinateStatement(ISSUER, {
      fetch,
      trustAnchorUrls: [TA],
    });

    expect(result.subordinateStatement).toBe(subordinateStatement);
    expect(fetch).toHaveBeenCalledWith(
      `${FETCH_ENDPOINT}?sub=${encodeURIComponent(ISSUER)}`,
      expect.anything(),
    );
  });

  it("refuses a Subordinate Statement not signed by the superior's key", async () => {
    const { fetch } = await federation({
      statementKey: await newKey("ta-key"),
    });

    await expect(
      fetchTrustedSubordinateStatement(ISSUER, {
        fetch,
        trustAnchorUrls: [TA],
      }),
    ).rejects.toThrow("Error verifying signature for subordinate statement");
  });

  it("refuses a Subordinate Statement whose jwks lacks the issuer's signing key", async () => {
    const { fetch } = await federation({
      statementClaims: {
        jwks: { keys: [(await newKey("issuer-key")).publicJwk] },
      },
    });

    await expect(
      fetchTrustedSubordinateStatement(ISSUER, {
        fetch,
        trustAnchorUrls: [TA],
      }),
    ).rejects.toThrow("has mismatched key material");
  });

  it("refuses a chain whose superior is not a configured Trust Anchor", async () => {
    const { fetch } = await federation();

    await expect(
      fetchTrustedSubordinateStatement(ISSUER, {
        fetch,
        trustAnchorUrls: ["https://other-anchor.example.org"],
      }),
    ).rejects.toThrow("no path to a trusted anchor");
  });

  it("refuses a superior whose Entity Configuration does not verify with its own jwks", async () => {
    const forgedKey = await newKey("ta-key");
    const { fetch } = await federation({
      taEntityConfiguration: await sign(
        {
          iss: TA,
          jwks: { keys: [(await newKey("ta-key")).publicJwk] },
          metadata: {
            federation_entity: { federation_fetch_endpoint: FETCH_ENDPOINT },
          },
          sub: TA,
        },
        forgedKey,
      ),
    });

    await expect(
      fetchTrustedSubordinateStatement(ISSUER, {
        fetch,
        trustAnchorUrls: [TA],
      }),
    ).rejects.toThrow("Jwt verification failed for entity configuration");
  });

  describe("findSubordinateStatementProblems", () => {
    it("finds none for a statement about the issuer from its superior with its key", async () => {
      const { issuerEntityConfiguration, subordinateStatement } =
        await federation();

      await expect(
        findSubordinateStatementProblems(
          ISSUER,
          issuerEntityConfiguration,
          subordinateStatement,
        ),
      ).resolves.toEqual([]);
    });

    it("reports a wrong sub, an iss outside authority_hints and a missing signing key", async () => {
      const otherKey = await newKey("issuer-key");
      const { issuerEntityConfiguration, subordinateStatement } =
        await federation({
          statementClaims: {
            iss: "https://not-a-superior.example.org",
            jwks: { keys: [otherKey.publicJwk] },
            sub: "https://someone-else.example.org",
          },
        });

      const problems = await findSubordinateStatementProblems(
        ISSUER,
        issuerEntityConfiguration,
        subordinateStatement,
      );

      expect(problems).toEqual([
        expect.stringContaining("sub https://someone-else.example.org"),
        expect.stringContaining("is not an immediate superior"),
        expect.stringContaining(
          "does not contain the Entity Configuration signing key",
        ),
      ]);
    });
  });
});
