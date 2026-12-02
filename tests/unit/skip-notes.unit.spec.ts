import {
  credentialOfferNotConfigured,
  credentialOfferSkip,
  credentialOfferUnsupported,
  deferredCredentialNote,
  skipWhenDeferred,
} from "#/helpers/skip-notes";
import { describe, expect, it, vi } from "vitest";

import type { CredentialRequestExecuteResponse } from "@/step/issuance";

import { isNotApplicableNote, isNotConfiguredNote } from "@/report/check-notes";

describe("credentialOfferSkip", () => {
  it("runs the Credential Offer checks when an offer is configured", () => {
    expect(
      credentialOfferSkip({ credential_offer_uri: "https://offer.example" })
        .skip,
    ).toBe(false);
  });

  it("makes them NOT_APPLICABLE when the operator states the Issuer has no offer", () => {
    const options = credentialOfferSkip({ credential_offer: "unsupported" });

    expect(options.skip).toBe(true);
    expect(options.meta).toEqual({ skipNote: credentialOfferUnsupported });
    expect(isNotApplicableNote(credentialOfferUnsupported)).toBe(true);
  });

  it("keeps them NOT_CONFIGURED when nothing is set", () => {
    const options = credentialOfferSkip({});

    expect(options.meta).toEqual({ skipNote: credentialOfferNotConfigured });
    expect(isNotConfiguredNote(credentialOfferNotConfigured)).toBe(true);
  });
});

describe("skipWhenDeferred", () => {
  it("skips a credential check, as not reached, when the Credential Response has a transaction_id", () => {
    const skip = vi.fn();
    skipWhenDeferred(
      {
        interval: 5,
        transaction_id: "tx-1",
      } as unknown as CredentialRequestExecuteResponse,
      skip,
    );

    expect(skip).toHaveBeenCalledWith(deferredCredentialNote("tx-1"));
    expect(deferredCredentialNote("tx-1")).toMatch(
      /^non raggiunto: .*transaction_id \(tx-1, emissione differita\)/,
    );
    expect(isNotApplicableNote(deferredCredentialNote("tx-1"))).toBe(false);
    expect(isNotConfiguredNote(deferredCredentialNote("tx-1"))).toBe(false);
  });

  it("lets the check run when the Credential Response carries credentials", () => {
    const skip = vi.fn();
    skipWhenDeferred(
      {
        credentials: [{ credential: "eyJ.x.y~" }],
      } as unknown as CredentialRequestExecuteResponse,
      skip,
    );
    skipWhenDeferred(undefined, skip);

    expect(skip).not.toHaveBeenCalled();
  });
});
