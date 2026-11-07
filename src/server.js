/**
 * ProofPay — Express Application & REST API (Spec Section 10)
 *
 * Implements:
 * - Project & Milestone management
 * - AI milestone generation & verification
 * - PayPal Authorize, Capture & Void routes
 * - State machine transition guards (409 Conflict)
 * - Money-safety validation and caps
 * - Admin reset endpoint
 */

import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { initDb, getDb, resetDb } from "./db.js";
import {
  STATUS,
  createProject,
  getProject,
  listProjects,
  getMilestone,
  addMilestone,
  getProjectWithMilestones,
  transitionMilestone,
  logEvent,
  StateConflictError
} from "./state.js";
import { generateMilestones, verifySubmission } from "./ai.js";
import * as paypal from "./paypal.js";
import { seedDemoProject } from "./seed.js";

dotenv.config();

const MAX_BUDGET_USD = parseFloat(process.env.MAX_BUDGET_USD || "150");
const MAX_MILESTONE_USD = parseFloat(process.env.MAX_MILESTONE_USD || "50");

export function createApp(options = {}) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));

  // Serve static UI assets from public/
  const publicDir = path.resolve(process.cwd(), "public");
  app.use(express.static(publicDir));

  // Determine base URL
  const getBaseUrl = (req) => {
    return process.env.BASE_URL || `${req.protocol}://${req.get("host")}`;
  };

  /**
   * POST /api/projects — Create Project
   */
  app.post("/api/projects", (req, res) => {
    try {
      const { title, sow_text, budget_usd, auto_release } = req.body;

      if (!title || typeof title !== "string" || !title.trim()) {
        return res.status(400).json({ error: "Project title is required." });
      }

      if (!sow_text || typeof sow_text !== "string" || !sow_text.trim()) {
        return res.status(400).json({ error: "Statement of Work (sow_text) is required." });
      }

      const budget = parseFloat(budget_usd);
      if (isNaN(budget) || budget < 1.0) {
        return res.status(400).json({ error: "Budget must be at least $1.00 USD." });
      }

      if (budget > MAX_BUDGET_USD) {
        return res.status(400).json({
          error: `Budget cannot exceed maximum allowed limit of $${MAX_BUDGET_USD.toFixed(2)} USD.`
        });
      }

      const project = createProject({
        title: title.trim(),
        sow_text: sow_text.trim(),
        budget_usd: Math.round(budget * 100) / 100,
        auto_release: auto_release === undefined || auto_release === true || auto_release === 1 ? 1 : 0
      });

      return res.status(201).json(project);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects — List all projects
   */
  app.get("/api/projects", (req, res) => {
    try {
      const projects = listProjects();
      return res.json({ projects });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/projects/:id — Get project details with milestones and ledger events
   */
  app.get("/api/projects/:id", (req, res) => {
    try {
      const project = getProjectWithMilestones(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found." });
      }
      return res.json(project);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/projects/:id/generate-milestones — Generate milestones with AI
   */
  app.post("/api/projects/:id/generate-milestones", async (req, res) => {
    try {
      const project = getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found." });
      }

      const db = getDb();
      // Ensure existing non-draft milestones are not overwritten
      const nonDrafts = db
        .prepare("SELECT COUNT(*) as count FROM milestones WHERE project_id = ? AND status != ?")
        .get(project.id, STATUS.DRAFT).count;

      if (nonDrafts > 0) {
        return res.status(409).json({
          error: "Cannot regenerate milestones once any milestone has advanced past DRAFT."
        });
      }

      // Generate milestones using AI
      const isMock = options.isTest || process.env.AI_MOCK === "1";
      const { milestones: generated } = await generateMilestones(
        project.sow_text,
        project.budget_usd,
        { mock: isMock }
      );

      // Replace existing DRAFT milestones
      db.transaction(() => {
        db.prepare("DELETE FROM milestones WHERE project_id = ?").run(project.id);

        for (const m of generated) {
          addMilestone({
            id: m.id || crypto.randomUUID(),
            project_id: project.id,
            idx: m.idx,
            title: m.title,
            description: m.description,
            amount_usd: m.amount_usd,
            criteria_json: JSON.stringify(m.criteria),
            status: STATUS.DRAFT
          });
        }

        logEvent({
          project_id: project.id,
          type: "MILESTONES_GENERATED",
          payload: { count: generated.length, isMock }
        });
      })();

      const updated = getProjectWithMilestones(project.id);
      return res.json(updated);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * PUT /api/milestones/:id — Edit milestone (only while DRAFT)
   */
  app.put("/api/milestones/:id", (req, res) => {
    try {
      const milestone = getMilestone(req.params.id);
      if (!milestone) {
        return res.status(404).json({ error: "Milestone not found." });
      }

      if (milestone.status !== STATUS.DRAFT) {
        return res.status(409).json({
          error: `Milestone can only be edited while in DRAFT status (current: ${milestone.status}).`
        });
      }

      const { title, description, amount_usd, criteria } = req.body;
      const db = getDb();

      const newTitle = title !== undefined ? String(title).trim() : milestone.title;
      const newDesc = description !== undefined ? String(description).trim() : milestone.description;
      const newAmount = amount_usd !== undefined ? parseFloat(amount_usd) : milestone.amount_usd;
      const newCriteria = criteria !== undefined ? JSON.stringify(criteria) : milestone.criteria_json;

      if (amount_usd !== undefined && (isNaN(newAmount) || newAmount < 1.0)) {
        return res.status(400).json({ error: "Milestone amount must be at least $1.00." });
      }

      db.prepare(`
        UPDATE milestones
        SET title = ?, description = ?, amount_usd = ?, criteria_json = ?
        WHERE id = ? AND status = ?
      `).run(newTitle, newDesc, newAmount, newCriteria, milestone.id, STATUS.DRAFT);

      const updated = getMilestone(milestone.id);
      return res.json(updated);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/projects/:id/confirm — Confirm project (DRAFT -> AWAITING_FUNDING)
   */
  app.post("/api/projects/:id/confirm", (req, res) => {
    try {
      const project = getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ error: "Project not found." });
      }

      const db = getDb();
      const milestones = db
        .prepare("SELECT * FROM milestones WHERE project_id = ? ORDER BY idx ASC")
        .all(project.id);

      if (milestones.length === 0) {
        return res.status(400).json({ error: "Project has no milestones to confirm." });
      }

      // Verify all milestones are currently DRAFT
      const allDraft = milestones.every((m) => m.status === STATUS.DRAFT);
      if (!allDraft) {
        return res.status(409).json({ error: "All milestones must be in DRAFT status to confirm." });
      }

      // Money rule: sum of milestone amounts must equal project budget exactly
      const totalMilestoneSum = milestones.reduce((sum, m) => sum + m.amount_usd, 0);
      const roundedSum = Math.round(totalMilestoneSum * 100) / 100;
      if (Math.abs(roundedSum - project.budget_usd) > 0.01) {
        return res.status(400).json({
          error: `Milestones sum ($${roundedSum.toFixed(2)}) must match project budget ($${project.budget_usd.toFixed(2)}).`
        });
      }

      // Transition each milestone to AWAITING_FUNDING
      db.transaction(() => {
        for (const m of milestones) {
          transitionMilestone(m.id, STATUS.AWAITING_FUNDING);
        }
        logEvent({
          project_id: project.id,
          type: "PROJECT_CONFIRMED",
          payload: { budget_usd: project.budget_usd, milestoneCount: milestones.length }
        });
      })();

      const updated = getProjectWithMilestones(project.id);
      return res.json(updated);
    } catch (err) {
      if (err instanceof StateConflictError || err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/milestones/:id/fund — Create PayPal order with intent: AUTHORIZE
   */
  app.post("/api/milestones/:id/fund", async (req, res) => {
    try {
      const milestone = getMilestone(req.params.id);
      if (!milestone) {
        return res.status(404).json({ error: "Milestone not found." });
      }

      if (milestone.status !== STATUS.AWAITING_FUNDING) {
        return res.status(409).json({
          error: `Milestone can only be funded from AWAITING_FUNDING status (current: ${milestone.status}).`
        });
      }

      const baseUrl = getBaseUrl(req);
      const returnUrl = `${baseUrl}/paypal/return?milestone=${milestone.id}`;
      const cancelUrl = `${baseUrl}/paypal/cancel?milestone=${milestone.id}`;

      // Money Rule 5: Amount sent to PayPal always comes from the DB
      const order = await paypal.createOrder({
        milestoneId: milestone.id,
        amountUsd: milestone.amount_usd,
        attemptNumber: milestone.attempts + 1,
        returnUrl,
        cancelUrl,
        options
      });

      const db = getDb();
      db.prepare("UPDATE milestones SET paypal_order_id = ? WHERE id = ?").run(order.orderId, milestone.id);

      logEvent({
        project_id: milestone.project_id,
        milestone_id: milestone.id,
        type: "ORDER_CREATED",
        payload: {
          orderId: order.orderId,
          amount_usd: milestone.amount_usd,
          approvalUrl: order.approvalUrl
        }
      });

      return res.json({
        orderId: order.orderId,
        approvalUrl: order.approvalUrl
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /paypal/return — Client approved order on PayPal; execute authorization
   */
  app.get("/paypal/return", async (req, res) => {
    try {
      const { milestone: milestoneId, token: orderId } = req.query;

      if (!milestoneId) {
        return res.status(400).send("Missing milestone query parameter.");
      }

      const milestone = getMilestone(milestoneId);
      if (!milestone) {
        return res.status(404).send("Milestone not found.");
      }

      // Validate order ID
      if (milestone.paypal_order_id && orderId && milestone.paypal_order_id !== orderId) {
        return res.status(400).send("Returned order token does not match recorded order ID.");
      }

      const activeOrderId = orderId || milestone.paypal_order_id;
      const authorization = await paypal.authorizeOrder(activeOrderId, options);

      transitionMilestone(milestone.id, STATUS.FUNDED, {
        paypal_authorization_id: authorization.id,
        authorized_at: new Date().toISOString()
      });

      logEvent({
        project_id: milestone.project_id,
        milestone_id: milestone.id,
        type: "AUTHORIZED",
        payload: {
          orderId: activeOrderId,
          authorizationId: authorization.id,
          amount: authorization.amount
        }
      });

      return res.redirect(`/project.html?id=${milestone.project_id}&funded=1`);
    } catch (err) {
      return res.status(500).send(`PayPal Authorization Error: ${err.message}`);
    }
  });

  /**
   * GET /paypal/cancel — Client cancelled approval on PayPal
   */
  app.get("/paypal/cancel", (req, res) => {
    const { milestone: milestoneId } = req.query;
    if (milestoneId) {
      const milestone = getMilestone(milestoneId);
      if (milestone) {
        logEvent({
          project_id: milestone.project_id,
          milestone_id: milestone.id,
          type: "APPROVAL_CANCELLED",
          payload: { milestoneId }
        });
        return res.redirect(`/project.html?id=${milestone.project_id}&cancelled=1`);
      }
    }
    return res.redirect("/?cancelled=1");
  });

  /**
   * POST /api/milestones/:id/submit — Submit work & trigger AI verification
   */
  app.post("/api/milestones/:id/submit", async (req, res) => {
    let priorStatus = null;
    let priorAttempts = 0;
    let milestone = null;
    try {
      milestone = getMilestone(req.params.id);
      if (!milestone) {
        return res.status(404).json({ error: "Milestone not found." });
      }

      if (milestone.status !== STATUS.FUNDED && milestone.status !== STATUS.REVISION_REQUESTED) {
        return res.status(409).json({
          error: `Milestone can only accept submissions when FUNDED or REVISION_REQUESTED (current: ${milestone.status}).`
        });
      }

      priorStatus = milestone.status;
      priorAttempts = milestone.attempts;

      const { content } = req.body;
      if (!content || typeof content !== "string" || !content.trim()) {
        return res.status(400).json({ error: "Submission content is required." });
      }

      const project = getProject(milestone.project_id);
      const db = getDb();
      const submissionId = crypto.randomUUID();
      const currentAttempts = milestone.attempts + 1;

      // Move milestone to SUBMITTED
      transitionMilestone(milestone.id, STATUS.SUBMITTED, {
        attempts: currentAttempts
      });

      logEvent({
        project_id: project.id,
        milestone_id: milestone.id,
        type: "SUBMITTED",
        payload: { attempt: currentAttempts, submissionLength: content.length }
      });

      // Verify work against acceptance criteria
      const criteriaList = JSON.parse(milestone.criteria_json || "[]");
      const isMock = options.isTest || process.env.AI_MOCK === "1";
      const verdict = await verifySubmission(criteriaList, content, { mock: isMock });

      // Save submission record
      db.prepare(`
        INSERT INTO submissions (id, milestone_id, content, created_at, verdict_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        submissionId,
        milestone.id,
        content.slice(0, 20000),
        new Date().toISOString(),
        JSON.stringify(verdict)
      );

      logEvent({
        project_id: project.id,
        milestone_id: milestone.id,
        type: "VERIFIED",
        payload: {
          overallPassed: verdict.overallPassed,
          requiresClientApproval: verdict.requiresClientApproval,
          criteriaPassed: verdict.criteria.filter((c) => c.passed).length,
          totalCriteria: verdict.criteria.length
        }
      });

      // Determine next state
      let nextStatus;
      let captureData = null;

      if (verdict.overallPassed) {
        if (project.auto_release === 1 && !verdict.requiresClientApproval) {
          // Auto-release: capture funds from PayPal
          captureData = await paypal.captureAuthorization({
            authorizationId: milestone.paypal_authorization_id,
            milestoneId: milestone.id,
            options
          });

          nextStatus = STATUS.RELEASED;
          transitionMilestone(milestone.id, STATUS.RELEASED, {
            paypal_capture_id: captureData.id,
            captured_at: new Date().toISOString(),
            last_verdict_json: JSON.stringify(verdict)
          });

          logEvent({
            project_id: project.id,
            milestone_id: milestone.id,
            type: "CAPTURED",
            payload: {
              captureId: captureData.id,
              amount: milestone.amount_usd,
              autoRelease: true
            }
          });
        } else {
          // Passed, but manual release required or low confidence
          nextStatus = STATUS.AWAITING_CLIENT;
          transitionMilestone(milestone.id, STATUS.AWAITING_CLIENT, {
            last_verdict_json: JSON.stringify(verdict)
          });
        }
      } else {
        // Did not pass
        if (currentAttempts < 2) {
          nextStatus = STATUS.REVISION_REQUESTED;
          transitionMilestone(milestone.id, STATUS.REVISION_REQUESTED, {
            last_verdict_json: JSON.stringify(verdict)
          });
        } else {
          nextStatus = STATUS.NEEDS_HUMAN_REVIEW;
          transitionMilestone(milestone.id, STATUS.NEEDS_HUMAN_REVIEW, {
            last_verdict_json: JSON.stringify(verdict)
          });
        }
      }

      const updatedMilestone = getMilestone(milestone.id);
      return res.json({
        ...updatedMilestone,
        verdict,
        capture: captureData
      });
    } catch (err) {
      if (milestone && priorStatus) {
        try {
          const db = getDb();
          db.prepare(`
            UPDATE milestones
            SET status = ?, attempts = ?
            WHERE id = ? AND status = ?
          `).run(priorStatus, priorAttempts, milestone.id, STATUS.SUBMITTED);

          logEvent({
            project_id: milestone.project_id,
            milestone_id: milestone.id,
            type: "SUBMISSION_FAILED_REVERTED",
            payload: { error: err.message, revertedTo: priorStatus }
          });
        } catch {
          // ignore secondary rollback errors
        }
      }

      if (err instanceof StateConflictError || err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/milestones/:id/release — Client approves payment release (Capture)
   */
  app.post("/api/milestones/:id/release", async (req, res) => {
    try {
      const milestone = getMilestone(req.params.id);
      if (!milestone) {
        return res.status(404).json({ error: "Milestone not found." });
      }

      if (milestone.status !== STATUS.AWAITING_CLIENT && milestone.status !== STATUS.NEEDS_HUMAN_REVIEW) {
        return res.status(409).json({
          error: `Payment can only be manually released from AWAITING_CLIENT or NEEDS_HUMAN_REVIEW (current: ${milestone.status}).`
        });
      }

      const captureData = await paypal.captureAuthorization({
        authorizationId: milestone.paypal_authorization_id,
        milestoneId: milestone.id,
        options
      });

      const updated = transitionMilestone(milestone.id, STATUS.RELEASED, {
        paypal_capture_id: captureData.id,
        captured_at: new Date().toISOString()
      });

      logEvent({
        project_id: milestone.project_id,
        milestone_id: milestone.id,
        type: "CAPTURED",
        payload: {
          captureId: captureData.id,
          amount: milestone.amount_usd,
          manualRelease: true
        }
      });

      return res.json(updated);
    } catch (err) {
      if (err instanceof StateConflictError || err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/milestones/:id/void — Client rejects / cancels authorization (Void)
   */
  app.post("/api/milestones/:id/void", async (req, res) => {
    try {
      const milestone = getMilestone(req.params.id);
      if (!milestone) {
        return res.status(404).json({ error: "Milestone not found." });
      }

      if (
        milestone.status !== STATUS.FUNDED &&
        milestone.status !== STATUS.AWAITING_CLIENT &&
        milestone.status !== STATUS.NEEDS_HUMAN_REVIEW
      ) {
        return res.status(409).json({
          error: `Milestone authorization can only be voided from FUNDED, AWAITING_CLIENT, or NEEDS_HUMAN_REVIEW (current: ${milestone.status}).`
        });
      }

      if (milestone.paypal_authorization_id) {
        await paypal.voidAuthorization(milestone.paypal_authorization_id, options);
      }

      const updated = transitionMilestone(milestone.id, STATUS.VOIDED);

      logEvent({
        project_id: milestone.project_id,
        milestone_id: milestone.id,
        type: "VOIDED",
        payload: {
          authorizationId: milestone.paypal_authorization_id
        }
      });

      return res.json(updated);
    } catch (err) {
      if (err instanceof StateConflictError || err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/admin/reset — Reseed demo project
   */
  app.post("/api/admin/reset", (req, res) => {
    try {
      const adminKey = req.headers["admin-key"] || req.query.admin_key;
      const configuredKey = process.env.ADMIN_KEY;

      if (!configuredKey) {
        return res.status(403).json({ error: "ADMIN_KEY is not configured on this server." });
      }

      if (adminKey !== configuredKey) {
        return res.status(401).json({ error: "Invalid admin key." });
      }

      resetDb();
      const seeded = seedDemoProject(true);
      const project = getProjectWithMilestones(seeded.id);

      return res.json({
        message: "Database reset and demo project seeded successfully.",
        project
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return app;
}

// Start standalone server when run directly
const isDirectRun = process.argv[1] && process.argv[1].endsWith("server.js");
if (isDirectRun) {
  const PORT = parseInt(process.env.PORT || "3000", 10);
  initDb();
  seedDemoProject(false); // Seed demo project on boot if DB is empty

  const app = createApp();
  app.listen(PORT, () => {
    console.log(`==================================================`);
    console.log(`  PROOFPAY SERVER RUNNING ON PORT ${PORT}`);
    console.log(`  Local URL : http://localhost:${PORT}`);
    console.log(`  Sandbox   : https://api-m.sandbox.paypal.com`);
    console.log(`==================================================`);
  });
}

