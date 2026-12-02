import type { WalletIssuanceOrchestratorFlow } from "@/orchestrator";
import type { Config } from "@/types";

import {
  notApplicable,
  notApplicableUnlessObserved,
  notConfigured,
} from "@/report/check-notes";
import {
  getCredentialResponseNotificationId,
  getCredentialResponseTransactionId,
} from "@/step/issuance";

/**
 * Optional issuance suites that need configuration a default run does not
 * set: the refresh-token (re-issuance) suite and the deferred suite. Each
 * `*NotConfiguredReason` function says why the suite is not enabled for this
 * run, or returns undefined when it is. They are decided before beforeAll
 * runs, so a run that did not enable a suite does not fail its setup (ERROR).
 *
 * A suite that is not enabled is not simply left out: whether its checks are
 * required depends on what the Issuer does. The suite then issues one
 * credential (probeOptionalIssuance) and skips every test with the note of
 * `reissuanceSkipNote` / `deferredSkipNote`: NOT_CONFIGURED when the Issuer
 * uses the feature (it issued a refresh token, it answered with a
 * transaction_id), NOT_APPLICABLE when it does not (both are OPTIONAL in
 * IT-Wallet 1.4.7), NOT_REACHED when the issuance failed. NOT_APPLICABLE
 * turns into NOT_CONFIGURED if another suite of the run saw the Issuer use
 * the feature (src/report/check-notes.ts, notApplicableUnlessObserved).
 */

export interface OptionalIssuanceProbe {
  /** notification_id of the Credential Response, if any. */
  notificationId?: string;
  refreshTokenIssued: boolean;
  /** transaction_id of a deferred Credential Response, if any. */
  transactionId?: string;
}

export function deferredSkipNote(
  notConfiguredReason: string,
  probe: OptionalIssuanceProbe | undefined,
): string {
  if (!probe) {
    return `non è stato possibile stabilire se il Credential Issuer usa l'emissione differita: l'emissione di prova di questa suite non è riuscita (vedi i controlli delle altre suite); ${notConfiguredReason}`;
  }
  if (probe.transactionId) {
    return notConfigured(
      `il Credential Issuer ha risposto con un transaction_id (emissione differita), quindi i controlli del Deferred Flow si applicano: per valutarli impostare issuance.transaction_id_deferred = ${probe.transactionId} (--transaction-id, CONFIG_TRANSACTION_ID)`,
    );
  }
  // IT-Wallet 1.4.7 credential-issuance-low-level.rst: "If the requested
  // Credential cannot be issued immediately and requires more time, the
  // Credential Issuer SHOULD support the Deferred Flow".
  return notApplicableUnlessObserved(
    "transaction_id",
    "il Credential Issuer ha rilasciato la credenziale immediatamente e non ha usato l'emissione differita, che IT-Wallet 1.4.7 prevede solo quando la credenziale non può essere rilasciata subito",
  );
}

export function deferredSuiteNotConfiguredReason(
  issuance: Config["issuance"],
): string | undefined {
  return issuance.transaction_id_deferred
    ? undefined
    : "la suite del Deferred Flow richiede issuance.transaction_id_deferred (--transaction-id, CONFIG_TRANSACTION_ID), che questa esecuzione non imposta";
}

/**
 * Why CI_088b / CI_161a did not run. The tool sends the Notification
 * Request only for a credential it does not keep (save_credential = false)
 * whose Credential Response carries a notification_id, which is OPTIONAL
 * (credential-issuance-endpoint.rst). From 1.4 the notification_endpoint
 * itself is REQUIRED (credential-issuer-metadata.rst: "notification_endpoint
 * REQUIRED. It MUST be an HTTPs URL"; CI_008 fails without it), so the
 * checks are NOT_APPLICABLE only when the endpoint is there.
 */
