import {
  deferredSkipNote,
  deferredSuiteNotConfiguredReason,
  notificationSkipNote,
  probeOptionalIssuance,
  reissuanceSkipNote,
  reissuanceSuiteNotConfiguredReason,
} from "#/helpers/suite-preconditions";
import { describe, expect, it } from "vitest";

import { loadConfigWithHierarchy } from "@/logic/config-loader";
import {
  isNotApplicableNote,
  isNotConfiguredNote,
  readObservationCondition,
} from "@/report/check-notes";

const issuance = (overrides: Record<string, string | undefined>) => ({
  ...loadConfigWithHierarchy().issuance,
  credential_configuration_id_reissuance: undefined,
  notification_id_reissuance: undefined,
  transaction_id_deferred: undefined,
  ...overrides,
});

describe("optional issuance suites", () => {
  it("does not enable the re-issuance suite in a run without its configuration", () => {
    expect(reissuanceSuiteNotConfiguredReason(issuance({}))).toMatch(
      /notification_id_reissuance .* e issuance\.credential_configuration_id_reissuance/,
    );
    expect(
      reissuanceSuiteNotConfiguredReason(
        issuance({ notification_id_reissuance: "n-1" }),
      ),
    ).toMatch(/richiede issuance\.credential_configuration_id_reissuance/);
  });

  it("enables the re-issuance suite when both ids are set", () => {
    expect(
      reissuanceSuiteNotConfiguredReason(
        issuance({
          credential_configuration_id_reissuance: "dc_sd_jwt_mDL",
          notification_id_reissuance: "n-1",
        }),
      ),
    ).toBeUndefined();
  });

  it("enables the deferred suite only when a transaction id is set", () => {
    expect(deferredSuiteNotConfiguredReason(issuance({}))).toMatch(
      /richiede issuance\.transaction_id_deferred/,
    );
    expect(
      deferredSuiteNotConfiguredReason(
        issuance({ transaction_id_deferred: "t-1" }),
      ),
    ).toBeUndefined();
  });

  it("leaves both suites disabled with the shipped configuration", () => {
    const { issuance: shipped } = loadConfigWithHierarchy();
    expect(reissuanceSuiteNotConfiguredReason(shipped)).toBeDefined();
    expect(deferredSuiteNotConfiguredReason(shipped)).toBeDefined();
  });
});

describe("optional issuance suites a run did not configure", () => {
  const reason = "the suite needs a setting this run does not set";

  it("blocks the refresh-token checks when the Issuer issued a refresh token, naming what to set", () => {
    const note = reissuanceSkipNote(reason, {
      notificationId: "n-42",
      refreshTokenIssued: true,
    });

    expect(isNotConfiguredNote(note)).toBe(true);
    expect(note).toContain("issuance.notification_id_reissuance");
    expect(note).toContain("notification_id n-42");
  });

  it("leaves the refresh-token checks out only when the Issuer issued no refresh token", () => {
    expect(
      isNotApplicableNote(
        reissuanceSkipNote(reason, { refreshTokenIssued: false }),
      ),
    ).toBe(true);
  });

  it("blocks the deferred checks when the Issuer answered with a transaction_id", () => {
    const note = deferredSkipNote(reason, {
      refreshTokenIssued: false,
      transactionId: "t-7",
    });

    expect(isNotConfiguredNote(note)).toBe(true);
    expect(note).toContain("issuance.transaction_id_deferred = t-7");
  });

  it("leaves the deferred checks out only when the Issuer issued the credential immediately", () => {
    expect(
      isNotApplicableNote(
        deferredSkipNote(reason, { refreshTokenIssued: true }),
      ),
    ).toBe(true);
  });

  it("makes the not applicable notes depend on what the rest of the run saw", () => {
    expect(
      readObservationCondition(
        reissuanceSkipNote(reason, { refreshTokenIssued: false }),
      )?.observation,
    ).toBe("refresh_token");
    expect(
      readObservationCondition(
        deferredSkipNote(reason, { refreshTokenIssued: false }),
      )?.observation,
    ).toBe("transaction_id");
  });

  it("calls both suites not reached when the probe issuance failed", () => {
    for (const note of [
      reissuanceSkipNote(reason, undefined),
      deferredSkipNote(reason, undefined),
    ]) {
      expect(isNotApplicableNote(note)).toBe(false);
      expect(isNotConfiguredNote(note)).toBe(false);
      expect(note).toContain(reason);
    }
  });

  it("reads the refresh token, notification_id and transaction_id of the probe issuance", async () => {
    const probe = await probeOptionalIssuance({
      issuance: async () =>
        ({
          credentialResponse: {
            response: { notification_id: "n-1", transaction_id: "t-1" },
          },
          success: true,
          tokenResponse: { response: { refresh_token: "r-1" } },
        }) as never,
    });

    expect(probe).toEqual({
      notificationId: undefined,
      refreshTokenIssued: true,
      transactionId: "t-1",
    });
    await expect(
      probeOptionalIssuance({
        issuance: async () =>
          ({
            credentialResponse: {
              response: { credentials: [], notification_id: "n-2" },
            },
            success: true,
            tokenResponse: { response: {} },
          }) as never,
      }),
    ).resolves.toEqual({
      notificationId: "n-2",
      refreshTokenIssued: false,
      transactionId: undefined,
    });
  });

  it("returns no probe when the issuance failed or threw", async () => {
    await expect(
      probeOptionalIssuance({
        issuance: async () => ({ success: false }) as never,
      }),
    ).resolves.toBeUndefined();
    await expect(
      probeOptionalIssuance({
        issuance: () => Promise.reject(new Error("PAR refused")),
      }),
    ).resolves.toBeUndefined();
  });
});

describe("Notification Request checks that did not run", () => {
  it("are not applicable when the Issuer gave no notification_id", () => {
    expect(
      isNotApplicableNote(notificationSkipNote({ saveCredential: false })),
    ).toBe(true);
  });

  it("are not configured when save_credential kept the tool from notifying", () => {
    const note = notificationSkipNote({
      notificationId: "n-1",
      saveCredential: true,
    });
    expect(isNotConfiguredNote(note)).toBe(true);
    expect(note).toContain("issuance.save_credential = false");
  });

  it("are not reached for a deferred credential or a notification_id without notification_endpoint", () => {
    for (const note of [
      notificationSkipNote({ saveCredential: false, transactionId: "t-1" }),
      notificationSkipNote({ notificationId: "n-1", saveCredential: false }),
    ]) {
      expect(isNotApplicableNote(note)).toBe(false);
      expect(isNotConfiguredNote(note)).toBe(false);
    }
  });
});
