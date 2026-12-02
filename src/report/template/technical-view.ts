import type { ReportData } from "@/report/template/types";

import {
  renderComplianceBanner,
  renderCoverageNotes,
  renderDetailsGrid,
  renderFooter,
  renderHeader,
  renderPrintTabBar,
  renderSubCaseNotes,
  renderTestPlanCoverage,
} from "@/report/template/shared";

// ─── Technical view ───────────────────────────────────────────────────────────

export function renderTechnicalView(
  data: ReportData,
  showPrintTabBar = false,
): string {
  const {
    checkCards,
    compliancePct,
    complianceTier,
    coverageNotes,
    credentialConfigurationIds,
    declarations,
    entityName,
    errorCount,
    executedAt,
    generatedAt,
    notApplicableCount,
    notConfiguredCount,
    notReachedCount,
    profile,
    reportId,
    selection,
    sessionId,
    sessionStatus,
    solutionName,
    specVersion,
    statusLabel,
    subCaseNotes,
    testPlanCoverage,
    versionNote,
    versionPill,
  } = data;

  return `
  <div id="view-technical" class="view-panel" role="region" aria-label="Vista Tecnica">
    <main class="page" aria-label="IT-Wallet Conformance Report - Vista Tecnica">

      ${showPrintTabBar ? renderPrintTabBar("technical") : ""}
      ${renderHeader(versionPill)}

      ${renderComplianceBanner({ compliancePct, complianceTier, declarations, errorCount, notApplicableCount, notConfiguredCount, notReachedCount, selection, sessionStatus, statusLabel, versionNote })}

      <hr class="rule"/>

      ${renderDetailsGrid({ credentialConfigurationIds, declarations, entityName, executedAt, profile, solutionName, specVersion })}

      ${renderCoverageNotes(coverageNotes)}
      ${renderSubCaseNotes(subCaseNotes)}
      ${renderTestPlanCoverage(testPlanCoverage, versionNote)}

      <section aria-labelledby="checks-title">
        <h2 id="checks-title" class="section-title checks-title">Dettaglio dei controlli di conformità</h2>
        <div class="checks">
          ${checkCards}
        </div>
      </section>

      ${renderFooter({ generatedAt, reportId, sessionId })}

    </main>
  </div>`;
}
