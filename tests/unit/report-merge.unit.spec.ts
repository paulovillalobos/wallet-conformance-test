import type { DatabaseSync } from "node:sqlite";

import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConformanceCheck, ConformanceSession } from "@/report/types";

import { reportCreate } from "@/report/commands/report-create";
import { mergePresentationSessions, singleFlowChecks } from "@/report/merge";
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
    trustAnchorVerify: true,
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
    ).toThrow("tool version or trust_anchor.verify");
    expect(() =>
      mergePresentationSessions(
        run("same-device", { trustAnchorVerify: undefined }),
        run("cross-device"),
      ),
    ).toThrow("tool version or trust_anchor.verify");
  });

  it("refuses runs with different trust_anchor.verify or organizations", () => {
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { trustAnchorVerify: false }),
      ),
    ).toThrow("different trust_anchor.verify settings (true and false)");
    expect(() =>
      mergePresentationSessions(
        run("same-device", { organizationName: "Ente A" }),
        run("cross-device", { organizationName: "Ente B" }),
      ),
    ).toThrow("different organizations or solutions");
    expect(() =>
      mergePresentationSessions(
        run("same-device"),
        run("cross-device", { entityName: "Another RP" }),
      ),
    ).toThrow("different organizations or solutions");
    expect(
      mergePresentationSessions(
        run("same-device", { entityName: "-" }),
        run("cross-device"),
      ).checks.length,
    ).toBeGreaterThan(0);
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
    expect(html).toContain("Regole Tecniche 1.4");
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

