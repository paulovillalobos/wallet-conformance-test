import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { openDb } from "@/report/db";
import {
  issuanceObservations,
  recordSessionDeclaredFormat,
  recordSessionOfferedConfigurations,
  recordSessionTarget,
  resolveEntityNameFromEntityConfiguration,
} from "@/report/session-runtime";
import { createSession, getSession } from "@/report/session-store";

const state = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }));

vi.mock("@/report/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/report/db")>();
  return {
    ...original,
    openDb: () => {
      state.db ??= original.openDb(":memory:");
      state.db.close = () => undefined;
      return state.db;
    },
  };
});

describe("resolveEntityNameFromEntityConfiguration", () => {
  it("prefers the credential issuer display name for issuance", () => {
    expect(
      resolveEntityNameFromEntityConfiguration("issuance", {
        iss: "issuer.example",
        metadata: {
          federation_entity: {
            organization_name: "Federation fallback",
          },
          openid_credential_issuer: {
            display: [{ name: "Issuer display" }],
          },
        },
        sub: "subject.example",
      }),
    ).toBe("Issuer display");
  });

  it("falls back to the first non-empty presentation candidate", () => {
    expect(
      resolveEntityNameFromEntityConfiguration("presentation", {
        iss: "verifier.example",
        metadata: {
          federation_entity: {
            organization_name: "Verifier org",
          },
          openid_credential_verifier: {
            client_name: "   ",
          },
        },
        sub: "subject.example",
      }),
    ).toBe("Verifier org");
  });

  it("returns undefined for invalid claims", () => {
    expect(
      resolveEntityNameFromEntityConfiguration("issuance", null),
    ).toBeUndefined();
  });
});

describe("issuanceObservations", () => {
  it("reads a refresh token and a transaction_id", () => {
    expect(
      issuanceObservations({ tokenResponse: { refresh_token: "r-1" } }),
    ).toEqual(["refresh_token"]);
    expect(
      issuanceObservations({ credentialResponse: { transaction_id: "t-1" } }),
    ).toEqual(["transaction_id"]);
    expect(
      issuanceObservations({
        credentialResponse: { credentials: [] },
        tokenResponse: { access_token: "a" },
      }),
    ).toEqual([]);
  });
});

describe("recordSessionTarget", () => {
  it("records the Relying Party client_id with the open presentation run", () => {
    const db = openDb(":memory:");
    createSession(db, {
      entityName: "-",
      id: "p-1",
      phase: "presentation",
      startedAt: "2026-12-02T00:00:00.000Z",
      status: "OPEN",
    });

    recordSessionTarget("presentation", "openid_federation:https://rp.example");

    expect(getSession(db, "p-1")?.target).toBe(
      "openid_federation:https://rp.example",
    );
  });
});

describe("recordSessionOfferedConfigurations", () => {
  it("records the configurations the Issuer offers with the open issuance run", () => {
    const db = openDb(":memory:");
    createSession(db, {
      entityName: "-",
      id: "i-1",
      phase: "issuance",
      startedAt: "2026-12-02T00:00:00.000Z",
      status: "OPEN",
    });

    recordSessionOfferedConfigurations(["dc_sd_jwt_mDL", "mso_mdoc_mDL"]);

    expect(getSession(db, "i-1")?.offeredConfigurationIds).toEqual([
      "dc_sd_jwt_mDL",
      "mso_mdoc_mDL",
    ]);
  });
});

describe("recordSessionDeclaredFormat", () => {
  it("keeps the format a configuration declared first in the open issuance run", () => {
    const db = openDb(":memory:");
    createSession(db, {
      entityName: "-",
      id: "i-formats",
      phase: "issuance",
      startedAt: "2026-12-03T00:00:00.000Z",
      status: "OPEN",
    });

    expect(recordSessionDeclaredFormat("mdl", "mso_mdoc")).toBe("mso_mdoc");
    expect(recordSessionDeclaredFormat("mdl", "dc+sd-jwt")).toBe("mso_mdoc");
    expect(recordSessionDeclaredFormat("pid", "dc+sd-jwt")).toBe("dc+sd-jwt");
    expect(recordSessionDeclaredFormat("pid", undefined)).toBeUndefined();
  });
});
