import type { DatabaseSync } from "node:sqlite";

import { randomUUID } from "node:crypto";

import type {
  ConformanceCheck,
  ConformanceSession,
  Phase,
} from "@/report/types";

export interface SessionSummary {
  checksPerformed: number;
  closedAt?: string;
  flowType?: string;
  phase: Phase;
  runId: string;
  startedAt: string;
  status: "FAILED" | "INCOMPLETE" | "OPEN" | "PASSED";
}

interface CheckRow {
  description: string;
  error_message: null | string;
  phase: ConformanceCheck["phase"];
  requirement_id: string;
  result: ConformanceCheck["result"];
  timestamp: string;
}

interface SessionRow {
  closed_at: null | string;
  credential_configuration_ids: null | string;
  declarations: null | string;
  entity_name: null | string;
  flow_type: "cross-device" | "same-device" | null;
  id: string;
  offered_configuration_ids: null | string;
  organization_name: null | string;
  phase: Phase;
  selection: null | string;
  started_at: string;
  status: "FAILED" | "INCOMPLETE" | "OPEN" | "PASSED";
  target: null | string;
  tool_version: null | string;
  trust_anchor_verify: "false" | "true" | null;
  wallet_version: null | string;
}

/**
 * Records the format a credential configuration declares, unless the
 * session has one for it already.
 *
 * @returns The format the session recorded first for the configuration
 */
export function addSessionDeclaredFormat(
  db: DatabaseSync,
  sessionId: string,
  configurationId: string,
  format: string,
): string {
  db.prepare(
    "INSERT OR IGNORE INTO declared_formats (session_id, configuration_id, format) VALUES (?, ?, ?)",
  ).run(sessionId, configurationId, format);
  const row = db
    .prepare(
      "SELECT format FROM declared_formats WHERE session_id = ? AND configuration_id = ?",
    )
    .get(sessionId, configurationId) as { format: string };
  return row.format;
}

/**
 * Records that the run saw the target do something (e.g. "refresh_token");
 * see readObservationCondition in src/report/check-notes.ts.
 */
export function addSessionObservation(
  db: DatabaseSync,
  sessionId: string,
  name: string,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO observations (session_id, name) VALUES (?, ?)",
  ).run(sessionId, name);
}

