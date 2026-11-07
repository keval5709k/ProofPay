/**
 * ProofPay — Database Layer (SQLite via better-sqlite3)
 *
 * Implements SQLite schema per Spec Section 6:
 * - projects
 * - milestones
 * - submissions
 * - events (append-only ledger)
 */

import Database from "better-sqlite3";
import path from "node:path";
import dotenv from "dotenv";

dotenv.config();

let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  sow_text TEXT NOT NULL,
  budget_usd REAL NOT NULL,
  auto_release INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  criteria_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  paypal_order_id TEXT,
  paypal_authorization_id TEXT,
  paypal_capture_id TEXT,
  authorized_at TEXT,
  captured_at TEXT,
  last_verdict_json TEXT
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  verdict_json TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  milestone_id TEXT,
  type TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_milestones_project_id ON milestones(project_id);
CREATE INDEX IF NOT EXISTS idx_submissions_milestone_id ON submissions(milestone_id);
CREATE INDEX IF NOT EXISTS idx_events_project_id ON events(project_id);
`;

export function initDb(dbPath = process.env.DB_PATH || "./proofpay.db") {
  if (db) {
    try {
      db.close();
    } catch {
      // Ignore error if already closed
    }
  }

  db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  if (dbPath !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }

  db.exec(SCHEMA);
  return db;
}

export function getDb() {
  if (!db) {
    return initDb();
  }
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

export function resetDb() {
  const database = getDb();
  database.exec(`
    DROP TABLE IF EXISTS events;
    DROP TABLE IF EXISTS submissions;
    DROP TABLE IF EXISTS milestones;
    DROP TABLE IF EXISTS projects;
  `);
  database.exec(SCHEMA);
  return database;
}

