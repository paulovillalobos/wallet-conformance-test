import type { TestPlanCoverage } from "@/report/test-plan-coverage";
import type { ConformanceCheck, ConformanceSession } from "@/report/types";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ComplianceTier = "failed" | "partial" | "passed";

/**
 * Pre-computed, view-agnostic data derived from a ConformanceSession + Config.
 * Both the executive and technical views consume this shape.
 */
export interface ReportData {
  checkCards: string;
  checks: ConformanceCheck[];
  compliancePct: number | undefined;
  complianceTier: ComplianceTier;
  coverageNotes: string[];
  credentialConfigurationIds: string[];
  criticalChecks: ConformanceCheck[];
  declarations: string[];
  entityName: string;
  errorCauses: string[];
  errorCount: number;
  executedAt: string;
  failCount: number;
  generatedAt: string;
  notApplicableCount: number;
  notConfiguredCount: number;
  notReachedCount: number;
  passCount: number;
  profile: string;
  reportId: string;
  selection: string | undefined;
  sessionId: string;
  sessionStatus: ConformanceSession["status"];
  solutionName: string;
  specVersion: string;
  statusLabel: string;
  subCaseNotes: string[];
  testPlanCoverage: TestPlanCoverage;
  totalChecks: number;
  /** Why a run of another IT-Wallet version than 1.4.7 cannot be complete. */
  versionNote: string | undefined;
  versionPill: string;
}

/**
 * Which view(s) to include in the rendered report.
 * - "both"       – screen switcher + both views (default)
 * - "executive"  – executive view only, no switcher
 * - "technical"  – technical view only, no switcher
 */
export type ReportView = "both" | "executive" | "technical";
