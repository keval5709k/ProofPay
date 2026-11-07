/**
 * ProofPay — Demo Project Seeder (Spec Section 18)
 *
 * Seeds the standard Bean & Brew demo project if database is empty:
 * - Budget: $25.00
 * - Milestone 1: $10.00
 * - Milestone 2: $15.00
 */

import crypto from "node:crypto";
import { getDb } from "./db.js";
import { STATUS, createProject, addMilestone, logEvent } from "./state.js";

export const DEMO_PROJECT_ID = "demo-bean-and-brew-project";

export const DEMO_PROJECT_DATA = {
  id: DEMO_PROJECT_ID,
  title: "Landing page copy for Bean & Brew (coffee roaster)",
  sow_text:
    "Write homepage copy for a small coffee roaster. Milestone 1: hero section and three benefit blocks. Milestone 2: FAQ section and a closing call-to-action. Tone: friendly, plain language, no jargon.",
  budget_usd: 25.0,
  auto_release: 1,
  milestones: [
    {
      idx: 1,
      title: "Hero Section & Three Benefit Blocks",
      description: "Hero headline, tagline, and three distinct customer benefit blocks.",
      amount_usd: 10.0,
      criteria: [
        { id: "m1-c1", text: "Hero headline is under 12 words", type: "ai" },
        { id: "m1-c2", text: "Exactly three benefit blocks each with a short heading", type: "ai" },
        { id: "m1-c3", text: "At least 120 words", type: "min_words", value: 120 },
        { id: "m1-c4", text: "Mentions the phrase 'free shipping'", type: "contains_text", value: "free shipping" }
      ]
    },
    {
      idx: 2,
      title: "FAQ Section & Closing Call-to-Action",
      description: "Comprehensive FAQ addressing customer questions and a high-converting CTA.",
      amount_usd: 15.0,
      criteria: [
        { id: "m2-c1", text: "FAQ contains at least four question-and-answer pairs", type: "ai" },
        { id: "m2-c2", text: "Closing call-to-action contains one clear action verb", type: "ai" },
        { id: "m2-c3", text: "At least 150 words", type: "min_words", value: 150 }
      ]
    }
  ]
};

export function seedDemoProject(force = false) {
  const db = getDb();
  const existingCount = db.prepare("SELECT COUNT(*) as count FROM projects").get().count;

  if (existingCount > 0 && !force) {
    return null;
  }

  if (force) {
    db.prepare("DELETE FROM projects WHERE id = ?").run(DEMO_PROJECT_ID);
  }

  const project = createProject({
    id: DEMO_PROJECT_DATA.id,
    title: DEMO_PROJECT_DATA.title,
    sow_text: DEMO_PROJECT_DATA.sow_text,
    budget_usd: DEMO_PROJECT_DATA.budget_usd,
    auto_release: DEMO_PROJECT_DATA.auto_release
  });

  for (const m of DEMO_PROJECT_DATA.milestones) {
    addMilestone({
      id: crypto.randomUUID(),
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
    type: "DEMO_PROJECT_SEEDED",
    payload: { id: project.id, title: project.title }
  });

  return project;
}

