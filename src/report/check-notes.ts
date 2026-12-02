/**
 * Skip notes that tell the reporter why a check did not run:
 * `skip(notApplicable(reason))` is stored as NOT_APPLICABLE,
 * `skip(notConfigured(reason))` as NOT_CONFIGURED (the reason says what to
 * set), any other skip as NOT_REACHED. A static skip declares its note with
 * `skipWhen(condition, note)`; a test skipped by its options with no note was
 * left out by a test selection. See src/report/verdict.ts.
 */
const notApplicablePrefix = "not applicable: ";
const notConfiguredPrefix = "not configured: ";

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

export function notConfigured(reason: string): string {
  return `${notConfiguredPrefix}${reason}`;
}

/**
 * Test options that skip the test when `condition` holds and give the
 * reporter the note a runtime `skip(note)` would have given.
 *
 * @param condition - Skip the test when true
 * @param note - A notApplicable() / notConfigured() note, or a plain reason
 */
export function skipWhen(
  condition: boolean,
  note: string,
): { meta: { skipNote?: string }; skip: boolean } {
  return { meta: condition ? { skipNote: note } : {}, skip: condition };
}
