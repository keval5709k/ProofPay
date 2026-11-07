/**
 * ProofPay — State Machine & Money Safety Unit Tests (Phase 3)
 *
 * Verifies:
 * - Legal state transitions per Section 5 state diagram
 * - Illegal transitions throw / return 409 error
 * - Status-flip guards (atomic transitions)
 * - Double-capture prevention
 * - Transition requirements (e.g. capture requires authorization ID)
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { initDb, getDb, resetDb } from "../src/db.js";
import {
  STATUS,
  canTransition,
  transitionMilestone,
  createProject,
  addMilestone,
  logEvent
} from "../src/state.js";

describe("State Machine & Transition Rules (Section 5)", () => {
  beforeEach(() => {
    // Use an in-memory database for clean isolation
    initDb(":memory:");
  });

  test("Allows legal milestone transitions across full happy path", () => {
    // DRAFT -> AWAITING_FUNDING
    assert.equal(canTransition(STATUS.DRAFT, STATUS.AWAITING_FUNDING), true);

    // AWAITING_FUNDING -> FUNDED
    assert.equal(canTransition(STATUS.AWAITING_FUNDING, STATUS.FUNDED), true);

    // FUNDED -> SUBMITTED
    assert.equal(canTransition(STATUS.FUNDED, STATUS.SUBMITTED), true);

    // SUBMITTED -> RELEASED (auto-release pass)
    assert.equal(canTransition(STATUS.SUBMITTED, STATUS.RELEASED), true);

    // SUBMITTED -> AWAITING_CLIENT (manual release or low confidence)
    assert.equal(canTransition(STATUS.SUBMITTED, STATUS.AWAITING_CLIENT), true);

    // SUBMITTED -> REVISION_REQUESTED (fail on attempt 1)
    assert.equal(canTransition(STATUS.SUBMITTED, STATUS.REVISION_REQUESTED), true);

    // REVISION_REQUESTED -> SUBMITTED (resubmit)
    assert.equal(canTransition(STATUS.REVISION_REQUESTED, STATUS.SUBMITTED), true);

    // SUBMITTED -> NEEDS_HUMAN_REVIEW (fail on attempt 2+)
    assert.equal(canTransition(STATUS.SUBMITTED, STATUS.NEEDS_HUMAN_REVIEW), true);

    // AWAITING_CLIENT -> RELEASED (client approved)
    assert.equal(canTransition(STATUS.AWAITING_CLIENT, STATUS.RELEASED), true);

    // NEEDS_HUMAN_REVIEW -> RELEASED (client approved)
    assert.equal(canTransition(STATUS.NEEDS_HUMAN_REVIEW, STATUS.RELEASED), true);

    // Cancellation / Void paths
    assert.equal(canTransition(STATUS.FUNDED, STATUS.VOIDED), true);
    assert.equal(canTransition(STATUS.AWAITING_CLIENT, STATUS.VOIDED), true);
    assert.equal(canTransition(STATUS.NEEDS_HUMAN_REVIEW, STATUS.VOIDED), true);
  });

  test("Blocks illegal transitions and returns invalid transition error (HTTP 409)", () => {
    // Cannot skip directly from DRAFT to FUNDED or RELEASED
    assert.equal(canTransition(STATUS.DRAFT, STATUS.FUNDED), false);
    assert.equal(canTransition(STATUS.DRAFT, STATUS.RELEASED), false);

    // Terminal states: RELEASED and VOIDED cannot transition to anything
    assert.equal(canTransition(STATUS.RELEASED, STATUS.SUBMITTED), false);
    assert.equal(canTransition(STATUS.RELEASED, STATUS.VOIDED), false);
    assert.equal(canTransition(STATUS.VOIDED, STATUS.FUNDED), false);
    assert.equal(canTransition(STATUS.VOIDED, STATUS.RELEASED), false);

    // Cannot jump from AWAITING_FUNDING directly to SUBMITTED without funding
    assert.equal(canTransition(STATUS.AWAITING_FUNDING, STATUS.SUBMITTED), false);
  });

  test("Enforces database state transitions with status-flip guard", () => {
    const project = createProject({
      title: "Test Project",
      sow_text: "SOW for test",
      budget_usd: 25.00,
      auto_release: 1
    });

    const milestone = addMilestone({
      project_id: project.id,
      idx: 1,
      title: "Milestone 1",
      description: "Description 1",
      amount_usd: 10.00,
      criteria_json: JSON.stringify([{ id: "c1", text: "Check", type: "ai" }]),
      status: STATUS.DRAFT
    });

    // 1. Transition DRAFT -> AWAITING_FUNDING
    const updated1 = transitionMilestone(milestone.id, STATUS.AWAITING_FUNDING);
    assert.equal(updated1.status, STATUS.AWAITING_FUNDING);

    // 2. Transition AWAITING_FUNDING -> FUNDED (with order and auth IDs)
    const updated2 = transitionMilestone(milestone.id, STATUS.FUNDED, {
      paypal_order_id: "order-123",
      paypal_authorization_id: "auth-123",
      authorized_at: new Date().toISOString()
    });
    assert.equal(updated2.status, STATUS.FUNDED);
    assert.equal(updated2.paypal_authorization_id, "auth-123");

    // 3. Attempt illegal transition FUNDED -> DRAFT (must throw 409 conflict error)
    assert.throws(
      () => transitionMilestone(milestone.id, STATUS.DRAFT),
      (err) => err.status === 409 || err.statusCode === 409 || /illegal transition/i.test(err.message)
    );
  });

  test("Prevents double-capture (Money-Safety Rule 3)", () => {
    const project = createProject({
      title: "Double Capture Guard Project",
      sow_text: "SOW text",
      budget_usd: 20.00,
      auto_release: 1
    });

    const milestone = addMilestone({
      project_id: project.id,
      idx: 1,
      title: "Milestone 1",
      description: "Desc",
      amount_usd: 20.00,
      criteria_json: "[]",
      status: STATUS.FUNDED,
      paypal_authorization_id: "auth-abc"
    });

    // Move to SUBMITTED
    transitionMilestone(milestone.id, STATUS.SUBMITTED);

    // Capture to RELEASED
    const released = transitionMilestone(milestone.id, STATUS.RELEASED, {
      paypal_capture_id: "capture-xyz",
      captured_at: new Date().toISOString()
    });
    assert.equal(released.status, STATUS.RELEASED);
    assert.equal(released.paypal_capture_id, "capture-xyz");

    // Second capture attempt must fail / throw 409 Conflict
    assert.throws(
      () => transitionMilestone(milestone.id, STATUS.RELEASED, { paypal_capture_id: "capture-2" }),
      (err) => err.status === 409 || err.statusCode === 409 || /illegal transition/i.test(err.message)
    );
  });

  test("Requires authorization ID before capturing to RELEASED (Money-Safety Rule 3)", () => {
    const project = createProject({
      title: "No Auth Guard Project",
      sow_text: "SOW",
      budget_usd: 15.00,
      auto_release: 1
    });

    // Milestone without paypal_authorization_id
    const milestone = addMilestone({
      project_id: project.id,
      idx: 1,
      title: "Milestone 1",
      description: "Desc",
      amount_usd: 15.00,
      criteria_json: "[]",
      status: STATUS.AWAITING_CLIENT
      // paypal_authorization_id is null
    });

    // Attempting to release without an authorization ID must fail
    assert.throws(
      () => transitionMilestone(milestone.id, STATUS.RELEASED, { paypal_capture_id: "capture-1" }),
      (err) => /authorization/i.test(err.message)
    );
  });
});

