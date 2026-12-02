/**
 * Prefixes that mark why a check did not run: `skip(notApplicable(reason))`
 * when the target does not use the OPTIONAL feature the check needs,
 * `skip(notConfigured(reason))` when the run's configuration left it out.
 */
const notApplicablePrefix = "not applicable: ";
const notConfiguredPrefix = "not configured: ";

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
