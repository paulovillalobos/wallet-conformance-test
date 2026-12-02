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

// ─── Compliance resolvers ─────────────────────────────────────────────────────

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
 * Overall verdict of a run (states as in src/report/verdict.ts). The rate is
 * PASS / (PASS + FAIL + ERROR), floored. Tiers, first match wins: any FAIL or
 * ERROR "Non Conforme"; a run still open or partial "Verifica Parziale";
 * complete "Conformità Completa"; otherwise "Verifica Incompleta".
 */
export function resolveVerdict(
  counts: ResultCounts,
  run: { open?: boolean; partialSelection?: boolean } = {},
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
  if (isCompleteRun(counts)) {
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
