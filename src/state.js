/**
 * ProofPay — State Machine & Money Rules (Spec Sections 5 & 9)
 *
 * Enforces the milestone lifecycle state machine:
 * DRAFT -> AWAITING_FUNDING -> FUNDED -> SUBMITTED -> [RELEASED, AWAITING_CLIENT, REVISION_REQUESTED, NEEDS_HUMAN_REVIEW, VOIDED]
 *
 * Money Safety Rules:
 * 1. Invalid transitions return HTTP 409 error.
 * 2. Atomic status-flip updates using SQLite transaction/guard.
 * 3. Captures allowed only with valid authorization and without existing capture ID.
 */

import crypto from "node:crypto";
import { getDb } from "./db.js";

export const STATUS = Object.freeze({
  DRAFT: "DRAFT",
  AWAITING_FUNDING: "AWAITING_FUNDING",
  FUNDED: "FUNDED",
  SUBMITTED: "SUBMITTED",
  RELEASED: "RELEASED",
  AWAITING_CLIENT: "AWAITING_CLIENT",
  REVISION_REQUESTED: "REVISION_REQUESTED",
  NEEDS_HUMAN_REVIEW: "NEEDS_HUMAN_REVIEW",
  VOIDED: "VOIDED"
});

export const TRANSITIONS = Object.freeze({
  [STATUS.DRAFT]: [STATUS.AWAITING_FUNDING],
  [STATUS.AWAITING_FUNDING]: [STATUS.FUNDED],
  [STATUS.FUNDED]: [STATUS.SUBMITTED, STATUS.VOIDED],
  [STATUS.SUBMITTED]: [
    STATUS.RELEASED,
    STATUS.AWAITING_CLIENT,
    STATUS.REVISION_REQUESTED,
    STATUS.NEEDS_HUMAN_REVIEW
  ],
  [STATUS.REVISION_REQUESTED]: [STATUS.SUBMITTED],
  [STATUS.AWAITING_CLIENT]: [STATUS.RELEASED, STATUS.VOIDED],
  [STATUS.NEEDS_HUMAN_REVIEW]: [STATUS.RELEASED, STATUS.VOIDED],
  [STATUS.RELEASED]: [],
  [STATUS.VOIDED]: []
});

export function canTransition(fromStatus, toStatus) {
  const allowed = TRANSITIONS[fromStatus];
  if (!allowed) return false;
  return allowed.includes(toStatus);
}

export class StateConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateConflictError";
    this.status = 409;
    this.statusCode = 409;
  }
}

export function logEvent({ project_id, milestone_id = null, type, payload = {} }) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO events (project_id, milestone_id, type, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(
    project_id,
    milestone_id,
    type,
    JSON.stringify(payload),
    new Date().toISOString()
  );
}

export function getEvents(projectId) {
  const db = getDb();
  return db
    .prepare("SELECT * FROM events WHERE project_id = ? ORDER BY id ASC")
    .all(projectId)
    .map((e) => ({
      ...e,
      payload: e.payload_json ? JSON.parse(e.payload_json) : null
    }));
}

export function createProject({
  id = crypto.randomUUID(),
  title,
  sow_text,
  budget_usd,
  auto_release = 1
}) {
  const db = getDb();
  const createdAt = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO projects (id, title, sow_text, budget_usd, auto_release, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(id, title, sow_text, budget_usd, auto_release ? 1 : 0, createdAt);
  
  logEvent({
    project_id: id,
    type: "PROJECT_CREATED",
    payload: { title, budget_usd, auto_release }
  });

  return getProject(id);
}

export function getProject(id) {
  const db = getDb();
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
}

export function listProjects() {
  const db = getDb();
  return db.prepare("SELECT * FROM projects ORDER BY created_at DESC").all();
}

export function addMilestone({
  id = crypto.randomUUID(),
  project_id,
  idx,
  title,
  description = "",
  amount_usd,
  criteria_json,
  status = STATUS.DRAFT,
  attempts = 0,
  paypal_order_id = null,
  paypal_authorization_id = null,
  paypal_capture_id = null,
  authorized_at = null,
  captured_at = null,
  last_verdict_json = null
}) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO milestones (
      id, project_id, idx, title, description, amount_usd, criteria_json,
      status, attempts, paypal_order_id, paypal_authorization_id,
      paypal_capture_id, authorized_at, captured_at, last_verdict_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    id,
    project_id,
    idx,
    title,
    description,
    amount_usd,
    typeof criteria_json === "string" ? criteria_json : JSON.stringify(criteria_json),
    status,
    attempts,
    paypal_order_id,
    paypal_authorization_id,
    paypal_capture_id,
    authorized_at,
    captured_at,
    last_verdict_json
  );

  return getMilestone(id);
}

export function getMilestone(id) {
  const db = getDb();
  return db.prepare("SELECT * FROM milestones WHERE id = ?").get(id);
}

