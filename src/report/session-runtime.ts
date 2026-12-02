import type { RunObservation } from "@/report/check-notes";
import type { Phase } from "@/report/types";

import { openDb, resolveDbPath } from "@/report/db";
import {
  addSessionDeclaredFormat,
  addSessionObservation,
  getLatestOpenSessionId,
  updateSessionEntityName,
  updateSessionOfferedConfigurations,
  updateSessionTarget,
} from "@/report/session-store";

/**
 * What an issuance shows about OPTIONAL features: a refresh_token in the
 * Token Response, a transaction_id in the Credential Response.
 */
export function issuanceObservations(options: {
  credentialResponse?: unknown;
  tokenResponse?: unknown;
}): RunObservation[] {
  const has = (value: unknown, key: string) =>
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)[key] === "string" &&
    (value as Record<string, string>)[key] !== "";
  return [
    has(options.tokenResponse, "refresh_token") ? "refresh_token" : undefined,
    has(options.credentialResponse, "transaction_id")
      ? "transaction_id"
      : undefined,
  ].filter((name): name is RunObservation => name !== undefined);
}

/**
 * Records the format a credential configuration declares with the open
 * issuance session, the first time a suite reads it, so that each
 * data-model suite decides on the same format.
 *
 * @returns The format recorded first in this run, or undefined when no
 *   issuance run is open
 */
export function recordSessionDeclaredFormat(
  configurationId: string,
  format: string | undefined,
): string | undefined {
  if (format === undefined) return undefined;
  const db = openDb(resolveDbPath());

  try {
    const sessionId = getLatestOpenSessionId(db, "issuance");
    return sessionId
      ? addSessionDeclaredFormat(db, sessionId, configurationId, format)
      : undefined;
  } finally {
    db.close();
  }
}

export function recordSessionEntityNameFromEntityConfiguration(
  phase: Phase,
  entityStatementClaims: unknown,
): void {
  const db = openDb(resolveDbPath());

  try {
    const sessionId = getLatestOpenSessionId(db, phase);
    if (!sessionId) {
      return;
    }

    const entityName = resolveEntityNameFromEntityConfiguration(
      phase,
      entityStatementClaims,
    );

    if (!entityName) {
      return;
    }

    updateSessionEntityName(db, sessionId, entityName);
  } finally {
    db.close();
  }
}

/**
 * Records the observations with the open session of this phase, so that
 * the reporter can tell whether an optional suite applies to the target.
 */
export function recordSessionObservations(
  phase: Phase,
  observations: readonly RunObservation[],
): void {
  if (observations.length === 0) return;
  const db = openDb(resolveDbPath());

  try {
    const sessionId = getLatestOpenSessionId(db, phase);
    if (!sessionId) return;
    for (const name of observations) {
      addSessionObservation(db, sessionId, name);
    }
  } finally {
    db.close();
  }
}

/**
 * Records the credential configurations the Issuer metadata offers, so that
 * the report can name the ones the run did not verify.
 */
export function recordSessionOfferedConfigurations(
  ids: readonly string[],
): void {
  if (ids.length === 0) return;
  const db = openDb(resolveDbPath());

  try {
    const sessionId = getLatestOpenSessionId(db, "issuance");
    if (sessionId) updateSessionOfferedConfigurations(db, sessionId, ids);
  } finally {
    db.close();
  }
}

/**
 * Records the Relying Party client_id with the open presentation session.
 */
export function recordSessionTarget(phase: Phase, target: string): void {
  const db = openDb(resolveDbPath());

  try {
    const sessionId = getLatestOpenSessionId(db, phase);
    if (sessionId) updateSessionTarget(db, sessionId, target);
  } finally {
    db.close();
  }
}

export function resolveEntityNameFromEntityConfiguration(
  phase: Phase,
  entityStatementClaims: unknown,
): string | undefined {
  const claims = getRecord(entityStatementClaims);
  if (!claims) {
    return undefined;
  }

  const metadata = getRecord(claims.metadata);
  const federationEntity = getRecord(metadata?.federation_entity);

  if (phase === "issuance") {
    const credentialIssuer = getRecord(metadata?.openid_credential_issuer);

    return (
      getDisplayName(credentialIssuer?.display) ??
      getString(federationEntity?.organization_name) ??
      getString(claims.iss) ??
      getString(claims.sub)
    );
  }

  const credentialVerifier = getRecord(metadata?.openid_credential_verifier);

  return (
    getString(credentialVerifier?.client_name) ??
    getString(federationEntity?.organization_name) ??
    getString(claims.iss) ??
    getString(claims.sub)
  );
}

function getDisplayName(display: unknown): string | undefined {
  if (!Array.isArray(display)) {
    return undefined;
  }

  for (const entry of display) {
    const name = getString(getRecord(entry)?.name);
    if (name !== undefined) {
      return name;
    }
  }

  return undefined;
}

function getRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  return value as Record<string, unknown>;
}

function getString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
