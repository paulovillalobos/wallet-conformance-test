// -----------------------------------------------------------------------
// Helper: create a fresh popAttestation JWT (avoids 60 s TTL exhaustion)
// -----------------------------------------------------------------------

import { createClientAttestationPopJwt } from "@pagopa/io-wallet-oauth2";
import { fetchAndValidateTrustChain } from "@pagopa/io-wallet-oid-federation";
import { type Fetch, IoWalletSdkConfig } from "@pagopa/io-wallet-utils";
import {
  calculateJwkThumbprint,
  decodeJwt,
  decodeProtectedHeader,
  type JWK,
} from "jose";
import { vi } from "vitest";

import {
  partialCallbacks,
  partialCallbacksWithTrustAnchorUrls,
  signJwtCallback,
} from "@/logic";
import { AttestationResponse } from "@/types";

export async function createFreshPop(options: {
  authorizationServer: string;
  ioWalletSdkConfig: IoWalletSdkConfig;
  walletAttestationResponse: AttestationResponse;
}): Promise<string> {
  return createClientAttestationPopJwt({
    authorizationServer: options.authorizationServer,
    callbacks: {
      ...partialCallbacks,
      signJwt: signJwtCallback([
        options.walletAttestationResponse.unitKey.privateKey,
      ]),
    },
    clientAttestation: options.walletAttestationResponse.attestation,
    config: options.ioWalletSdkConfig,
  });
}

// -----------------------------------------------------------------------
// Helper: the Subordinate Statement of a validated Trust Chain (CI_004)
// -----------------------------------------------------------------------

/**
 * Builds and validates the Trust Chain of `entityId` up to one of the
 * configured Trust Anchors and returns its first link: the Subordinate
 * Statement about `entityId` issued by its immediate superior.
 *
 * fetchAndValidateTrustChain (@pagopa/io-wallet-oid-federation, the same call
 * the tool uses to resolve federation keys) verifies every Entity
 * Configuration with its own jwks, reads each superior's
 * federation_fetch_endpoint from its Entity Configuration (OpenID Federation
 * 1.0 §8.1; IT-Wallet FA_016), verifies each Subordinate Statement with the
 * key its own superior declares, and requires the chain to end at a
 * configured Trust Anchor. The statement about `entityId` is then checked
 * again here (findSubordinateStatementProblems), so that CI_004 states its
 * own requirement: the Entity Configuration signing key "MUST be provided in
 * the Entity Configuration and within the Subordinate Statement issued by a
 * immediate superior" (IT-Wallet 1.4.7 trust-infrastructure.rst).
 *
 * The Trust Anchor itself is identified by its configured Entity Identifier
 * (trust.federation_trust_anchors) and fetched over the configured network
 * client; its Entity Configuration is verified with its own jwks.
 *
 * @param entityId - Entity Identifier of the entity under test
 * @param options.fetch - fetch implementation (use `fetchWithConfig(config.network)`)
 * @param options.trustAnchorUrls - trust.federation_trust_anchors
 */
export async function fetchTrustedSubordinateStatement(
  entityId: string,
  options: {
    fetch: Fetch;
    trustAnchorUrls: [string, ...string[]];
  },
): Promise<{ entityConfiguration: string; subordinateStatement: string }> {
  const [entityConfiguration, subordinateStatement] =
    await fetchAndValidateTrustChain(entityId, {
      callbacks: {
        ...partialCallbacksWithTrustAnchorUrls(options.trustAnchorUrls),
        fetch: options.fetch,
      },
      trustAnchorUrls: options.trustAnchorUrls,
    });
  if (!entityConfiguration || !subordinateStatement) {
    throw new Error(
      `The Trust Chain of ${entityId} has no Subordinate Statement: ${entityId} is itself a configured Trust Anchor`,
    );
  }

  const problems = await findSubordinateStatementProblems(
    entityId,
    entityConfiguration,
    subordinateStatement,
  );
  if (problems.length > 0) {
    throw new Error(problems.join("; "));
  }
  return { entityConfiguration, subordinateStatement };
}

/**
 * Checks the Subordinate Statement about `entityId` against its Entity
 * Configuration: it is about the entity (sub), issued by one of its immediate
 * superiors (iss in authority_hints), and its jwks carries the key that signed
 * the Entity Configuration (same kid and JWK thumbprint).
 *
 * @returns The problems found; empty when the statement binds the entity's key
 */
export async function findSubordinateStatementProblems(
  entityId: string,
  entityConfiguration: string,
  subordinateStatement: string,
): Promise<string[]> {
  const entity = decodeJwt(entityConfiguration) as {
    authority_hints?: string[];
    jwks?: { keys?: JWK[] };
  };
  const statement = decodeJwt(subordinateStatement) as {
    iss?: string;
    jwks?: { keys?: JWK[] };
    sub?: string;
  };
  const problems: string[] = [];

  if (statement.sub !== entityId) {
    problems.push(
      `Subordinate Statement sub ${String(statement.sub)} is not ${entityId}`,
    );
  }
  if (
    !statement.iss ||
    !(entity.authority_hints ?? []).includes(statement.iss)
  ) {
    problems.push(
      `Subordinate Statement iss ${String(statement.iss)} is not an immediate superior of ${entityId} (authority_hints)`,
    );
  }

  const { kid } = decodeProtectedHeader(entityConfiguration);
  const signingKey = entity.jwks?.keys?.find((key) => key.kid === kid);
  const boundKey = statement.jwks?.keys?.find((key) => key.kid === kid);
  if (!signingKey) {
    problems.push(
      `the Entity Configuration of ${entityId} does not publish its signing key ${String(kid)}`,
    );
  } else if (
    !boundKey ||
    (await calculateJwkThumbprint(boundKey)) !==
      (await calculateJwkThumbprint(signingKey))
  ) {
    problems.push(
      `Subordinate Statement jwks does not contain the Entity Configuration signing key ${String(kid)}`,
    );
  }
  return problems;
}

// -----------------------------------------------------------------------
// Helper: move the clock for iat / exp tests
// -----------------------------------------------------------------------

/**
 * Moves the clock by `offsetMs` so the SDK signs JWTs with a shifted iat /
 * exp. Only Date is faked: faking every timer would also stop the timers the
 * HTTP client needs (e.g. `AbortSignal.timeout`), and the request would hang
 * until the test times out. Restore with `vi.useRealTimers()`.
 *
 * @param offsetMs - Milliseconds to add to the current time (negative to go back)
 */
export function shiftClock(offsetMs: number): void {
  vi.useFakeTimers({ now: Date.now() + offsetMs, toFake: ["Date"] });
}
