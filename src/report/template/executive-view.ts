import type { ReportData } from "@/report/template/types";

import { escapeHtml } from "@/report/template/helpers";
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

// ─── Executive view ───────────────────────────────────────────────────────────

export function renderExecutiveView(
  data: ReportData,
  showPrintTabBar = false,
): string {
  const {
    compliancePct,
    complianceTier,
    coverageNotes,
    credentialConfigurationIds,
    criticalChecks,
    declarations,
    entityName,
    errorCauses,
    errorCount,
    executedAt,
    failCount,
    generatedAt,
    notApplicableCount,
    notConfiguredCount,
    notReachedCount,
    passCount,
    profile,
    reportId,
    selection,
    sessionStatus,
    solutionName,
    specVersion,
    statusLabel,
    subCaseNotes,
    testPlanCoverage,
    totalChecks,
    versionNote,
    versionPill,
  } = data;

  const narrative1 = `È stata eseguita una verifica di conformità per ${escapeHtml(solutionName)} (profilo ${escapeHtml(profile)}) secondo le ${escapeHtml(specVersion)} il ${escapeHtml(executedAt)}.`;
  const narrative2 = `${renderOutcomeSentence({ errorCauses, errorCount, failCount, notApplicableCount, notConfiguredCount, notReachedCount, passCount, totalChecks })}<br/>${renderRateSentence(compliancePct, failCount + errorCount + passCount, statusLabel)}`;

  const criticalBox =
    criticalChecks.length > 0
      ? `<aside class="critical-box" aria-labelledby="critical-title">
          <h3 id="critical-title" class="critical-title">Problemi critici che richiedono un'azione correttiva:</h3>
          <ul class="critical-list">
            ${criticalChecks.map((c) => `<li>${escapeHtml(c.description)}${c.result === "ERROR" ? " (errore nella preparazione della suite)" : ""}</li>`).join("\n            ")}
          </ul>
        </aside>`
      : "";

  return `
  <div id="view-executive" class="view-panel active" role="region" aria-label="Vista Esecutiva">
    <main class="page" aria-label="IT-Wallet Conformance Report - Vista Esecutiva">

      ${showPrintTabBar ? renderPrintTabBar("executive") : ""}
      ${renderHeader(versionPill)}

      ${renderComplianceBanner({ compliancePct, complianceTier, declarations, errorCount, notApplicableCount, notConfiguredCount, notReachedCount, selection, sessionStatus, statusLabel, versionNote })}

      <hr class="rule"/>

      ${renderDetailsGrid({ credentialConfigurationIds, declarations, entityName, executedAt, profile, solutionName, specVersion })}

      <section aria-labelledby="validation-title">
        <h2 id="validation-title" class="section-title">Riepilogo della verifica</h2>
        <div class="metrics" aria-label="Riepilogo dei controlli di validazione">
          <article class="metric-card total">
            <span class="metric-label">Controlli Totali</span>
            <span class="metric-value">${totalChecks}</span>
          </article>
          <article class="metric-card passed">
            <span class="metric-label">Superati</span>
            <span class="metric-value">${passCount}</span>
          </article>
          <article class="metric-card failed">
            <span class="metric-label">Falliti</span>
            <span class="metric-value">${failCount}</span>
          </article>
          <article class="metric-card failed">
            <span class="metric-label">Errori di preparazione della suite</span>
            <span class="metric-value">${errorCount}</span>
          </article>
          <article class="metric-card partial">
            <span class="metric-label">Non raggiunti</span>
            <span class="metric-value">${notReachedCount}</span>
          </article>
          <article class="metric-card neutral">
            <span class="metric-label">Non configurati</span>
            <span class="metric-value">${notConfiguredCount}</span>
          </article>
          <article class="metric-card neutral">
            <span class="metric-label">Non applicabili</span>
            <span class="metric-value">${notApplicableCount}</span>
          </article>
        </div>
      </section>

      <section aria-labelledby="executive-summary-title">
        <h2 id="executive-summary-title" class="executive-title">Sintesi Esecutiva</h2>
        <p class="executive-copy">${narrative1}</p>
        <p class="executive-copy">${narrative2}</p>
        ${criticalBox}
        ${renderCoverageNotes(coverageNotes)}
        ${renderSubCaseNotes(subCaseNotes)}
        ${renderTestPlanCoverage(testPlanCoverage, versionNote)}
      </section>

      ${renderFooter({ generatedAt, reportId })}

    </main>
  </div>`;
}

// ─── Summary sentences ────────────────────────────────────────────────────────

const MAX_CAUSE_LENGTH = 200;

function joinItalian(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items.at(-1)}`;
}

/**
 * "Su N controlli ..." sentence: what ran, then, one by one, why the other
 * checks did not run (see src/report/verdict.ts for each state).
 */
function renderOutcomeSentence(
  counts: Pick<
    ReportData,
    | "errorCauses"
    | "errorCount"
    | "failCount"
    | "notApplicableCount"
    | "notConfiguredCount"
    | "notReachedCount"
    | "passCount"
    | "totalChecks"
  >,
): string {
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  const causes = counts.errorCauses
    .map((cause) =>
      cause.length > MAX_CAUSE_LENGTH
        ? `${cause.slice(0, MAX_CAUSE_LENGTH)}…`
        : cause,
    )
    .map((cause) => `«${escapeHtml(cause)}»`)
    .join("; ");
  const ran = `Su ${counts.totalChecks} controlli di conformità, ${plural(counts.passCount, "è stato superato", "sono stati superati")} con successo e ${plural(counts.failCount, "è fallito", "sono falliti")}.`;
  const notRun = [
    counts.errorCount > 0
      ? `${plural(counts.errorCount, "non è stato eseguito", "non sono stati eseguiti")} per un errore nella preparazione della suite causato dalla risposta della soluzione sotto verifica, e ${counts.errorCount === 1 ? "conta" : "contano"} come ${counts.errorCount === 1 ? "fallito" : "falliti"} (causa: ${causes})`
      : undefined,
    counts.notReachedCount > 0
      ? `${plural(counts.notReachedCount, "non è stato raggiunto", "non sono stati raggiunti")} per una precondizione non soddisfatta o un limite dello strumento o della configurazione`
      : undefined,
    counts.notConfiguredCount > 0
      ? `${plural(counts.notConfiguredCount, "è richiesto", "sono richiesti")} ma ${counts.notConfiguredCount === 1 ? "è stato disabilitato" : "sono stati disabilitati"} dalla configurazione di questa esecuzione`
      : undefined,
    counts.notApplicableCount > 0
      ? `${plural(counts.notApplicableCount, "non si applica", "non si applicano")} perché la soluzione sotto verifica non usa una funzionalità OPZIONALE`
      : undefined,
  ].filter((part): part is string => part !== undefined);

  return notRun.length > 0
    ? `${ran} Dei restanti, ${joinItalian(notRun)}.`
    : ran;
}

function renderRateSentence(
  compliancePct: number | undefined,
  assessedCount: number,
  statusLabel: string,
): string {
  return compliancePct === undefined
    ? `Nessun controllo è stato valutato: il tasso di conformità non è disponibile (n/d) e lo stato complessivo è «${escapeHtml(statusLabel)}».`
    : `Su ${assessedCount} controlli valutati (superati, falliti ed errori di preparazione della suite) il tasso di conformità è del ${compliancePct}% e lo stato complessivo è «${escapeHtml(statusLabel)}».`;
}
