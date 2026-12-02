import { ItWalletSpecsVersion } from "@pagopa/io-wallet-utils";
import { describe, expect, it } from "vitest";

import type { ConformanceCheck, ConformanceSession } from "@/report/types";

import { loadConfigWithHierarchy } from "@/logic/config-loader";
import { renderHtml } from "@/report/template";
import { resolveTestPlanCoverage } from "@/report/test-plan-coverage";

function check(
  requirementId: string,
  result: ConformanceCheck["result"],
): ConformanceCheck {
  return {
    description: `${requirementId} description`,
    phase: "issuance",
    requirementId,
    result,
    timestamp: "2026-12-02T00:00:00.000Z",
  };
}

function session(checks: ConformanceCheck[]): ConformanceSession {
  return {
    checks,
    entityName: "Issuer under test",
    id: "00000000-0000-0000-0000-000000000000",
    phase: "issuance",
    startedAt: "2026-12-02T00:00:00.000Z",
    status: "INCOMPLETE",
    walletVersion: "V1_4",
  };
}

const many = (n: number, result: ConformanceCheck["result"]) =>
  Array.from({ length: n }, (_, i) => check(`CI_${i}`, result));

const withReason = (
  c: ConformanceCheck,
  errorMessage: string,
): ConformanceCheck => ({ ...c, errorMessage });

