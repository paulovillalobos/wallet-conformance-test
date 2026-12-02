import { notApplicable, notConfigured, skipWhen } from "@/report/check-notes";
import {
  type CredentialRequestExecuteResponse,
  getCredentialResponseTransactionId,
} from "@/step/issuance";

// Skip notes shared by the conformance suites (src/report/check-notes.ts).

export const trustAnchorNotVerified = notConfigured(
  "trust_anchor.verify = false: per valutarlo impostare trust_anchor.verify = true (--trust-anchor-verify true, CONFIG_TRUST_ANCHOR_VERIFY) con il Trust Anchor della soluzione sotto verifica in trust.federation_trust_anchors",
);

export const skippedInCi = notConfigured(
  "saltato perché la variabile d'ambiente CI è true: per valutarlo eseguire senza CI=true",
);

// Credential Issuers "MAY support" the Third-Party Initiated Flow
// (credential-issuance-low-level.rst), but the Issuer metadata does not say
// whether one does: without an offer to test, or the operator's statement
// that the Issuer has none, the checks stay blocking.
export const credentialOfferNotConfigured = notConfigured(
  "nessuna Credential Offer configurata: il Third-Party Initiated Flow, basato sulla Credential Offer, è facoltativo per il Credential Issuer (IT-Wallet 1.4.7, credential-issuance-low-level.rst: «the Credential Issuers MAY support»), ma i metadati del Credential Issuer non indicano se lo supporta; per valutarlo impostare issuance.credential_offer_uri (--credential-offer-uri, CONFIG_CREDENTIAL_OFFER_URI) con una Credential Offer del Credential Issuer, oppure issuance.credential_offer = unsupported se il Credential Issuer non ne emette",
);

export const credentialOfferUnsupported = notApplicable(
  "l'operatore dichiara che il Credential Issuer non emette Credential Offer (issuance.credential_offer = unsupported): il Third-Party Initiated Flow, basato sulla Credential Offer, è facoltativo per il Credential Issuer (IT-Wallet 1.4.7, credential-issuance-low-level.rst: «the Credential Issuers MAY support»)",
);

/**
 * Skips the Credential Offer checks (CI_010, CI_012, CI_013) unless an offer
 * is configured: NOT_APPLICABLE when the operator states that the Issuer has
 * none, NOT_CONFIGURED otherwise.
 */
export function credentialOfferSkip(issuance: {
  credential_offer?: string;
  credential_offer_uri?: string;
}): ReturnType<typeof skipWhen> {
  if (issuance.credential_offer_uri) return skipWhen(false, "");
  return skipWhen(
    true,
    issuance.credential_offer === "unsupported"
      ? credentialOfferUnsupported
      : credentialOfferNotConfigured,
  );
}

/**
 * A Credential Response with a transaction_id (deferred issuance) carries
 * no credential: the checks of the issued credential are not reached.
 *
 * @param transactionId - The transaction_id of the Credential Response
 */
export function deferredCredentialNote(transactionId: string): string {
  return `non raggiunto: il Credential Issuer ha risposto con un transaction_id (${transactionId}, emissione differita), quindi la Credential Response non contiene la credenziale da verificare`;
}

/**
 * A requirement IT-Wallet sets for one kind of credential only.
 *
 * @param configurationId - The credential configuration under test
 * @param declaredType - The vct or doctype it declares, if any
 * @param scope - The credentials the requirement applies to
 */
export function notForCredential(
  configurationId: string,
  declaredType: string | undefined,
  scope: string,
): string {
  return notApplicable(
    `requisito ${scope}: la configurazione ${configurationId} sotto verifica dichiara il tipo ${declaredType ?? "(nessun vct o doctype)"}`,
  );
}

/**
 * A requirement the wallet version under test does not define.
 *
 * @param version - The configured wallet_version, e.g. "V1_0"
 * @param requirement - What the version lacks
 */
export function notInWalletVersion(
  version: string,
  requirement: string,
): string {
  return notApplicable(
    `${requirement}: non previsto da IT-Wallet ${version.replace("V", "").replace("_", ".")}`,
  );
}

/**
 * Skips a check of the issued credential, with deferredCredentialNote,
 * when the Credential Response is deferred, before the check parses it.
 *
 * @param response - The Credential Response
 * @param skip - The test context's skip
 */
export function skipWhenDeferred(
  response: CredentialRequestExecuteResponse | undefined,
  skip: (note: string) => void,
): void {
  const transactionId = getCredentialResponseTransactionId(response);
  if (transactionId) skip(deferredCredentialNote(transactionId));
}
