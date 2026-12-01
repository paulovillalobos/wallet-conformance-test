// -----------------------------------------------------------------------
// Helper: create a fresh popAttestation JWT (avoids 60 s TTL exhaustion)
// -----------------------------------------------------------------------

import { createClientAttestationPopJwt } from "@pagopa/io-wallet-oauth2";
import { IoWalletSdkConfig } from "@pagopa/io-wallet-utils";
import { vi } from "vitest";

import { partialCallbacks, signJwtCallback } from "@/logic";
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