export function notificationSkipNote(options: {
  /** notification_endpoint is REQUIRED (wallet_version V1_4). */
  endpointRequired: boolean;
  notificationEndpoint?: string;
  notificationId?: string;
  saveCredential: boolean;
  transactionId?: string;
}): string {
  if (options.saveCredential) {
    return notConfigured(
      "issuance.save_credential = true: lo strumento conserva la credenziale e non invia la Notification Request; per valutarlo impostare issuance.save_credential = false",
    );
  }
  if (options.transactionId) {
    return `non raggiunto: il Credential Issuer ha risposto con un transaction_id (${options.transactionId}, emissione differita), quindi la Notification Request segue il Deferred Flow`;
  }
  if (!options.notificationEndpoint) {
    if (options.notificationId) {
      return `non raggiunto: il Credential Issuer ha restituito il notification_id ${options.notificationId} ma i suoi metadati non pubblicano notification_endpoint${options.endpointRequired ? ", OBBLIGATORIO in IT-Wallet 1.4.7 (vedi CI_008)" : ""}, quindi lo strumento non ha potuto inviare la Notification Request`;
    }
    if (options.endpointRequired) {
      return "non raggiunto: i metadati del Credential Issuer non pubblicano notification_endpoint, OBBLIGATORIO in IT-Wallet 1.4.7 (vedi CI_008), quindi la Notification Request non può essere verificata";
    }
  }
  if (!options.notificationId) {
    return notApplicable(
      "il Credential Issuer non ha restituito un notification_id nella Credential Response (OPZIONALE in IT-Wallet 1.4.7): la Notification Request non si applica",
    );
  }
  return `non raggiunto: il Credential Issuer ha restituito il notification_id ${options.notificationId} e pubblica notification_endpoint, ma la Notification Request non ha prodotto una risposta (vedi il log dell'esecuzione)`;
}

/**
 * Issues one credential with the suite's orchestrator to learn whether the
 * Issuer uses the optional features a suite that is not enabled would test.
 *
 * @param orchestrator - The suite's orchestrator
 * @returns What the Issuer did, or undefined when the issuance failed
 */
export async function probeOptionalIssuance(
  orchestrator: Pick<WalletIssuanceOrchestratorFlow, "issuance">,
): Promise<OptionalIssuanceProbe | undefined> {
  try {
    const result = await orchestrator.issuance();
    if (!result.success) return undefined;
    const credentialResponse = result.credentialResponse?.response;
    return {
      notificationId: getCredentialResponseNotificationId(credentialResponse),
      refreshTokenIssued: Boolean(
        result.tokenResponse?.response?.refresh_token,
      ),
      transactionId: getCredentialResponseTransactionId(credentialResponse),
    };
  } catch {
    return undefined;
  }
}

export function reissuanceSkipNote(
  notConfiguredReason: string,
  probe: OptionalIssuanceProbe | undefined,
): string {
  if (!probe) {
    return `non è stato possibile stabilire se il Credential Issuer rilascia refresh token: l'emissione di prova di questa suite non è riuscita (vedi i controlli delle altre suite); ${notConfiguredReason}`;
  }
  if (probe.refreshTokenIssued) {
    const saved = probe.notificationId
      ? ` (questa esecuzione ha salvato la Credential Response con notification_id ${probe.notificationId})`
      : "";
    return notConfigured(
      `il Credential Issuer ha rilasciato un refresh_token nella Token Response, quindi i controlli di riemissione si applicano: per valutarli impostare issuance.notification_id_reissuance (--notification-id-reissuance) e issuance.credential_configuration_id_reissuance (--credential-configuration-id-reissuance)${saved}`,
    );
  }
  // IT-Wallet 1.4.7 credential-issuance-endpoint.rst, Token Response
  // refresh_token: "OPTIONAL".
  return notApplicableUnlessObserved(
    "refresh_token",
    "il Credential Issuer non ha rilasciato un refresh_token nella Token Response (OPZIONALE in IT-Wallet 1.4.7): i controlli di riemissione con refresh token non si applicano",
  );
}

export function reissuanceSuiteNotConfiguredReason(
  issuance: Config["issuance"],
): string | undefined {
  const missing = [
    issuance.notification_id_reissuance
      ? undefined
      : "issuance.notification_id_reissuance (--notification-id-reissuance, CONFIG_NOTIFICATION_ID_REISSUANCE)",
    issuance.credential_configuration_id_reissuance
      ? undefined
      : "issuance.credential_configuration_id_reissuance (--credential-configuration-id-reissuance, CONFIG_CREDENTIAL_CONFIGURATION_ID_REISSUANCE)",
  ].filter((name): name is string => name !== undefined);

  return missing.length > 0
    ? `la suite di riemissione con refresh token richiede ${missing.join(" e ")}, che questa esecuzione non imposta`
    : undefined;
}
