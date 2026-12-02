import type { ReportData, ReportView } from "@/report/template/types";
import type { ConformanceSession } from "@/report/types";
import type { Config } from "@/types";

import { readPackageVersion } from "@/logic/config-loader";
import { renderExecutiveView } from "@/report/template/executive-view";
import {
  formatDateTime,
  formatGeneratedAt,
  formatWalletVersion,
  resolveCoverageNotes,
  resolveErrorCauses,
  resolveProfile,
  resolveSubCaseNotes,
  resolveVerdict,
} from "@/report/template/helpers";
import { renderCheckCard } from "@/report/template/shared";
import { REPORT_CSS } from "@/report/template/styles";
import { renderTechnicalView } from "@/report/template/technical-view";
import { resolveTestPlanCoverage } from "@/report/test-plan-coverage";
import { countResults, isTestPlanVersion } from "@/report/verdict";

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * @param session - The run to report
 * @param _config - Not read: the report states the wallet version the run
 *   recorded, never the one configured when the report is created
 * @param view - The view or views to render
 */
export function renderHtml(
  session: ConformanceSession,
  _config?: Config,
  view: ReportView = "both",
): string {
  const data = buildReportData(session);

  if (view === "executive") return renderSingleView("executive", data);
  if (view === "technical") return renderSingleView("technical", data);

  return renderBothViews(data);
}

// ─── Private: layout composers ────────────────────────────────────────────────

function buildReportData(session: ConformanceSession): ReportData {
  const { checks } = session;

  const totalChecks = checks.length;
  const counts = countResults(checks.map((c) => c.result));
  const walletVersion = session.walletVersion;
  const { compliancePct, complianceTier, statusLabel } = resolveVerdict(
    counts,
    {
      open: session.status === "OPEN",
      partialSelection: session.selection !== undefined,
      walletVersion,
    },
  );
  // The tool implements part of the 1.4.7 test plan: a complete verdict
  // says how much. A run of another version has no test plan coverage.
  const testPlanCoverage = resolveTestPlanCoverage(session.phase);
  const specVersion = walletVersion
    ? `Regole Tecniche ${formatWalletVersion(walletVersion)}`
    : "-";
  const versionNote = isTestPlanVersion(walletVersion)
    ? undefined
    : walletVersion
      ? `Questo strumento implementa il piano di test IT-Wallet ${testPlanCoverage.version} e non quello delle ${specVersion}: un'esecuzione con le ${specVersion} non può ottenere l'esito «Conformità Completa»`
      : `L'esecuzione non ha registrato la versione delle Regole Tecniche: non può ottenere l'esito «Conformità Completa» sul piano di test IT-Wallet ${testPlanCoverage.version}`;

  return {
    checkCards: [...checks]
      .sort((a, b) =>
        a.requirementId.localeCompare(b.requirementId, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      )
      .map(renderCheckCard)
      .join("\n"),
    checks,
    compliancePct,
    complianceTier,
    coverageNotes: resolveCoverageNotes(session),
    credentialConfigurationIds: session.credentialConfigurationIds ?? [],
    criticalChecks: checks.filter(
      (c) => c.result === "FAIL" || c.result === "ERROR",
    ),
    declarations: session.declarations ?? [],
    // "Ente" is the organization behind the solution, which the run cannot
    // learn from the target: the run records report.entity_name when it
    // starts, and the report leaves it out when the run recorded none.
    entityName: session.organizationName ?? "",
    errorCauses: resolveErrorCauses(checks),
    errorCount: counts.error,
    executedAt: session.startedAt ? formatDateTime(session.startedAt) : "-",
    failCount: counts.fail,
    generatedAt: formatGeneratedAt(new Date().toISOString()),
    notApplicableCount: counts.notApplicable,
    notConfiguredCount: counts.notConfigured,
    notReachedCount: counts.notReached,
    passCount: counts.pass,
    profile: resolveProfile(session.phase),
    reportId: `WCR-${session.id.toUpperCase().replace(/-/g, "").slice(0, 24)}`,
    selection: session.selection,
    sessionId: session.id,
    sessionStatus: session.status,
    // The solution under test is the Credential Issuer / Relying Party whose name
    // the run recorded from its Entity Configuration; wallet.wallet_name is the
    // wallet this tool simulates.
    solutionName: session.entityName,
    specVersion,
    statusLabel:
      complianceTier === "passed"
        ? `${statusLabel} sui controlli implementati (${testPlanCoverage.implemented.length} su ${testPlanCoverage.total} del piano di test ${testPlanCoverage.version})`
        : statusLabel,
    subCaseNotes: resolveSubCaseNotes(checks),
    testPlanCoverage,
    totalChecks,
    versionNote,
    versionPill: `v${session.toolVersion ?? readPackageVersion()}`,
  };
}

function renderBothViews(data: ReportData): string {
  return wrapDocument(
    `
  <!-- Screen view switcher (hidden in print) -->
  <nav class="view-switcher" aria-label="Seleziona visualizzazione rapporto">
    <button class="view-btn active" id="btn-executive" onclick="switchView('executive')" aria-pressed="true" aria-controls="view-executive">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M9 12h6M9 16h4M7 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-2M9 4h6a1 1 0 0 1 0 2H9a1 1 0 0 1 0-2Z" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      Vista Esecutiva
    </button>
    <button class="view-btn" id="btn-technical" onclick="switchView('technical')" aria-pressed="false" aria-controls="view-technical">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M10 20l4-16M6.343 17.657l-2.829-2.828L1.172 12l2.343-2.343 2.828-2.828M17.657 6.343l2.829 2.828L22.828 12l-2.343 2.343-2.828 2.828" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      Vista Tecnica
    </button>
  </nav>

  ${renderExecutiveView(data, true)}
  ${renderTechnicalView(data, true)}

  <script>
    function switchView(view) {
      document.querySelectorAll('.view-panel').forEach(function(p) { p.classList.remove('active'); });
      document.querySelectorAll('.view-btn').forEach(function(b) { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
      var panel = document.getElementById('view-' + view);
      var btn   = document.getElementById('btn-' + view);
      if (panel) panel.classList.add('active');
      if (btn)   { btn.classList.add('active'); btn.setAttribute('aria-pressed', 'true'); }
    }
  </script>`,
  );
}

function renderSingleView(
  view: "executive" | "technical",
  data: ReportData,
): string {
  const content =
    view === "executive"
      ? renderExecutiveView(data, false)
      : renderTechnicalView(data, false);

  // Single-view: unwrap from .view-panel so it's always visible without JS.
  const unwrapped = content
    .replace(/^\s*<div[^>]*class="view-panel[^"]*"[^>]*>\s*/m, "")
    .replace(/\s*<\/div>\s*$/m, "");

  return wrapDocument(unwrapped);
}

// ─── Private: data assembly ───────────────────────────────────────────────────

function wrapDocument(body: string): string {
  return `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>IT-Wallet Conformance Report</title>
  <style>${REPORT_CSS}</style>
</head>
<body>
  ${body}
</body>
</html>`;
}