/**
 * A server can be stopped while an upstream AI request is in progress. The
 * prior request can no longer complete after restart, so unlock those
 * transient SUBMITTED milestones. The attempt count identifies their prior
 * state: first attempt came from FUNDED; a later attempt came from
 * REVISION_REQUESTED. The in-flight attempt is also removed, matching the
 * normal error path, so an interrupted provider request does not consume a
 * freelancer's revision opportunity.
 */
export function recoverInterruptedSubmissions() {
  const db = getDb();
  const interrupted = db
    .prepare("SELECT id, project_id, attempts FROM milestones WHERE status = ?")
    .all(STATUS.SUBMITTED);

  const recover = db.transaction(() => {
    for (const milestone of interrupted) {
      const restoredStatus = milestone.attempts > 1
        ? STATUS.REVISION_REQUESTED
        : STATUS.FUNDED;
      const restoredAttempts = Math.max(0, milestone.attempts - 1);
      db.prepare("UPDATE milestones SET status = ?, attempts = ? WHERE id = ? AND status = ?")
        .run(restoredStatus, restoredAttempts, milestone.id, STATUS.SUBMITTED);
      logEvent({
        project_id: milestone.project_id,
        milestone_id: milestone.id,
        type: "SUBMISSION_RECOVERED_AFTER_RESTART",
        payload: { restoredTo: restoredStatus, restoredAttempts }
      });
    }
  });

  recover();
  return interrupted.length;
}

export function getProjectWithMilestones(projectId) {
  const project = getProject(projectId);
  if (!project) return null;

  const db = getDb();
  const milestones = db
    .prepare("SELECT * FROM milestones WHERE project_id = ? ORDER BY idx ASC")
    .all(projectId)
    .map((m) => ({
      ...m,
      criteria: JSON.parse(m.criteria_json || "[]"),
      last_verdict: m.last_verdict_json ? JSON.parse(m.last_verdict_json) : null
    }));

  const events = getEvents(projectId);

  return {
    ...project,
    milestones,
    events
  };
}

/**
 * Atomic Milestone State Transition Guard (Section 5 & Money Rule 3)
 */
export function transitionMilestone(milestoneId, newStatus, updates = {}) {
  const db = getDb();

  return db.transaction(() => {
    const current = db.prepare("SELECT * FROM milestones WHERE id = ?").get(milestoneId);
    if (!current) {
      throw new Error(`Milestone not found: ${milestoneId}`);
    }

    if (!canTransition(current.status, newStatus)) {
      throw new StateConflictError(
        `Illegal transition from ${current.status} to ${newStatus} for milestone ${milestoneId}`
      );
    }

    // Money-Safety Rule 3: Capture to RELEASED checks
    if (newStatus === STATUS.RELEASED) {
      const authId = updates.paypal_authorization_id || current.paypal_authorization_id;
      if (!authId) {
        throw new Error(
          `Cannot capture milestone ${milestoneId} to RELEASED without an existing paypal_authorization_id.`
        );
      }

      if (current.paypal_capture_id && !updates.paypal_capture_id) {
        throw new StateConflictError(
          `Milestone ${milestoneId} already has a paypal_capture_id: ${current.paypal_capture_id}`
        );
      }
    }

    const merged = {
      paypal_order_id: updates.paypal_order_id !== undefined ? updates.paypal_order_id : current.paypal_order_id,
      paypal_authorization_id: updates.paypal_authorization_id !== undefined ? updates.paypal_authorization_id : current.paypal_authorization_id,
      paypal_capture_id: updates.paypal_capture_id !== undefined ? updates.paypal_capture_id : current.paypal_capture_id,
      authorized_at: updates.authorized_at !== undefined ? updates.authorized_at : current.authorized_at,
      captured_at: updates.captured_at !== undefined ? updates.captured_at : current.captured_at,
      attempts: updates.attempts !== undefined ? updates.attempts : current.attempts,
      last_verdict_json: updates.last_verdict_json !== undefined ? updates.last_verdict_json : current.last_verdict_json
    };

    // Atomic status-flip guard
    const stmt = db.prepare(`
      UPDATE milestones
      SET status = ?,
          paypal_order_id = ?,
          paypal_authorization_id = ?,
          paypal_capture_id = ?,
          authorized_at = ?,
          captured_at = ?,
          attempts = ?,
          last_verdict_json = ?
      WHERE id = ? AND status = ?
    `);

    const result = stmt.run(
      newStatus,
      merged.paypal_order_id,
      merged.paypal_authorization_id,
      merged.paypal_capture_id,
      merged.authorized_at,
      merged.captured_at,
      merged.attempts,
      merged.last_verdict_json,
      milestoneId,
      current.status
    );

    if (result.changes !== 1) {
      throw new StateConflictError(
        `Conflict: milestone ${milestoneId} state changed concurrently or update failed.`
      );
    }

    logEvent({
      project_id: current.project_id,
      milestone_id: milestoneId,
      type: `STATUS_${newStatus}`,
      payload: {
        from: current.status,
        to: newStatus,
        ...updates
      }
    });

    return getMilestone(milestoneId);
  })();
}

