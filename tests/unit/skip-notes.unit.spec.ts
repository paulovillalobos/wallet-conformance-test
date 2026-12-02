import {
  credentialOfferNotConfigured,
  credentialOfferSkip,
  credentialOfferUnsupported,
} from "#/helpers/skip-notes";
import { describe, expect, it } from "vitest";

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