describe("report template: compliance rate", () => {
  it("rates PASS against PASS, FAIL and ERROR, floored, counting an ERROR as failed", () => {
    const html = renderHtml(
      session([
        check("CI_001", "PASS"),
        check("CI_002", "PASS"),
        check("CI_003", "FAIL"),
        check("CI_120", "ERROR"),
        check("CI_137", "NOT_REACHED"),
        check("CI_004", "NOT_CONFIGURED"),
        check("CI_138", "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    // 2 passed out of 4 assessed checks, whatever else the run holds.
    expect(html).toContain('<div class="banner-percent">50%</div>');
    expect(html).toContain(
      "Su 4 controlli valutati (superati, falliti ed errori di preparazione della suite)",
    );
  });

  it("does not show 100% when most suites errored", () => {
    const html = renderHtml(
      session([...many(3, "PASS"), ...many(5, "ERROR")]),
      undefined,
      "executive",
    );

    expect(html).toContain('<div class="banner-percent">37%</div>');
    expect(html).toContain('<p class="banner-status">Non Conforme</p>');
  });

  it("does not round 199 passed and 1 failed up to a complete run", () => {
    const html = renderHtml(
      session([...many(199, "PASS"), check("CI_999", "FAIL")]),
      undefined,
      "executive",
    );

    expect(html).not.toContain(
      '<p class="banner-status">Conformità Completa sui controlli implementati (',
    );
    expect(html).toContain('<p class="banner-status">Non Conforme</p>');
    expect(html).toContain('<div class="banner-percent">99%</div>');
  });

  it("calls a run with no assessed check incomplete, with no rate", () => {
    const html = renderHtml(
      session([
        check("CI_137", "NOT_REACHED"),
        check("CI_004", "NOT_CONFIGURED"),
        check("CI_138", "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Verifica Incompleta</p>');
    expect(html).toContain('<div class="banner-percent">n/d</div>');
    expect(html).toContain("Nessun controllo è stato valutato");
  });
});

describe("report template: tier of each state", () => {
  it("calls a fully configured run of a correct target complete: every required check ran and passed, only optional features left out", () => {
    const html = renderHtml(
      session([
        check("CI_001", "PASS"),
        check("CI_003", "PASS"),
        check("CI_088", "PASS"),
        check("CI_081", "NOT_APPLICABLE"),
        check("CI_137", "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    expect(html).toContain(
      '<p class="banner-status">Conformità Completa sui controlli implementati (',
    );
    expect(html).toContain("compliance-banner compliance-banner--passed");
    expect(html).toContain('<div class="banner-percent">100%</div>');
  });

  it.each([
    ["NOT_REACHED", "1 controllo non raggiunto"],
    ["NOT_CONFIGURED", "1 controllo non configurato"],
  ] as const)(
    "does not call a run with a %s check complete, though its rate is 100%",
    (result, bannerNote) => {
      const html = renderHtml(
        session([check("CI_001", "PASS"), check("CI_003", result)]),
        undefined,
        "executive",
      );

      expect(html).toContain('<div class="banner-percent">100%</div>');
      expect(html).not.toContain(
        '<p class="banner-status">Conformità Completa sui controlli implementati (',
      );
      expect(html).toContain(
        '<p class="banner-status">Verifica Incompleta</p>',
      );
      expect(html).toContain("compliance-banner compliance-banner--partial");
      expect(html).toContain(bannerNote);
    },
  );

  it("cannot call a run with the default configuration complete: trust_anchor.verify = false leaves CI_003 and CI_004 not configured", () => {
    const html = renderHtml(
      session([
        ...many(10, "PASS"),
        withReason(
          check("CI_003", "NOT_CONFIGURED"),
          "not configured: per valutarlo impostare trust_anchor.verify = true",
        ),
        withReason(
          check("CI_004", "NOT_CONFIGURED"),
          "not configured: per valutarlo impostare trust_anchor.verify = true",
        ),
        check("CI_137", "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    expect(html).not.toContain(
      '<p class="banner-status">Conformità Completa sui controlli implementati (',
    );
    expect(html).toContain('<p class="banner-status">Verifica Incompleta</p>');
  });

  it.each([
    ["FAIL", "Non Conforme"],
    ["ERROR", "Non Conforme"],
  ] as const)(
    "puts a run with a %s in the failing tier, never the incomplete one",
    (result, label) => {
      const html = renderHtml(
        session([
          ...many(9, "PASS"),
          check("CI_120", result),
          check("CI_137", "NOT_REACHED"),
        ]),
        undefined,
        "executive",
      );

      expect(html).toContain(`<p class="banner-status">${label}</p>`);
      expect(html).toContain("compliance-banner compliance-banner--failed");
      expect(html).not.toContain(
        '<p class="banner-status">Verifica Incompleta</p>',
      );
      expect(html).toContain('<div class="banner-percent">90%</div>');
    },
  );

  it("calls a run whose tests were filtered a partial selection, never complete", () => {
    const html = renderHtml(
      {
        ...session([check("CI_001", "PASS")]),
        selection: "filtro sui nomi dei test (-t /CI_001/)",
      },
      undefined,
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Verifica Parziale</p>');
    expect(html).not.toContain(
      '<p class="banner-status">Conformità Completa sui controlli implementati (',
    );
    expect(html).toContain(
      "Verifica Parziale: filtro sui nomi dei test (-t /CI_001/)",
    );
  });

  it("never calls a run still open complete, and says it did not finish", () => {
    const html = renderHtml(
      { ...session(many(3, "PASS")), status: "OPEN" },
      undefined,
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Verifica Parziale</p>');
    expect(html).toContain("Verifica Parziale: esecuzione non terminata");
    expect(html).not.toContain("Conformità Completa");
  });

  it("keeps a failure of a partial selection in the failing tier", () => {
    const html = renderHtml(
      {
        ...session([check("CI_001", "FAIL")]),
        selection: "1 test escluso dalla selezione",
      },
      undefined,
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Non Conforme</p>');
  });
});

describe("report template: checks that did not run", () => {
  it("shows each state with its own badge and reason", () => {
    const html = renderHtml(
      session([
        withReason(
          check("CI_088", "ERROR"),
          "suite setup failed: PAR refused (400)",
        ),
        withReason(check("CI_035", "NOT_REACHED"), "no trust_chain"),
        withReason(
          check("CI_003", "NOT_CONFIGURED"),
          "not configured: trust_anchor.verify is false",
        ),
        withReason(
          check("CI_137", "NOT_APPLICABLE"),
          "not applicable: format is dc+sd-jwt",
        ),
      ]),
      undefined,
      "technical",
    );

    expect(html).toContain("ERRORE");
    expect(html).toContain("Errore nella preparazione della suite");
    expect(html).toContain("PAR refused (400)");
    expect(html).toContain("NON RAGGIUNTO");
    expect(html).toContain("no trust_chain");
    expect(html).toContain("NON CONFIGURATO");
    expect(html).toContain("trust_anchor.verify is false");
    expect(html).toContain("NON APPLICABILE");
    expect(html).toContain("format is dc+sd-jwt");
    expect(html).not.toContain("PARZIALE");
  });

  it("counts every state in the metrics and the banner", () => {
    const html = renderHtml(
      session([
        check("CI_001", "PASS"),
        check("CI_002", "FAIL"),
        ...many(3, "ERROR"),
        ...many(4, "NOT_REACHED"),
        ...many(5, "NOT_CONFIGURED"),
        ...many(6, "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    const metric = (label: string, value: number) =>
      `<span class="metric-label">${label}</span>\n            <span class="metric-value">${value}</span>`;
    expect(html).toContain(metric("Controlli Totali", 20));
    expect(html).toContain(metric("Errori di preparazione della suite", 3));
    expect(html).toContain(metric("Non raggiunti", 4));
    expect(html).toContain(metric("Non configurati", 5));
    expect(html).toContain(metric("Non applicabili", 6));
    expect(html).toContain(
      "3 controlli in errore nella preparazione della suite (contano come falliti) · 4 controlli non raggiunti · 5 controlli non configurati · 6 controlli non applicabili",
    );
  });

  it("explains in the summary why checks did not run, with the cause of a setup error", () => {
    const html = renderHtml(
      session([
        check("CI_001", "PASS"),
        withReason(
          check("CI_088", "ERROR"),
          "suite setup failed: PAR refused (400)",
        ),
        withReason(
          check("CI_091", "ERROR"),
          "suite setup failed: PAR refused (400)",
        ),
        check("CI_035", "NOT_REACHED"),
        check("CI_003", "NOT_CONFIGURED"),
        check("CI_137", "NOT_APPLICABLE"),
      ]),
      undefined,
      "executive",
    );

    expect(html).toContain(
      `Su 6 controlli di conformità, 1 è stato superato con successo e 0 sono falliti. Dei restanti, 2 non sono stati eseguiti per un errore nella preparazione della suite causato dalla risposta della soluzione sotto verifica, e contano come falliti (causa: «PAR refused (400)»), 1 non è stato raggiunto per una precondizione non soddisfatta o un limite dello strumento o della configurazione, 1 è richiesto ma è stato disabilitato dalla configurazione di questa esecuzione e 1 non si applica perché la soluzione sotto verifica non usa una funzionalità OPZIONALE.`,
    );
    expect(html).not.toContain("configurazione della suite");
    expect(html).toContain(
      "CI_088 description (errore nella preparazione della suite)",
    );
  });
});

describe("report template: session status", () => {
  it.each([
    ["FAILED", "Non superata"],
    ["INCOMPLETE", "Incompleta"],
    ["OPEN", "In corso"],
    ["PASSED", "Superata"],
  ] as const)("shows the %s session status in Italian", (status, label) => {
    const html = renderHtml(
      { ...session([check("CI_001", "PASS")]), status },
      undefined,
      "executive",
    );

    expect(html).toContain(`Stato della sessione: ${label}`);
    expect(html).not.toContain(`Stato della sessione: ${status}`);
  });
});

describe("report template: flows not assessed (RPR-84)", () => {
  const presentation = (checks: ConformanceCheck[]): ConformanceSession => ({
    ...session(checks),
    phase: "presentation",
  });

  it("states that the Same Device Flow was not assessed in a cross-device run", () => {
    const html = renderHtml(
      presentation([
        check("RPR-84a", "NOT_CONFIGURED"),
        check("RPR-84b", "PASS"),
      ]),
      undefined,
      "technical",
    );

    expect(html).toContain("Requisiti non valutati in questa esecuzione");
    expect(html).toContain("Flusso Same Device non valutato (RPR-84a)");
    expect(html).not.toContain("Flusso Cross Device non valutato");
  });

  it.each([
    "NOT_REACHED",
    "NOT_CONFIGURED",
    "NOT_APPLICABLE",
    "ERROR",
  ] as const)("states that the flow of a %s leg was not assessed", (result) => {
    const html = renderHtml(
      presentation([check("RPR-84a", "PASS"), check("RPR-84b", result)]),
      undefined,
      "technical",
    );

    expect(html).toContain("Flusso Cross Device non valutato (RPR-84b)");
  });

  it("states that RPR-84 was not assessed when neither leg ran", () => {
    const html = renderHtml(
      presentation([check("RPR-29", "PASS")]),
      undefined,
      "executive",
    );

    expect(html).toContain("RPR-84 non valutato");
  });

  it("adds no note to issuance reports", () => {
    const html = renderHtml(
      session([check("CI_001", "PASS")]),
      undefined,
      "executive",
    );

    expect(html).not.toContain("Requisiti non valutati");
  });
});

describe("report template: sub-cases of a test case", () => {
  it("states that RPR-84a/b and CI_083a/b are sub-cases of RPR-84 and CI_083", () => {
    const html = renderHtml(
      session([
        check("RPR-84b", "PASS"),
        check("CI_083a", "PASS"),
        check("CI_083b", "FAIL"),
      ]),
      undefined,
      "technical",
    );

    expect(html).toContain(
      "RPR-84a e RPR-84b sono sotto-casi di RPR-84 definiti da questo strumento",
    );
    expect(html).toContain(
      "CI_083a e CI_083b sono sotto-casi di CI_083 definiti da questo strumento",
    );
  });

  it("adds no note when the run has no sub-case", () => {
    const html = renderHtml(
      session([check("CI_001", "PASS")]),
      undefined,
      "technical",
    );

    expect(html).not.toContain("sotto-casi");
  });
});

describe("report template: solution name", () => {
  it("names the Issuer or Relying Party under test, not the simulated wallet", () => {
    const config = loadConfigWithHierarchy();
    const html = renderHtml(
      session([check("CI_001", "PASS")]),
      config,
      "executive",
    );

    expect(html).toContain(
      '<p class="info-label">Nome della soluzione</p>\n          <p class="info-value">Issuer under test</p>',
    );
    expect(html).not.toContain(config.wallet.wallet_name);
  });

  it("leaves out the organization (Ente) when the run recorded none, instead of repeating the solution", () => {
    const config = loadConfigWithHierarchy();
    const html = renderHtml(
      session([check("CI_001", "PASS")]),
      { ...config, report: { entity_name: "Not the run's organization" } },
      "executive",
    );

    expect(html).not.toContain("Ente");
    expect(html.split("Issuer under test").length - 1).toBe(2);
    expect(html).toContain(
      "È stata eseguita una verifica di conformità per Issuer under test",
    );
  });

  it("shows the organization (Ente) the run recorded, not the INI read when the report is made", () => {
    const config = loadConfigWithHierarchy();
    const html = renderHtml(
      {
        ...session([check("CI_001", "PASS")]),
        organizationName: "Example Organization",
      },
      { ...config, report: { entity_name: "Another Organization" } },
      "executive",
    );

    expect(html).not.toContain("Another Organization");

    expect(html).toMatch(
      /Ente\s*<\/p>\s*<p class="info-value">Example Organization<\/p>/,
    );
  });

  it("names the credential configurations the run tested", () => {
    const html = renderHtml(
      {
        ...session([check("CI_001", "PASS")]),
        credentialConfigurationIds: ["dc_sd_jwt_mDL", "mso_mdoc_mDL"],
      },
      loadConfigWithHierarchy(),
      "executive",
    );

    expect(html).toMatch(
      /Configurazioni di credenziale verificate<\/p>\s*<p class="info-value">dc_sd_jwt_mDL, mso_mdoc_mDL<\/p>/,
    );
  });
});

describe("report template: operator declarations", () => {
  it("shows the operator's declarations next to the overall state", () => {
    const html = renderHtml(
      {
        ...session([check("CI_001", "PASS")]),
        declarations: ["issuance.credential_offer = unsupported"],
      },
      undefined,
      "executive",
    );

    expect(html).toMatch(
      /<p class="banner-note">[^<]*Dichiarazioni dell'operatore: issuance.credential_offer = unsupported/,
    );
  });
});

describe("report template: test plan coverage", () => {
  it("states in a complete verdict how much of the 1.4.7 test plan the tool implements, and lists the rest", () => {
    const { implemented, missing, total } = resolveTestPlanCoverage("issuance");
    const html = renderHtml(session(many(3, "PASS")), undefined, "executive");

    expect(html).toContain(
      `<p class="banner-status">Conformità Completa sui controlli implementati (${implemented.length} su ${total} del piano di test 1.4.7)</p>`,
    );
    expect(html).toContain(
      `Lo strumento implementa ${implemented.length} controlli su ${total} del piano di test.`,
    );
    expect(missing.length).toBeGreaterThan(0);
    expect(html).toContain(`${missing.slice(0, 3).join(", ")}`);
    expect(html).toContain("non incidono sullo stato complessivo");
  });

  it.each(["V1_0", "V1_3"])(
    "does not call a %s run complete against the 1.4.7 test plan",
    (walletVersion) => {
      const version = walletVersion.replace("V", "").replace("_", ".");
      const html = renderHtml(
        { ...session(many(3, "PASS")), walletVersion },
        undefined,
        "executive",
      );

      expect(html).toContain(
        '<p class="banner-status">Verifica Incompleta</p>',
      );
      expect(html).not.toContain("Conformità Completa sui controlli");
      expect(html).not.toContain("Lo strumento implementa");
      expect(html).toContain(`Regole Tecniche ${version}</p>`);
      expect(html).toMatch(
        new RegExp(
          `<p class="banner-note">[^<]*Questo strumento implementa il piano di test IT-Wallet 1\\.4\\.7 e non quello delle Regole Tecniche ${version.replace(".", "\\.")}`,
        ),
      );
      expect(html).toContain(
        `Copertura del piano di test:</h3>\n          <p class="executive-copy">Questo strumento implementa il piano di test IT-Wallet 1.4.7`,
      );
    },
  );

  it("does not call a run that recorded no wallet version complete", () => {
    const html = renderHtml(
      { ...session(many(3, "PASS")), walletVersion: undefined },
      undefined,
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Verifica Incompleta</p>');
    expect(html).not.toContain("Conformità Completa sui controlli");
    expect(html).toMatch(
      /<p class="banner-note">[^<]*L&#39;esecuzione non ha registrato la versione delle Regole Tecniche: non può ottenere l&#39;esito «Conformità Completa»/,
    );
  });

  it("does not take the wallet version of the configuration for one the run did not record", () => {
    const config = loadConfigWithHierarchy();
    const html = renderHtml(
      { ...session(many(3, "PASS")), walletVersion: undefined },
      {
        ...config,
        wallet: { ...config.wallet, wallet_version: ItWalletSpecsVersion.V1_4 },
      },
      "executive",
    );

    expect(html).toContain('<p class="banner-status">Verifica Incompleta</p>');
    expect(html).not.toContain("Regole Tecniche 1.4");
    expect(html).toContain("L&#39;esecuzione non ha registrato la versione");
  });

  it("calls a V1_4 run complete and names its version without the V", () => {
    const html = renderHtml(
      { ...session(many(3, "PASS")), walletVersion: "V1_4" },
      undefined,
      "executive",
    );

    expect(html).toContain("Conformità Completa sui controlli implementati");
    expect(html).toContain("Regole Tecniche 1.4</p>");
  });
});