describe("single-flow checks", () => {
  const PRESENTATION_SPECS = "tests/conformance/presentation";
  // Skip conditions of one flow: a test that skips outside the Same Device
  // Flow, or inside it.
  const SAME_DEVICE_ONLY = [
    /if \(\s*!isSameDeviceFlow\s*\)/,
    /flow_type !== "same-device"/,
    /skipWhen\(\s*!isSameDeviceFlow\b/,
  ];
  const CROSS_DEVICE_ONLY = [
    /if \(\s*isSameDeviceFlow\s*\)/,
    /flow_type !== "cross-device"/,
    /skipWhen\(\s*isSameDeviceFlow\b/,
  ];

  // Index past the end of the string, template or regex literal at `start`.
  function skipLiteral(source: string, start: number): number {
    const quote = source[start];
    let inClass = false;
    for (let i = start + 1; i < source.length; i++) {
      const c = source[i];
      if (c === "\\") i++;
      else if (quote === "`" && c === "$" && source[i + 1] === "{") {
        i = closingIndex(source, i + 1);
      } else if (quote === "/" && c === "[") inClass = true;
      else if (quote === "/" && c === "]") inClass = false;
      else if (c === quote && !inClass) return i + 1;
    }
    return source.length;
  }

  // Index of the bracket that closes the one at `open`.
  function closingIndex(source: string, open: number): number {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      const c = source[i] ?? "";
      const next = source[i + 1];
      if (c === "/" && next === "/") {
        i = source.indexOf("\n", i);
        if (i < 0) break;
      } else if (c === "/" && next === "*") {
        i = source.indexOf("*/", i) + 1;
      } else if (
        "\"'`".includes(c) ||
        (c === "/" && /[(,=:[!&|?{};]\s*$/.test(source.slice(open, i)))
      ) {
        i = skipLiteral(source, i) - 1;
      } else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && --depth === 0) return i;
    }
    return source.length;
  }

  // Each call of `pattern` (ending at its "(") with the text of the call.
  function calls(source: string, pattern: RegExp) {
    return [...source.matchAll(pattern)].map((match) => {
      const open = match.index + match[0].indexOf("(");
      return {
        end: closingIndex(source, open),
        match,
        start: match.index,
        text: source.slice(match.index, closingIndex(source, open) + 1),
      };
    });
  }

  // The flow guards of one spec file, in a test's own options or body, in a
  // helper it calls (a function whose body has a guard, found to a fixed
  // point), in a beforeEach of an enclosing describe, or in the options of
  // an enclosing describe.
  function guardedTests(source: string) {
    const guards = {
      crossDevice: [...CROSS_DEVICE_ONLY],
      sameDevice: [...SAME_DEVICE_ONLY],
    };
    const helpers = calls(
      source,
      /(?:function\s+(\w+)\s*|const\s+(\w+)\s*=\s*(?:async\s*)?)\(/g,
    ).map(({ end, match }) => {
      const rest = source.slice(end + 1);
      const arrow = /^\s*(?::[^=]*?)?=>\s*/.exec(rest);
      const expressionBody =
        arrow !== null && rest[arrow[0].length] !== "{"
          ? rest.slice(
              0,
              rest.slice(arrow[0].length).search(/[;\n]/) + arrow[0].length,
            )
          : undefined;
      return {
        name: match[1] ?? match[2] ?? "",
        text:
          expressionBody === undefined
            ? source.slice(
                match.index,
                closingIndex(source, source.indexOf("{", end)) + 1,
              )
            : source.slice(match.index, end + 1) + expressionBody,
      };
    });
    for (let added = true; added; ) {
      added = false;
      for (const key of ["sameDevice", "crossDevice"] as const) {
        for (const helper of helpers) {
          const call = new RegExp(`\\b${helper.name}\\(`);
          if (
            !guards[key].some((g) => g.source === call.source) &&
            guards[key].some((g) => g.test(helper.text))
          ) {
            guards[key].push(call);
            added = true;
          }
        }
      }
    }

    const tests = calls(
      source,
      /\b(?:test|it)(?:\.\w+)?\(\s*"(RPR-\d+[a-z]*):/g,
    );
    const describes = calls(source, /\bdescribe(?:\.\w+)?\(/g);
    const hooks = calls(source, /\bbeforeEach\(/g);
    const result = {
      crossDevice: new Set<string>(),
      sameDevice: new Set<string>(),
    };
    for (const test of tests) {
      const enclosing = describes.filter(
        (d) => d.start < test.start && test.end < d.end,
      );
      const texts = [
        test.text,
        ...enclosing.map((d) => d.text.slice(0, d.text.indexOf("=>"))),
        ...hooks
          .filter((h) =>
            enclosing.some((d) => d.start < h.start && h.end < d.end),
          )
          .map((h) => h.text),
      ];
      for (const key of ["sameDevice", "crossDevice"] as const) {
        if (texts.some((text) => guards[key].some((g) => g.test(text)))) {
          result[key].add(test.match[1] ?? "");
        }
      }
    }
    return result;
  }

  it("match the flow guards of every presentation spec file", () => {
    const files = readdirSync(PRESENTATION_SPECS).filter((file) =>
      file.endsWith(".presentation.spec.ts"),
    );
    expect(files.length).toBeGreaterThan(0);
    const guards = files.map((file) =>
      guardedTests(readFileSync(`${PRESENTATION_SPECS}/${file}`, "utf-8")),
    );
    const union = (key: "crossDevice" | "sameDevice") =>
      [...new Set(guards.flatMap((g) => [...g[key]]))].sort();

    expect([...singleFlowChecks["same-device"]].sort()).toEqual(
      union("sameDevice"),
    );
    expect([...singleFlowChecks["cross-device"]].sort()).toEqual(
      union("crossDevice"),
    );
  });

  it("finds a guard in a helper, in a beforeEach and in skipWhen", () => {
    const source = `
      function onlySameDevice(skip) {
        if (config.presentation.flow_type !== "same-device") skip("x");
      }
      const viaHelper = () => onlySameDevice(skip);
      describe("a", () => {
        test("RPR-1: plain", () => { expect(")").toBe(")"); });
        test("RPR-2: helper", () => { viaHelper(); });
        test("RPR-3: options", skipWhen(isSameDeviceFlow, "n"), () => {});
      });
      describe("b", () => {
        beforeEach(({ skip }) => { if (!isSameDeviceFlow) skip(); });
        it("RPR-4: hook", () => { const r = /[(]/; });
      });
      test("RPR-5: outside", () => {});
    `;
    const { crossDevice, sameDevice } = guardedTests(source);

    expect([...sameDevice].sort()).toEqual(["RPR-2", "RPR-4"]);
    expect([...crossDevice]).toEqual(["RPR-3"]);
  });
});
