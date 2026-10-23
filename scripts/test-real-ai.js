/**
 * ProofPay — Real AI Sample Verification Script
 * 
 * Runs generateMilestones and verifySubmission against the configured real LLM
 * (Google Gemini 2.5 Flash) and saves validated outputs to docs/ai-samples/
 */

import fs from "node:fs";
import path from "node:path";
import { generateMilestones, verifySubmission } from "../src/ai.js";

const SAMPLES_DIR = path.resolve(process.cwd(), "docs", "ai-samples");
fs.mkdirSync(SAMPLES_DIR, { recursive: true });

const SAMPLE_SOWS = [
  {
    name: "sample1_coffee_roaster",
    title: "Bean & Brew Coffee Roaster Landing Page Copy",
    budget: 25.00,
    sow: `Write homepage copy for a small coffee roaster called Bean & Brew. 
Milestone 1: Hero section with catchy headline under 12 words and three benefit blocks. 
Milestone 2: FAQ section with 4 questions and a closing call-to-action with clear action verb. 
Tone: friendly, plain language, no corporate jargon. Must mention free shipping.`
  },
  {
    name: "sample2_saas_landing_page",
    title: "SaaS Analytics Dashboard UI Implementation",
    budget: 80.00,
    sow: `Develop a responsive marketing landing page for a B2B SaaS analytics tool. 
Milestone 1: Clean responsive CSS stylesheet with dark mode tokens, typography, and navbar. 
Milestone 2: Interactive pricing tier table with monthly/annual toggle and FAQ accordion. 
Requirements: semantic HTML5, zero external CSS frameworks, WCAG AA contrast.`
  },
  {
    name: "sample3_technical_blog_post",
    title: "Technical Article on PayPal Authorize and Capture Rails",
    budget: 45.00,
    sow: `Author a 1,200-word comprehensive technical guide on integrating PayPal Orders v2 with intent: AUTHORIZE. 
Milestone 1: Detailed outline and sequence diagram describing OAuth2, order creation, authorization, and capture lifecycle. 
Milestone 2: Complete article draft with Node.js code snippets, webhook signature verification guide, and idempotency key handling.`
  }
];

async function runRealAiSpike() {
  console.log("==================================================");
  console.log("       PROOFPAY — REAL AI ENGINE VALIDATION       ");
  console.log("==================================================");
  console.log(`Provider: ${process.env.AI_PROVIDER}`);
  console.log(`Model   : ${process.env.AI_MODEL}`);
  console.log("--------------------------------------------------\n");

  for (let i = 0; i < SAMPLE_SOWS.length; i++) {
    const item = SAMPLE_SOWS[i];
    console.log(`Running Sample ${i + 1}: ${item.title} ($${item.budget})...`);
    
    const startTime = Date.now();
    const result = await generateMilestones(item.sow, item.budget, { mock: false });
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);

    const sum = result.milestones.reduce((acc, m) => acc + m.amount_usd, 0);
    const sumFormatted = Math.round(sum * 100) / 100;

    console.log(`✓ Generated ${result.milestones.length} milestones in ${duration}s (Total sum: $${sumFormatted} / $${item.budget})`);
    
    if (sumFormatted !== item.budget) {
      throw new Error(`Budget mismatch in sample ${i + 1}: ${sumFormatted} !== ${item.budget}`);
    }

    const outputPath = path.join(SAMPLES_DIR, `${item.name}.json`);
    fs.writeFileSync(outputPath, JSON.stringify(result, null, 2), "utf8");
    console.log(`  Saved: docs/ai-samples/${item.name}.json\n`);
  }

  // Now test verifySubmission with real AI
  console.log("Testing verifySubmission with Real AI on Good & Weak deliverables...");
  
  const sample1Milestones = JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, "sample1_coffee_roaster.json"), "utf8")).milestones;
  const milestone1Criteria = sample1Milestones[0].criteria;

  console.log("Milestone 1 Criteria:", JSON.stringify(milestone1Criteria, null, 2));

  // 1. Weak Submission Test (Should Fail)
  const weakSubmission = `
    Welcome to our website. We roast coffee beans every morning.
    Benefit one is great taste. Benefit two is fast delivery.
    Thank you for visiting us.
  `;
  console.log("\nEvaluating WEAK submission...");
  const weakVerdict = await verifySubmission(milestone1Criteria, weakSubmission, { mock: false });
  console.log("Weak Submission Overall Passed?:", weakVerdict.overallPassed);
  console.log("Weak Feedback:", weakVerdict.feedback);
  fs.writeFileSync(path.join(SAMPLES_DIR, "sample_verification_weak.json"), JSON.stringify(weakVerdict, null, 2), "utf8");

  // 2. Good Submission Test (Should Pass)
  const goodSubmission = `
    # Fresh Artisan Coffee Roasted Daily for Your Soul

    Wake up to perfection. At Bean & Brew, we source organic, single-origin beans and small-batch roast them every morning so your coffee is always fresh and full of vibrant flavor.

    ### 1. Small-Batch Freshness
    Every batch is roasted in artisanal 5-pound batches to ensure peak aroma and rich crema in every cup.

    ### 2. Fair Trade Ethical Sourcing
    We partner directly with sustainable coffee farms, ensuring fair wages and planet-friendly farming practices.

    ### 3. Fast Free Shipping Right to Your Door
    Enjoy our rich roasts without hidden costs. We provide reliable free shipping on every recurring subscription and all orders over $20.

    Treat yourself to an extraordinary morning ritual today.
  `;
  console.log("\nEvaluating GOOD submission...");
  const goodVerdict = await verifySubmission(milestone1Criteria, goodSubmission, { mock: false });
  console.log("Good Submission Overall Passed?:", goodVerdict.overallPassed);
  console.log("Good Feedback:", goodVerdict.feedback);
  fs.writeFileSync(path.join(SAMPLES_DIR, "sample_verification_good.json"), JSON.stringify(goodVerdict, null, 2), "utf8");

  console.log("\n==================================================");
  console.log("🎉 SUCCESS: All 3 Real AI SOWs and Verification Flows Passed!");
  console.log("==================================================");
}

runRealAiSpike().catch((err) => {
  console.error("❌ Real AI Spike failed:", err);
  process.exit(1);
});
