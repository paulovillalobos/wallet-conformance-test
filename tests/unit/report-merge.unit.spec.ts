import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConformanceCheck, ConformanceSession } from "@/report/types";

import { reportCreate } from "@/report/commands/report-create";
import { mergePresentationSessions } from "@/report/merge";
import {
  appendCheck,
  closeSession,
  createSession,
} from "@/report/session-store";
import { renderHtml } from "@/report/template";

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

const RP = "openid_federation:https://rp.example.org";

function check(
  requirementId: string,
  result: ConformanceCheck["result"],
): ConformanceCheck {
  return {
    description: `${requirementId} description`,
    phase: "presentation",
    requirementId,
    result,
    timestamp: "2026-12-02T00:00:00.000Z",
  };
}

// A run of one flow: the checks of the other flow only are NOT_CONFIGURED.
function run(
  flowType: "cross-device" | "same-device",
  overrides: Partial<ConformanceSession> = {},
  extra: ConformanceCheck[] = [],
): ConformanceSession {
  const sameDevice = flowType === "same-device";
  return {
    checks: [
      check("RPR-01", sameDevice ? "PASS" : "NOT_CONFIGURED"),
      check("RPR-12", "PASS"),
      check("RPR-81", sameDevice ? "NOT_APPLICABLE" : "PASS"),
      check("RPR-84a", sameDevice ? "PASS" : "NOT_CONFIGURED"),
      check("RPR-84b", sameDevice ? "NOT_CONFIGURED" : "PASS"),
      ...extra,
    ],
    entityName: "RP under test",
    flowType,
    id: `${flowType}-run`,
    phase: "presentation",
    startedAt: sameDevice
      ? "2026-12-02T10:00:00.000Z"
      : "2026-12-02T11:00:00.000Z",
    status: "INCOMPLETE",
    target: RP,
    toolVersion: "1.2.2",
    walletVersion: "V1_4",
    ...overrides,
  };
}

const resultOf = (session: ConformanceSession, id: string) =>
  session.checks.find((c) => c.requirementId === id)?.result;

describe("mergePresentationSessions", () => {
  it("takes each one-flow check from the run of its flow and completes RPR-84", () => {
    const merged = mergePresentationSessions(
      run("same-device"),
      run("cross-device"),
    );

    expect(resultOf(merged, "RPR-01")).toBe("PASS");
    expect(resultOf(merged, "RPR-84a")).toBe("PASS");
    expect(resultOf(merged, "RPR-84b")).toBe("PASS");
    expect(resultOf(merged, "RPR-81")).toBe("PASS");
    expect(merged.checks).toHaveLength(5);
    expect(merged.mergedFrom).toEqual([
      "same-device-run (same-device)",
      "cross-device-run (cross-device)",
    ]);
    expect(merged.status).toBe("PASSED");
  });

  it("does not depend on the order of the two runs", () => {
    expect(
      mergePresentationSessions(run("cross-device"), run("same-device")).status,
    ).toBe("PASSED");
  });

  it("judges the combined checks: a check either run left out keeps it incomplete", () => {
    const merged = mergePresentationSessions(
      run("same-device", {}, [check("RPR-40", "NOT_REACHED")]),
      run("cross-device", {}, [check("RPR-40", "PASS")]),
    );

    expect(resultOf(merged, "RPR-40")).toBe("NOT_REACHED");
    expect(merged.status).toBe("INCOMPLETE");
  });

  it("fails a check either flow failed", () => {
    const merged = mergePresentationSessions(
      run("same-device"),
      run("cross-device", {}, [check("RPR-12", "FAIL")]),
    );

    expect(resultOf(merged, "RPR-12")).toBe("FAIL");
    expect(merged.status).toBe("FAILED");
  });

  it("keeps a FAIL the other run recorded for a one-flow check", () => {
    const merged = mergePresentationSessions(
      run("same-device"),
      run("cross-device", {
        checks: run("cross-device").checks.map((c) =>
          c.requirementId === "RPR-01" ? check("RPR-01", "FAIL") : c,
        ),
      }),
    );

    expect(resultOf(merged, "RPR-01")).toBe("FAIL");
    expect(merged.status).toBe("FAILED");
  });

  it("keeps a one-flow check NOT_CONFIGURED when the run of its flow did not run it", () => {
    const merged = mergePresentationSessions(
      run("same-device", {
        checks: run("same-device").checks.map((c) =>
          c.requirementId === "RPR-84a" ? check("RPR-84a", "NOT_REACHED") : c,
        ),
      }),
      run("cross-device"),
    );

    expect(resultOf(merged, "RPR-84a")).toBe("NOT_REACHED");
    expect(merged.status).toBe("INCOMPLETE");
  });

  it("keeps a run's partial selection", () => {
    const merged = mergePresentationSessions(
      run("same-device", { selection: "filtro sui nomi dei test (-t /RPR/)" }),
      run("cross-device"),
    );

    expect(merged.selection).toContain("same-device: filtro sui nomi");
    expect(merged.status).toBe("INCOMPLETE");
  });

  it("refuses runs of different Relying Parties", () => {
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { target: "https://other-rp.example.org" }),
      ),
    ).toThrow("different Relying Parties");
  });

  it("refuses two runs of the same flow, issuance runs and unfinished or older runs", () => {
    expect(() =>
      mergePresentationSessions(run("same-device"), run("same-device")),
    ).toThrow("Both runs tested the same-device flow");
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { phase: "issuance" }),
      ),
    ).toThrow("only presentation runs");
    expect(() =>
      mergePresentationSessions(
        run("same-device", { status: "OPEN" }),
        run("cross-device"),
      ),
    ).toThrow("did not finish");
    expect(() =>
      mergePresentationSessions(
        run("same-device", { target: undefined }),
        run("cross-device"),
      ),
    ).toThrow("did not record its flow type, Relying Party");
    expect(() =>
      mergePresentationSessions(
        run("same-device", { toolVersion: undefined }),
        run("cross-device"),
      ),
    ).toThrow("wallet version or tool version");
  });

  it("refuses runs of different IT-Wallet or tool versions", () => {
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { walletVersion: "V1_3" }),
      ),
    ).toThrow("different IT-Wallet versions (V1_4 and V1_3)");
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { toolVersion: "1.2.3" }),
      ),
    ).toThrow("different versions of the tool");
  });

  it("renders the combined run as complete and names both runs", () => {
    const html = renderHtml(
      mergePresentationSessions(run("same-device"), run("cross-device")),
      undefined,
      "executive",
    );

    expect(html).toContain("Conformità Completa");
    expect(html).toContain("same-device-run (same-device)");
    // the IT-Wallet version the runs recorded, not the current configuration
    expect(html).toContain("Regole Tecniche V1.4");
    expect(html).not.toContain("Flusso Same Device non valutato");
  });
});

describe("wct report create --with", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  function store(session: ConformanceSession) {
    const db = state.db as DatabaseSync;
    createSession(db, { ...session, status: "OPEN" });
    for (const c of session.checks) appendCheck(db, session.id, c);
    closeSession(db, session.id, "INCOMPLETE", "2026-12-02T12:00:00.000Z");
    db.prepare("UPDATE sessions SET target = ? WHERE id = ?").run(
      session.target ?? null,
      session.id,
    );
  }

  it("refuses to combine runs of different Relying Parties, with the reason", async () => {
    const { openDb } = await import("@/report/db");
    openDb(":memory:");
    store(run("same-device", { id: "sd-1" }));
    store(run("cross-device", { id: "cd-1", target: "https://other.example" }));
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await reportCreate("sd-1", "html", "both", "cd-1");

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("different Relying Parties"),
    );
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
