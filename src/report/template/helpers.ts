import type { ComplianceTier } from "@/report/template/types";
import type { ResultCounts } from "@/report/verdict";

import { assessedCount, failedCount, isCompleteRun } from "@/report/verdict";

import { ConformanceCheck, ConformanceSession, Phase } from "../types";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Verdict {
  /**
   * Passed share of PASS + FAIL + ERROR checks (an ERROR counts as failed),
   * floored; undefined when there is none.
   */
  compliancePct: number | undefined;
  complianceTier: ComplianceTier;
  statusLabel: string;
}

// ─── String escaping ──────────────────────────────────────────────────────────

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// ─── Date formatting ──────────────────────────────────────────────────────────

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString("it-IT", {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function formatGeneratedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString("it-IT", {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    second: "2-digit",
    year: "numeric",
  });
}

/** "V1_3" -> "1.3", as the IT-Wallet versions are written. */
export function formatWalletVersion(walletVersion: string): string {
  return walletVersion.replace(/^V/, "").replace("_", ".");
}

// ─── Compliance resolvers ─────────────────────────────────────────────────────

/**
 * Requirements a run could only partly assess. RPR-84 (1.4.7 test plan: the
 * Relying Party "supports both Same Device and Cross Device flows") is split
 * into one leg per flow, and a presentation run drives one flow only. The leg
 * of the other flow is NOT_CONFIGURED (the requirement applies to every
 * Relying Party; presentation.flow_type disabled it), so a single-flow run is
 * never "Conformità Completa", and the report says which flow was not
 * assessed instead of leaving it to the list of skipped checks.
 */
export function resolveCoverageNotes(session: {
  checks: { requirementId: string; result: string }[];
  mergedFrom?: string[];
  phase: Phase;
}): string[] {
  if (session.phase !== "presentation") return [];
  const merged = session.mergedFrom
    ? [
        `Report combinato di due esecuzioni della stessa Relying Party: ${session.mergedFrom.join(", ")}. I controlli di un solo flusso provengono dall'esecuzione di quel flusso (un fallimento o un errore registrato dall'altra esecuzione viene mantenuto); per gli altri vale il risultato peggiore tra le due.`,
      ]
    : [];

  const legs = [
    { flow: "Same Device", flowType: "same-device", id: "RPR-84a" },
    { flow: "Cross Device", flowType: "cross-device", id: "RPR-84b" },
  ];
  const found = legs.map((leg) => ({
    ...leg,
    check: session.checks.find((c) => c.requirementId === leg.id),
  }));
  if (found.every((leg) => leg.check === undefined)) {
    return [
      ...merged,
      "RPR-84 non valutato: la Relying Party deve supportare sia il flusso Same Device sia il Cross Device, e questa esecuzione non contiene i controlli RPR-84a/RPR-84b.",
    ];
  }

  return [
    ...merged,
    ...found
      .filter(
        (leg) =>
          leg.check === undefined ||
          (leg.check.result !== "PASS" && leg.check.result !== "FAIL"),
      )
      .map(
        (leg) =>
          `Flusso ${leg.flow} non valutato (${leg.id}): RPR-84 richiede che la Relying Party supporti sia il flusso Same Device sia il Cross Device. Eseguire di nuovo con presentation.flow_type = ${leg.flowType} e combinare le due esecuzioni con wct report create <id> <formato> --with <id>.`,
      ),
  ];
}

/**
 * Distinct causes of the run's ERROR checks (the suite setup failure each one
 * records), for the executive summary.
 */
export function resolveErrorCauses(
  checks: Pick<ConformanceCheck, "errorMessage" | "result">[],
): string[] {
  const causes = checks
    .filter((c) => c.result === "ERROR")
    .map(
      (c) =>
        c.errorMessage?.replace(
          /^(?:preparazione della suite non riuscita|suite setup failed): /,
          "",
        ) || "causa non registrata",
    );
  return [...new Set(causes)];
}

/**
 * Resolves the conformance profile label from the session phase.
 * The phase is set authoritatively by the reporter at session creation
 * time based on which Vitest config was used (issuance vs presentation).
 */
export function resolveProfile(phase: Phase): string {
  if (phase === "issuance") {
    return "Credential Issuer (CI)";
  }

  if (phase === "presentation") {
    return "Relying Party (RP)";
  }

  throw new Error(`Unknown phase: ${phase}`);
}

/**
 * Italian label of the session status the reporter stores in English.
 */
export function resolveSessionStatusLabel(
  status: ConformanceSession["status"],
): string {
  const labels: Record<ConformanceSession["status"], string> = {
    FAILED: "Non superata",
    INCOMPLETE: "Incompleta",
    OPEN: "In corso",
    PASSED: "Superata",
  };
  return labels[status];
}

/**
 * Some checks are sub-cases this tool splits from one IT-Wallet 1.4.7 test
 * case: the test plan defines RPR-84 and CI_083 only, the tool reports
 * RPR-84a/RPR-84b (one per presentation flow) and CI_083a/CI_083b (two
 * proof of possession cases). The report says so for the ones a run contains.
 */
export function resolveSubCaseNotes(
  checks: { requirementId: string }[],
): string[] {
  const subCases = [
    { ids: ["RPR-84a", "RPR-84b"], testCase: "RPR-84" },
    { ids: ["CI_083a", "CI_083b"], testCase: "CI_083" },
  ];
  return subCases
    .filter(({ ids }) => checks.some((c) => ids.includes(c.requirementId)))
    .map(
      ({ ids, testCase }) =>
        `${ids.join(" e ")} sono sotto-casi di ${testCase} definiti da questo strumento: il piano di test IT-Wallet 1.4.7 definisce solo ${testCase}.`,
    );
}

/**
 * Overall verdict of a run (states as in src/report/verdict.ts). The rate is
 * PASS / (PASS + FAIL + ERROR), floored. Tiers, first match wins: any FAIL or
 * ERROR "Non Conforme"; a run still open or partial "Verifica Parziale";
 * complete "Conformità Completa" (V1_4 runs only); otherwise "Verifica
 * Incompleta".
 */
export function resolveVerdict(
  counts: ResultCounts,
  run: {
    open?: boolean;
    partialSelection?: boolean;
    walletVersion?: string;
  } = {},
): Verdict {
  const assessed = assessedCount(counts);
  const compliancePct =
    assessed === 0 ? undefined : Math.floor((counts.pass / assessed) * 100);

  if (failedCount(counts) > 0) {
    return {
      compliancePct,
      complianceTier: "failed",
      statusLabel: "Non Conforme",
    };
  }
  if (run.open || run.partialSelection) {
    return {
      compliancePct,
      complianceTier: "partial",
      statusLabel: "Verifica Parziale",
    };
  }
  if (isCompleteRun(counts, false, run.walletVersion)) {
    return {
      compliancePct,
      complianceTier: "passed",
      statusLabel: "Conformità Completa",
    };
  }
  return {
    compliancePct,
    complianceTier: "partial",
    statusLabel: "Verifica Incompleta",
  };
}