/** @returns The id of the stored check. */
export function appendCheck(
  db: DatabaseSync,
  sessionId: string,
  check: ConformanceCheck,
): string {
  const id = randomUUID();
  db.prepare(
    `
      INSERT INTO checks (
        id,
        session_id,
        requirement_id,
        description,
        phase,
        result,
        timestamp,
        error_message
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    id,
    sessionId,
    check.requirementId,
    check.description,
    check.phase,
    check.result,
    check.timestamp,
    check.errorMessage ?? null,
  );
  return id;
}

export function closeSession(
  db: DatabaseSync,
  sessionId: string,
  status: "FAILED" | "INCOMPLETE" | "PASSED",
  closedAt: string,
  selection?: string,
): void {
  db.prepare(
    `
      UPDATE sessions
      SET status = ?, closed_at = ?, selection = ?
      WHERE id = ?
    `,
  ).run(status, closedAt, selection ?? null, sessionId);
}

export function createSession(
  db: DatabaseSync,
  session: Omit<ConformanceSession, "checks">,
): void {
  db.prepare(
    `
      INSERT INTO sessions (
        id,
        started_at,
        closed_at,
        credential_configuration_ids,
        declarations,
        entity_name,
        flow_type,
        organization_name,
        phase,
        status,
        tool_version,
        trust_anchor_verify,
        wallet_version
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    session.id,
    session.startedAt,
    session.closedAt ?? null,
    session.credentialConfigurationIds?.join(", ") ?? null,
    session.declarations?.join("; ") ?? null,
    session.entityName,
    session.flowType ?? null,
    session.organizationName ?? null,
    session.phase,
    session.status,
    session.toolVersion ?? null,
    session.trustAnchorVerify === undefined
      ? null
      : String(session.trustAnchorVerify),
    session.walletVersion ?? null,
  );
}

export function getLatestOpenSessionId(
  db: DatabaseSync,
  phase: Phase,
): string | undefined {
  const row = db
    .prepare(
      `
        SELECT id
        FROM sessions
        WHERE phase = ? AND status = 'OPEN'
        ORDER BY started_at DESC, id DESC
        LIMIT 1
      `,
    )
    .get(phase) as undefined | { id: string };

  return row?.id;
}
export function getLatestSessionId(db: DatabaseSync): string | undefined {
  const row = db
    .prepare(
      `
        SELECT id
        FROM sessions
        ORDER BY started_at DESC, id DESC
        LIMIT 1
      `,
    )
    .get() as undefined | { id: string };

  return row?.id;
}

export function getSession(
  db: DatabaseSync,
  sessionId: string,
): ConformanceSession | undefined {
  const sessionRow = db
    .prepare(
      `
        SELECT id, started_at, closed_at, credential_configuration_ids, declarations, entity_name, flow_type, offered_configuration_ids, organization_name, phase, selection, status, target, tool_version, trust_anchor_verify, wallet_version
        FROM sessions
        WHERE id = ?
      `,
    )
    .get(sessionId) as SessionRow | undefined;

  if (!sessionRow) {
    return undefined;
  }

  const checksRows = db
    .prepare(
      `
        SELECT
          requirement_id,
          description,
          phase,
          result,
          timestamp,
          error_message
        FROM checks
        WHERE session_id = ?
        ORDER BY timestamp ASC
      `,
    )
    .all(sessionId) as unknown as CheckRow[];

  return {
    checks: checksRows.map((check) => ({
      description: check.description,
      errorMessage: check.error_message ?? undefined,
      phase: check.phase,
      requirementId: check.requirement_id,
      result: check.result,
      timestamp: check.timestamp,
    })),
    closedAt: sessionRow.closed_at ?? undefined,
    credentialConfigurationIds:
      sessionRow.credential_configuration_ids?.split(", ") ?? undefined,
    declarations: sessionRow.declarations?.split("; ") ?? undefined,
    entityName: sessionRow.entity_name ?? "-",
    flowType: sessionRow.flow_type ?? undefined,
    id: sessionRow.id,
    offeredConfigurationIds:
      sessionRow.offered_configuration_ids?.split(", ") ?? undefined,
    organizationName: sessionRow.organization_name ?? undefined,
    phase: sessionRow.phase,
    selection: sessionRow.selection ?? undefined,
    startedAt: sessionRow.started_at,
    status: sessionRow.status,
    target: sessionRow.target ?? undefined,
    toolVersion: sessionRow.tool_version ?? undefined,
    trustAnchorVerify:
      sessionRow.trust_anchor_verify === null
        ? undefined
        : sessionRow.trust_anchor_verify === "true",
    walletVersion: sessionRow.wallet_version ?? undefined,
  };
}

export function getSessionObservations(
  db: DatabaseSync,
  sessionId: string,
): string[] {
  return (
    db
      .prepare("SELECT name FROM observations WHERE session_id = ?")
      .all(sessionId) as { name: string }[]
  ).map((row) => row.name);
}

export function listSessions(db: DatabaseSync): SessionSummary[] {
  const rows = db
    .prepare(
      `
        SELECT
          s.id,
          s.started_at,
          s.closed_at,
          s.status,
          s.phase,
          s.flow_type,
          COUNT(c.id) AS checks_performed
        FROM sessions s
        LEFT JOIN checks c ON c.session_id = s.id
        GROUP BY s.id, s.started_at, s.closed_at, s.status, s.phase, s.flow_type
        ORDER BY s.started_at DESC
      `,
    )
    .all() as {
    checks_performed: number;
    closed_at: null | string;
    flow_type: null | string;
    id: string;
    phase: Phase;
    started_at: string;
    status: "FAILED" | "INCOMPLETE" | "OPEN" | "PASSED";
  }[];

  return rows.map((row) => ({
    checksPerformed: row.checks_performed,
    closedAt: row.closed_at ?? undefined,
    flowType: row.flow_type ?? undefined,
    phase: row.phase,
    runId: row.id,
    startedAt: row.started_at,
    status: row.status,
  }));
}

export function updateCheckResult(
  db: DatabaseSync,
  checkId: string,
  result: ConformanceCheck["result"],
  errorMessage: string,
): void {
  db.prepare(
    "UPDATE checks SET result = ?, error_message = ? WHERE id = ?",
  ).run(result, errorMessage, checkId);
}

export function updateSessionEntityName(
  db: DatabaseSync,
  sessionId: string,
  entityName: string,
): void {
  db.prepare(
    `
      UPDATE sessions
      SET entity_name = ?
      WHERE id = ?
    `,
  ).run(entityName, sessionId);
}

export function updateSessionOfferedConfigurations(
  db: DatabaseSync,
  sessionId: string,
  ids: readonly string[],
): void {
  db.prepare(
    "UPDATE sessions SET offered_configuration_ids = ? WHERE id = ?",
  ).run(ids.join(", "), sessionId);
}

export function updateSessionTarget(
  db: DatabaseSync,
  sessionId: string,
  target: string,
): void {
  db.prepare("UPDATE sessions SET target = ? WHERE id = ?").run(
    target,
    sessionId,
  );
}
