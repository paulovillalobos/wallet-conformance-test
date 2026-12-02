import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { resolvePackageAssetPath } from "@/logic/runtime-paths";

export function openDb(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
  initSchema(db);
  return db;
}

export function resolveDbPath(): string {
  return resolvePackageAssetPath("data/wct.db");
}

/**
 * Adds columns that newer versions store on a session to a database created
 * by an older version (CREATE TABLE IF NOT EXISTS leaves it as it was).
 */
function addMissingSessionColumns(
  db: DatabaseSync,
  columns: Record<string, string>,
): void {
  const existing = new Set(
    (db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map(
      (column) => column.name,
    ),
  );
  for (const [name, type] of Object.entries(columns)) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
    }
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      started_at  TEXT NOT NULL,
      closed_at   TEXT,
      entity_name TEXT NOT NULL DEFAULT '-',
      phase       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'OPEN'
    );

    CREATE TABLE IF NOT EXISTS checks (
      id             TEXT PRIMARY KEY,
      session_id     TEXT NOT NULL REFERENCES sessions(id),
      requirement_id TEXT NOT NULL,
      description    TEXT NOT NULL,
      phase          TEXT NOT NULL,
      result         TEXT NOT NULL,
      timestamp      TEXT NOT NULL,
      error_message  TEXT
    );

    CREATE TABLE IF NOT EXISTS observations (
      session_id TEXT NOT NULL REFERENCES sessions(id),
      name       TEXT NOT NULL,
      PRIMARY KEY (session_id, name)
    );

    CREATE TABLE IF NOT EXISTS declared_formats (
      session_id       TEXT NOT NULL REFERENCES sessions(id),
      configuration_id TEXT NOT NULL,
      format           TEXT NOT NULL,
      PRIMARY KEY (session_id, configuration_id)
    );
  `);
  addMissingSessionColumns(db, {
    credential_configuration_ids: "TEXT",
    declarations: "TEXT",
    flow_type: "TEXT",
    offered_configuration_ids: "TEXT",
    organization_name: "TEXT",
    selection: "TEXT",
    target: "TEXT",
    tool_version: "TEXT",
    trust_anchor_verify: "TEXT",
    wallet_version: "TEXT",
  });
}
