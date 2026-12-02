/**
 * Skip notes that tell the reporter why a check did not run:
 * `skip(notApplicable(reason))` is stored as NOT_APPLICABLE,
 * `skip(notConfigured(reason))` as NOT_CONFIGURED (the reason says what to
 * set), any other skip as NOT_REACHED. A static skip declares its note with
 * `skipWhen(condition, note)`; a test skipped by its options with no note was
 * left out by a test selection. See src/report/verdict.ts.
 */
import type { TestOptions } from "vitest";

const notApplicablePrefix = "not applicable: ";
const notConfiguredPrefix = "not configured: ";
const observationMarker = /^\[(refresh_token|transaction_id)\] /;

/**
 * What the Issuer did somewhere in the run that makes an OPTIONAL feature
 * apply to it, with what to set to assess the checks of that feature.
 */
const observedFeatureReasons = {
  refresh_token:
    "in questa esecuzione il Credential Issuer ha rilasciato un refresh_token in una Token Response, quindi i controlli di riemissione si applicano: per valutarli impostare issuance.notification_id_reissuance (--notification-id-reissuance) e issuance.credential_configuration_id_reissuance (--credential-configuration-id-reissuance)",
  transaction_id:
    "in questa esecuzione il Credential Issuer ha risposto con un transaction_id (emissione differita), quindi i controlli del Deferred Flow si applicano: per valutarli impostare issuance.transaction_id_deferred (--transaction-id, CONFIG_TRANSACTION_ID)",
};

export type RunObservation = keyof typeof observedFeatureReasons;

/**
 * The note `skipWhen` stored in a test's or suite's metadata (Vitest's
 * `meta` test option, which reporters read back), if it skipped it.
 *
 * @param meta - `meta()` of a test case or suite
 */
export function getSkipWhenNote(meta: object): string | undefined {
  const note = (meta as { skipNote?: unknown }).skipNote;
  return typeof note === "string" && note.length > 0 ? note : undefined;
}

export function isNotApplicableNote(note: string | undefined): boolean {
  return note?.startsWith(notApplicablePrefix) ?? false;
}

export function isNotConfiguredNote(note: string | undefined): boolean {
  return note?.startsWith(notConfiguredPrefix) ?? false;
}

export function notApplicable(reason: string): string {
  return `${notApplicablePrefix}${reason}`;
}

/**
 * NOT_APPLICABLE unless the run observed the Issuer using the feature in
 * another suite; the reporter then stores the check as NOT_CONFIGURED.
 */
export function notApplicableUnlessObserved(
  observation: RunObservation,
  reason: string,
): string {
  return notApplicable(`[${observation}] ${reason}`);
}

export function notConfigured(reason: string): string {
  return `${notConfiguredPrefix}${reason}`;
}

/**
 * The reason of a note as the report shows it, without the prefix that
 * tells the reporter its state.
 */
export function noteReason(note: string): string {
  for (const prefix of [notApplicablePrefix, notConfiguredPrefix]) {
    if (note.startsWith(prefix)) return note.slice(prefix.length);
  }
  return note;
}

export function observedFeatureNote(observation: RunObservation): string {
  return notConfigured(observedFeatureReasons[observation]);
}

/**
 * The observation a notApplicableUnlessObserved() note depends on, and the
 * note without it.
 */
export function readObservationCondition(
  note: string,
): undefined | { note: string; observation: RunObservation } {
  if (!isNotApplicableNote(note)) return undefined;
  const reason = note.slice(notApplicablePrefix.length);
  const match = observationMarker.exec(reason);
  if (!match) return undefined;
  return {
    note: notApplicable(reason.slice(match[0].length)),
    observation: match[1] as RunObservation,
  };
}

/**
 * Test options that skip the test when `condition` holds and give the
 * reporter the note a runtime `skip(note)` would have given, in the test's
 * metadata (Vitest's documented `meta` option, which reporters read back
 * with `meta()`; see getSkipWhenNote).
 *
 * @param condition - Skip the test when true
 * @param note - A notApplicable() / notConfigured() note, or a plain reason
 */
export function skipWhen(
  condition: boolean,
  note: string,
): Pick<TestOptions, "meta" | "skip"> {
  const meta: Record<string, string> = condition ? { skipNote: note } : {};
  return { meta: meta as TestOptions["meta"], skip: condition };
}
