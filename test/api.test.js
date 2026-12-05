/**
 * ProofPay — API Integration Tests (Phase 3)
 *
 * Verifies all API routes per Spec Section 10:
 * - POST /api/projects
 * - POST /api/projects/:id/generate-milestones
 * - PUT /api/milestones/:id
 * - POST /api/projects/:id/confirm
 * - POST /api/milestones/:id/fund
 * - GET /paypal/return
 * - POST /api/milestones/:id/submit (auto-release & revision flows)
 * - POST /api/milestones/:id/release (manual release)
 * - POST /api/milestones/:id/void
 * - GET /api/projects/:id
 * - POST /api/admin/reset
 */

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { initDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { STATUS, recoverInterruptedSubmissions } from "../src/state.js";
import { createCaller } from "./caller.js";

describe("API Routes Integration Tests (Section 10)", () => {
  let callApi;

  before(() => {
    process.env.PAYPAL_ENV = "sandbox";
    process.env.AI_MOCK = "1";
    process.env.ADMIN_KEY = "test-admin-key";
    process.env.MAX_BUDGET_USD = "150";
    process.env.MAX_MILESTONE_USD = "50";

    initDb(":memory:");
    const app = createApp({ isTest: true });
    callApi = createCaller(app);
  });

  test("POST /api/projects validates budget and creates project", async () => {
    // 1. Budget exceeding MAX_BUDGET_USD should fail
    const overBudgetRes = await callApi("POST", "/api/projects", {
      body: {
        title: "Too expensive",
        sow_text: "Large task",
        budget_usd: 500
      }
    });
    assert.equal(overBudgetRes.status, 400);

    // 2. Valid budget creates project
    const validRes = await callApi("POST", "/api/projects", {
      body: {
        title: "Bean & Brew Landing Page Copy",
        sow_text: "Write homepage copy for a coffee roaster.",
        budget_usd: 25.00,
        auto_release: true
      }
    });
    assert.equal(validRes.status, 201);
    const data = await validRes.json();
    assert.ok(data.id);
    assert.equal(data.budget_usd, 25.00);
    assert.equal(data.auto_release, 1);
  });

  test("Full lifecycle: generate -> edit -> confirm -> fund -> submit -> auto-release", async () => {
    // 1. Create project
    const projRes = await callApi("POST", "/api/projects", {
      body: {
        title: "Full Cycle Project",
        sow_text: "Build a landing page",
        budget_usd: 25.00,
        auto_release: true
      }
    });
    const project = await projRes.json();

    // 2. Generate milestones
    const genRes = await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    assert.equal(genRes.status, 200);
    const genData = await genRes.json();
    assert.equal(genData.milestones.length, 2);
    assert.equal(genData.milestones[0].status, STATUS.DRAFT);

    const m1Id = genData.milestones[0].id;

    // 3. Edit milestone 1 while DRAFT
    const editRes = await callApi("PUT", `/api/milestones/${m1Id}`, {
      body: {
        title: "Updated Milestone 1 Title",
        amount_usd: 10.00
      }
    });
    assert.equal(editRes.status, 200);
    const editedM1 = await editRes.json();
    assert.equal(editedM1.title, "Updated Milestone 1 Title");

    // 4. Confirm project (DRAFT -> AWAITING_FUNDING)
    const confirmRes = await callApi("POST", `/api/projects/${project.id}/confirm`);
    assert.equal(confirmRes.status, 200);
    const confirmedProj = await confirmRes.json();
    assert.equal(confirmedProj.milestones[0].status, STATUS.AWAITING_FUNDING);

    // Editing after confirm must fail with 409 Conflict
    const editAfterConfirmRes = await callApi("PUT", `/api/milestones/${m1Id}`, {
      body: { title: "Illegal Edit" }
    });
    assert.equal(editAfterConfirmRes.status, 409);

    // 5. Fund milestone (creates order, returns approval URL)
    const fundRes = await callApi("POST", `/api/milestones/${m1Id}/fund`);
    assert.equal(fundRes.status, 200);
    const fundData = await fundRes.json();
    assert.ok(fundData.approvalUrl);
    assert.ok(fundData.orderId);

    // 6. Simulate PayPal return redirect (Authorize order -> FUNDED)
    const returnRes = await callApi(
      "GET",
      `/paypal/return?milestone=${m1Id}&token=${fundData.orderId}&PayerID=TESTPAYER123`
    );
    // Should redirect (302) to project page
    assert.equal(returnRes.status, 302);

    // Verify milestone is now FUNDED
    const fundedProjRes = await callApi("GET", `/api/projects/${project.id}`);
    const fundedProj = await fundedProjRes.json();
    const fundedM1 = fundedProj.milestones.find((m) => m.id === m1Id);
    assert.equal(fundedM1.status, STATUS.FUNDED);
    assert.ok(fundedM1.paypal_authorization_id);

    // 7. Submit passing work (Auto-Release on pass, must satisfy min_words 120)
    const goodSubmission = `
      # Fresh Artisan Coffee Roasted Daily for Your Soul
      Wake up to perfection. At Bean & Brew, we source organic single-origin beans with free shipping on every single bag!
      Our master roasters craft each roast in small batches to preserve vibrant aroma, bold chocolate notes, and clean acidity.

      Benefit 1: Small-Batch Freshness
      Every bag is hand-roasted in small batches to ensure that you receive peak aroma and crema. You will never receive stale warehouse beans.

      Benefit 2: Ethical Direct-Trade Sourcing
      We partner directly with sustainable coffee farms and cooperatives around the world, guaranteeing higher wages and ecological biodiversity.

      Benefit 3: Fast Free Shipping Right to Your Doorstep
      Enjoy convenient recurring deliveries with free shipping on all coffee subscription plans. Cancel or adjust your schedule anytime without penalty.
    `;
    const submitRes = await callApi("POST", `/api/milestones/${m1Id}/submit`, {
      body: { content: goodSubmission }
    });
    assert.equal(submitRes.status, 200);
    const submitResult = await submitRes.json();
    assert.equal(submitResult.status, STATUS.RELEASED);
    assert.ok(submitResult.paypal_capture_id);
    assert.ok(submitResult.captured_at);
  });

  test("Revision workflow: weak submission triggers REVISION_REQUESTED then NEEDS_HUMAN_REVIEW", async () => {
    // 1. Create project
    const projRes = await callApi("POST", "/api/projects", {
      body: {
        title: "Revision Test Project",
        sow_text: "Test SOW",
        budget_usd: 25.00,
        auto_release: true
      }
    });
    const project = await projRes.json();
    await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    await callApi("POST", `/api/projects/${project.id}/confirm`);

    const projData = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const mId = projData.milestones[0].id;

    // Fund milestone
    const fundData = await (await callApi("POST", `/api/milestones/${mId}/fund`)).json();
    await callApi("GET", `/paypal/return?milestone=${mId}&token=${fundData.orderId}`);

    // Submit weak work (Attempt 1 -> REVISION_REQUESTED)
    const weakSubmission = "Too short";
    const sub1Res = await callApi("POST", `/api/milestones/${mId}/submit`, {
      body: { content: weakSubmission }
    });
    const sub1 = await sub1Res.json();
    assert.equal(sub1.status, STATUS.REVISION_REQUESTED);
    assert.equal(sub1.attempts, 1);

    // Submit weak work again (Attempt 2 -> NEEDS_HUMAN_REVIEW)
    const sub2Res = await callApi("POST", `/api/milestones/${mId}/submit`, {
      body: { content: weakSubmission }
    });
    const sub2 = await sub2Res.json();
    assert.equal(sub2.status, STATUS.NEEDS_HUMAN_REVIEW);
    assert.equal(sub2.attempts, 2);

    // In NEEDS_HUMAN_REVIEW, client can reject (void)
    const voidRes = await callApi("POST", `/api/milestones/${mId}/void`);
    assert.equal(voidRes.status, 200);
    const voidData = await voidRes.json();
    assert.equal(voidData.status, STATUS.VOIDED);
  });

  test("Verified webhooks are written to the project ledger and forged webhooks are rejected", async () => {
    const projRes = await callApi("POST", "/api/projects", {
      body: { title: "Webhook project", sow_text: "Test SOW", budget_usd: 25, auto_release: true }
    });
    const project = await projRes.json();
    await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    const projectData = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const milestone = projectData.milestones[0];

    const forged = await callApi("POST", "/webhooks/paypal", {
      headers: { "paypal-transmission-id": "forged" },
      body: { id: "WH-forged", event_type: "PAYMENT.AUTHORIZATION.CREATED" }
    });
    assert.equal(forged.status, 400);

    const verified = await callApi("POST", "/webhooks/paypal", {
      headers: { "paypal-transmission-id": "valid-test-webhook" },
      body: {
        id: "WH-valid",
        event_type: "PAYMENT.AUTHORIZATION.CREATED",
        resource: { id: "AUTH-1", custom_id: milestone.id }
      }
    });
    assert.equal(verified.status, 200);

    const updated = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const webhookEvent = updated.events.find((event) => event.type === "WEBHOOK");
    assert.ok(webhookEvent);
    assert.equal(webhookEvent.payload.eventId, "WH-valid");
  });

  test("Reauthorization replaces the authorization ID without changing funded status", async () => {
    const projRes = await callApi("POST", "/api/projects", {
      body: { title: "Reauthorization project", sow_text: "Test SOW", budget_usd: 25, auto_release: true }
    });
    const project = await projRes.json();
    await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    await callApi("POST", `/api/projects/${project.id}/confirm`);
    const initial = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const milestone = initial.milestones[0];
    const fund = await (await callApi("POST", `/api/milestones/${milestone.id}/fund`)).json();
    await callApi("GET", `/paypal/return?milestone=${milestone.id}&token=${fund.orderId}`);

    const result = await callApi("POST", `/api/milestones/${milestone.id}/reauthorize`);
    assert.equal(result.status, 200);
    const updated = await result.json();
    assert.equal(updated.status, STATUS.FUNDED);
    assert.match(updated.paypal_authorization_id, /^MOCK-REAUTH-/);
  });

  test("Interrupted AI submissions are unlocked after a server restart", async () => {
    const projRes = await callApi("POST", "/api/projects", {
      body: { title: "Recovery project", sow_text: "Test SOW", budget_usd: 25, auto_release: true }
    });
    const project = await projRes.json();
    await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    await callApi("POST", `/api/projects/${project.id}/confirm`);
    const initial = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const milestone = initial.milestones[0];
    const fund = await (await callApi("POST", `/api/milestones/${milestone.id}/fund`)).json();
    await callApi("GET", `/paypal/return?milestone=${milestone.id}&token=${fund.orderId}`);

    const db = (await import("../src/db.js")).getDb();
    db.prepare("UPDATE milestones SET status = ?, attempts = 1 WHERE id = ?")
      .run(STATUS.SUBMITTED, milestone.id);

    assert.equal(recoverInterruptedSubmissions(), 1);
    const recovered = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    assert.equal(recovered.milestones[0].status, STATUS.FUNDED);
    assert.equal(recovered.milestones[0].attempts, 0);
    assert.ok(recovered.events.some((event) => event.type === "SUBMISSION_RECOVERED_AFTER_RESTART"));
  });

  test("POST /api/admin/reset restores demo seed project with valid admin key", async () => {
    // Without key -> 401
    const noKeyRes = await callApi("POST", "/api/admin/reset");
    assert.equal(noKeyRes.status, 401);

    // With valid key -> 200
    const resetRes = await callApi("POST", "/api/admin/reset", {
      headers: { "admin-key": "test-admin-key" }
    });
    assert.equal(resetRes.status, 200);
    const data = await resetRes.json();
    assert.ok(data.project);
    assert.equal(data.project.milestones.length, 2);
  });

  test("GET static UI assets serves index.html, project.html, styles.css, app.js", async () => {
    const indexRes = await callApi("GET", "/index.html");
    assert.equal(indexRes.status, 200);
    const indexText = await indexRes.text();
    assert.match(indexText, /<title>ProofPay/);
    assert.match(indexText, /Load Demo Project/);

    const projectRes = await callApi("GET", "/project.html");
    assert.equal(projectRes.status, 200);
    const projectText = await projectRes.text();
    assert.match(projectText, /Perspective:/);
    assert.match(projectText, /role-btn-client/);

    const cssRes = await callApi("GET", "/styles.css");
    assert.equal(cssRes.status, 200);
    const cssText = await cssRes.text();
    assert.match(cssText, /--bg-primary/);

    const jsRes = await callApi("GET", "/app.js");
    assert.equal(jsRes.status, 200);
    const jsText = await jsRes.text();
    assert.match(jsText, /initProjectPage/);
    assert.match(jsText, /refreshAfterExternalReturn/);
    assert.match(jsText, /pageshow/);
    assert.match(jsText, /PayPal checkout was not completed/);
    assert.match(jsText, /funding-return-notice/);
  });

  test("Submission error recovery: if AI verification fails or times out, milestone reverts to FUNDED and allows resubmission", async () => {
    // 1. Create and fund project milestone
    const projRes = await callApi("POST", "/api/projects", {
      body: {
        title: "Timeout Recovery Project",
        sow_text: "Test SOW for timeout recovery",
        budget_usd: 25.00,
        auto_release: true
      }
    });
    const project = await projRes.json();
    await callApi("POST", `/api/projects/${project.id}/generate-milestones`);
    await callApi("POST", `/api/projects/${project.id}/confirm`);

    const projData = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const mId = projData.milestones[0].id;

    const fundData = await (await callApi("POST", `/api/milestones/${mId}/fund`)).json();
    await callApi("GET", `/paypal/return?milestone=${mId}&token=${fundData.orderId}`);

    // Verify it is FUNDED initially
    const beforeSubmit = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const mBefore = beforeSubmit.milestones.find((m) => m.id === mId);
    assert.equal(mBefore.status, STATUS.FUNDED);

    // 2. Submit with error trigger (simulating upstream AI timeout / failure)
    const errRes = await callApi("POST", `/api/milestones/${mId}/submit`, {
      body: { content: "TRIGGER_AI_ERROR" }
    });
    assert.ok(errRes.status >= 500, "Should return server error status on AI failure");

    // 3. Verify milestone did NOT stay stuck in SUBMITTED
    const afterError = await (await callApi("GET", `/api/projects/${project.id}`)).json();
    const mAfter = afterError.milestones.find((m) => m.id === mId);
    assert.equal(mAfter.status, STATUS.FUNDED, "Milestone must revert to FUNDED so freelancer can resubmit");

    // 4. Verify freelancer can submit again and succeed
    const retryRes = await callApi("POST", `/api/milestones/${mId}/submit`, {
      body: {
        content: `
          # Fresh Artisan Coffee Roasted Daily for Your Soul
          Wake up to perfection. At Bean & Brew, we source organic single-origin beans with free shipping on every single bag!
          Our master roasters craft each roast in small batches to preserve vibrant aroma, bold chocolate notes, and clean acidity.

          Benefit 1: Small-Batch Freshness
          Every bag is hand-roasted in small batches to ensure that you receive peak aroma and crema. You will never receive stale warehouse beans.

          Benefit 2: Ethical Direct-Trade Sourcing
          We partner directly with sustainable coffee farms and cooperatives around the world, guaranteeing higher wages and ecological biodiversity.

          Benefit 3: Fast Free Shipping Right to Your Doorstep
          Enjoy convenient recurring deliveries with free shipping on all coffee subscription plans. Cancel or adjust your schedule anytime without penalty.
        `
      }
    });
    assert.equal(retryRes.status, 200, "Resubmission must succeed after error recovery");
    const retryData = await retryRes.json();
    assert.equal(retryData.status, STATUS.RELEASED);
  });
});
