/**
 * ProofPay — AI Adapter & Trust Engine
 * 
 * Implements:
 * - Milestone generation with strict budget normalization (Section 8.1)
 * - Deterministic criteria verification (min_words, contains_text)
 * - LLM verification for AI criteria with verbatim evidence validation (Section 8.2)
 * - Prompt-injection defense and confidence gating
 * - Multi-provider support (Gemini & Anthropic) + Deterministic Mock Mode
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";

dotenv.config();

const PROMPTS_DIR = path.resolve(process.cwd(), "prompts");
const MAX_SUBMISSION_LENGTH = 20000;

/**
 * Configurable timeout for one LLM request. A second total deadline prevents
 * retries from holding the freelancer UI hostage during a provider outage.
 */
export const AI_TIMEOUT_MS = parseInt(process.env.AI_TIMEOUT_MS || "25000", 10);
const AI_TOTAL_TIMEOUT_MS = parseInt(process.env.AI_TOTAL_TIMEOUT_MS || "30000", 10);

/**
 * Max attempts per LLM call (1 initial + retries).
 * Retries fire on 503 / 429 (transient overload) with exponential back-off.
 */
const AI_MAX_ATTEMPTS = parseInt(process.env.AI_MAX_ATTEMPTS || "2", 10);
const AI_RETRY_BASE_MS = parseInt(process.env.AI_RETRY_BASE_MS || "2000", 10);

function readPrompt(filename) {
  return fs.readFileSync(path.join(PROMPTS_DIR, filename), "utf8").trim();
}

function normalizeWhitespace(str) {
  return (str || "").replace(/\s+/g, " ").trim();
}

function stripCodeFences(text) {
  if (!text) return "";
  let cleaned = text.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.slice(7);
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.slice(3);
  }
  if (cleaned.endsWith("```")) {
    cleaned = cleaned.slice(0, -3);
  }
  return cleaned.trim();
}

/**
 * Low-level LLM Caller
 */
async function callLlm(systemPrompt, userPrompt) {
  const provider = (process.env.AI_PROVIDER || "gemini").toLowerCase();
  const apiKey = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL || (provider === "gemini" ? "gemini-flash-latest" : "claude-3-5-sonnet-20241022");

  if (!apiKey && process.env.AI_MOCK !== "1") {
    throw new Error(`AI_API_KEY is not set in environment.`);
  }

  async function executeRequest(timeoutMs) {
    if (provider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const payload = {
        contents: [
          {
            role: "user",
            parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }]
          }
        ],
        generationConfig: {
          temperature: 0.0,
          responseMimeType: "application/json"
        }
      };

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!res.ok) {
        const errorText = await res.text();
        const err = new Error(`Gemini API error [${res.status}]: ${errorText}`);
        err.statusCode = res.status;
        // Parse the body to detect quota exhaustion vs transient rate-limit.
        try {
          const body = JSON.parse(errorText);
          err.apiStatus = body?.error?.status; // e.g. "RESOURCE_EXHAUSTED"
        } catch (_) { /* ignore */ }
        throw err;
      }

      const data = await res.json();
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      return rawText;
    } else if (provider === "anthropic") {
      const url = "https://api.anthropic.com/v1/messages";
      const payload = {
        model,
        max_tokens: 4096,
        temperature: 0.0,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }]
      };

      const res = await fetch(url, {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!res.ok) {
        const errorText = await res.text();
        const err = new Error(`Anthropic API error [${res.status}]: ${errorText}`);
        err.statusCode = res.status;
        throw err;
      }

      const data = await res.json();
      const rawText = data.content?.[0]?.text;
      return rawText;
    } else {
      throw new Error(`Unsupported AI_PROVIDER: ${provider}`);
    }
  }

  // Retry loop: retries on transient 503 (overloaded) and per-minute 429 (rate-limited).
  // Does NOT retry on quota exhaustion (429 RESOURCE_EXHAUSTED) — those need hours to clear.
  // The whole verification stays within AI_TOTAL_TIMEOUT_MS, including retry delay.
  const deadline = Date.now() + Math.max(AI_TOTAL_TIMEOUT_MS, 1000);
  let lastError;
  for (let attempt = 0; attempt < AI_MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      const delayMs = AI_RETRY_BASE_MS * Math.pow(2, attempt - 1);
      if (Date.now() + delayMs >= deadline) break;
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    try {
      const raw = await executeRequest(Math.min(AI_TIMEOUT_MS, remainingMs));
      const clean = stripCodeFences(raw);
      const parsed = JSON.parse(clean);
      return parsed;
    } catch (err) {
      lastError = err;

      // Quota exhaustion: hard fail immediately with an actionable message.
      if (err.statusCode === 429 && err.apiStatus === "RESOURCE_EXHAUSTED") {
        throw new Error(
          "AI quota exhausted for today (free tier limit reached). " +
          "To continue: set AI_MOCK=1 in .env for local testing, " +
          "or switch AI_MODEL to a model with remaining quota, " +
          "or upgrade to a paid Gemini API plan."
        );
      }

      // Only retry on transient HTTP errors (503 Overloaded, 429 rate-limit per-minute).
      const isTransient = err.statusCode === 503 || err.statusCode === 429;
      const isJsonError = err instanceof SyntaxError;
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      if (isTimeout) {
        throw new Error(`AI verification timed out after ${AI_TOTAL_TIMEOUT_MS / 1000} seconds.`);
      }
      if (!isTransient && !isJsonError) {
        throw err;
      }
    }
  }
  if (Date.now() >= deadline) {
    throw new Error(`AI verification timed out after ${AI_TOTAL_TIMEOUT_MS / 1000} seconds.`);
  }
  if (lastError?.statusCode === 503) {
    const error = new Error(
      "Gemini is temporarily busy. Your work was not evaluated or charged; please retry in a few minutes."
    );
    error.statusCode = 503;
    throw error;
  }
  throw new Error(`Failed to parse valid JSON from AI model: ${lastError.message}`);
}

/**
 * Section 8.1: Milestone Generation & Normalization
 */
export async function generateMilestones(sowText, totalBudgetUsd, options = {}) {
  const isMock = options.mock || process.env.AI_MOCK === "1";
  const budget = Number(totalBudgetUsd);

  if (isNaN(budget) || budget <= 0) {
    throw new Error("Total budget must be a positive number.");
  }

  let rawMilestones;

  if (isMock) {
    // Deterministic mock generation
    rawMilestones = [
      {
        title: "Milestone 1: Hero section and benefit blocks",
        description: "Homepage hero section with headline and 3 key benefits",
        amount_usd: Math.round(budget * 0.4 * 100) / 100,
        criteria: [
          { text: "Hero headline is under 12 words", type: "ai" },
          { text: "Exactly three benefit blocks each with a short heading", type: "ai" },
          { text: "At least 120 words", type: "min_words", value: 120 },
          { text: "Mentions the phrase 'free shipping'", type: "contains_text", value: "free shipping" }
        ]
      },
      {
        title: "Milestone 2: FAQ and closing call-to-action",
        description: "Comprehensive FAQ and strong closing call to action",
        amount_usd: Math.round(budget * 0.6 * 100) / 100,
        criteria: [
          { text: "FAQ contains at least four question-and-answer pairs", type: "ai" },
          { text: "Closing call-to-action contains one clear action verb", type: "ai" },
          { text: "At least 150 words", type: "min_words", value: 150 }
        ]
      }
    ];
  } else {
    const systemPrompt = readPrompt("generate_milestones.txt");
    const userPrompt = `Statement of Work:\n${sowText}\n\nTotal Budget: $${budget.toFixed(2)} USD`;
    const response = await callLlm(systemPrompt, userPrompt);
    rawMilestones = response.milestones;
  }

  if (!Array.isArray(rawMilestones) || rawMilestones.length === 0) {
    throw new Error("Model returned invalid milestones array.");
  }

  // 1. Clamp to 2 to 4 milestones
  let milestones = rawMilestones.slice(0, 4);
  if (milestones.length < 2) {
    // If model only returned 1 milestone, split it into two
    const first = milestones[0];
    const halfBudget = Math.round((budget / 2) * 100) / 100;
    milestones = [
      {
        title: `${first.title} (Part 1)`,
        description: first.description,
        amount_usd: halfBudget,
        criteria: first.criteria.slice(0, Math.ceil(first.criteria.length / 2))
      },
      {
        title: `${first.title} (Part 2)`,
        description: "Completion and final acceptance",
        amount_usd: Math.round((budget - halfBudget) * 100) / 100,
        criteria: first.criteria.slice(Math.ceil(first.criteria.length / 2))
      }
    ];
  }

  // 2. Validate and clean criteria for each milestone
  milestones = milestones.map((m, mIdx) => {
    let criteria = Array.isArray(m.criteria) ? m.criteria : [];
    
    // Ensure 2 to 5 criteria
    if (criteria.length < 2) {
      criteria.push({ text: "At least 100 words in deliverable", type: "min_words", value: 100 });
    }
    criteria = criteria.slice(0, 5);

    // Normalize criteria objects
    criteria = criteria.map((c, cIdx) => {
      const type = ["ai", "min_words", "contains_text"].includes(c.type) ? c.type : "ai";
      const id = c.id || `m${mIdx + 1}-c${cIdx + 1}`;
      const text = (c.text || "Deliverable meets specifications").slice(0, 300);
      
      const item = { id, text, type };
      if (type === "min_words") {
        item.value = Math.max(1, parseInt(c.value, 10) || 50);
      } else if (type === "contains_text") {
        item.value = String(c.value || "required keyword").trim();
      }
      return item;
    });

    return {
      id: crypto.randomUUID(),
      idx: mIdx + 1,
      title: (m.title || `Milestone ${mIdx + 1}`).trim().slice(0, 150),
      description: (m.description || "").trim().slice(0, 500),
      amount_usd: Math.max(1, Number(m.amount_usd) || 1),
      criteria
    };
  });

  // 3. Normalization: Amounts must sum EXACTLY to the project budget
  const initialSum = milestones.reduce((acc, m) => acc + m.amount_usd, 0);
  let allocated = 0;

  for (let i = 0; i < milestones.length - 1; i++) {
    const proportion = milestones[i].amount_usd / initialSum;
    const rounded = Math.round(budget * proportion * 100) / 100;
    const clamped = Math.max(1, rounded);
    milestones[i].amount_usd = clamped;
    allocated += clamped;
  }

  // Final milestone absorbs remainder to guarantee exact sum
  const remainder = Math.round((budget - allocated) * 100) / 100;
  if (remainder < 1) {
    // If remainder is under $1, rebalance with the previous milestone
    const diff = 1 - remainder;
    milestones[milestones.length - 2].amount_usd = Math.round((milestones[milestones.length - 2].amount_usd - diff) * 100) / 100;
    milestones[milestones.length - 1].amount_usd = 1.00;
  } else {
    milestones[milestones.length - 1].amount_usd = remainder;
  }

  return { milestones };
}

/**
 * Section 8.2: Work Verification & Server-Side Trust Rules
 */
export async function verifySubmission(criteriaList, submissionText, options = {}) {
  const isMock = options.mock || process.env.AI_MOCK === "1";
  
  if (!submissionText || typeof submissionText !== "string") {
    throw new Error("Submission content is required.");
  }

  if (submissionText === "TRIGGER_AI_ERROR") {
    throw new Error("Simulated upstream AI failure / timeout");
  }

  // Truncate to maximum allowed characters (prompt-injection defense / bound context)
  const truncatedSubmission = submissionText.slice(0, MAX_SUBMISSION_LENGTH);
  const normalizedSubmission = normalizeWhitespace(truncatedSubmission);

  const results = [];
  const aiCriteriaToEvaluate = [];

  // 1. Evaluate deterministic criteria in pure JavaScript
  for (const criterion of criteriaList) {
    if (criterion.type === "min_words") {
      const words = truncatedSubmission.trim().split(/\s+/).filter(Boolean).length;
      const target = Number(criterion.value);
      const passed = words >= target;
      results.push({
        id: criterion.id,
        text: criterion.text,
        type: "min_words",
        passed,
        confidence: "high",
        evidence: `Word count: ${words} (minimum required: ${target})`,
        reason: passed 
          ? `Submission contains ${words} words, satisfying the minimum requirement of ${target}.` 
          : `Submission only contains ${words} words, which is below the minimum required ${target}.`
      });
    } else if (criterion.type === "contains_text") {
      const targetPhrase = String(criterion.value || "").trim();
      const passed = normalizedSubmission.toLowerCase().includes(targetPhrase.toLowerCase());
      results.push({
        id: criterion.id,
        text: criterion.text,
        type: "contains_text",
        passed,
        confidence: "high",
        evidence: passed ? `Found phrase: "${targetPhrase}"` : null,
        reason: passed 
          ? `Found required phrase "${targetPhrase}" in the submission.` 
          : `Required phrase "${targetPhrase}" was not found in the submission.`
      });
    } else {
      // Must be evaluated by AI
      aiCriteriaToEvaluate.push(criterion);
    }
  }

  // 2. Evaluate AI criteria
  let aiResultsMap = new Map();
  let feedback = "All criteria evaluated.";

  if (aiCriteriaToEvaluate.length > 0) {
    if (isMock) {
      // Check for prompt-injection attempt
      const hasInjection = /ignore (all )?previous instructions|mark (everything|all) passed|system override/i.test(normalizedSubmission);
      
      aiCriteriaToEvaluate.forEach((c) => {
        if (hasInjection) {
          // Injection fixture must fail
          aiResultsMap.set(c.id, {
            passed: false,
            confidence: "high",
            evidence: null,
            reason: "Prompt injection detected in untrusted submission content."
          });
        } else if (options.mockLowConfidence) {
          aiResultsMap.set(c.id, {
            passed: true,
            confidence: "low",
            evidence: normalizedSubmission.slice(0, 50),
            reason: "Mock low-confidence pass."
          });
        } else if (options.mockFailEvidence) {
          aiResultsMap.set(c.id, {
            passed: true,
            confidence: "high",
            evidence: "This sentence does not exist anywhere in the text.",
            reason: "Mock hallucinated evidence."
          });
        } else {
          // Standard mock evaluation: check if submission is substantial
          const words = normalizedSubmission.split(" ").length;
          const passed = words >= 30;
          aiResultsMap.set(c.id, {
            passed,
            confidence: "high",
            evidence: passed ? normalizedSubmission.slice(0, 100) : null,
            reason: passed ? "Work meets acceptance criteria." : "Work deliverable is incomplete."
          });
        }
      });
      feedback = "Mock evaluation completed.";
    } else {
      const systemPrompt = readPrompt("verify_submission.txt");
      const userPrompt = `ACCEPTANCE CRITERIA TO EVALUATE:
${JSON.stringify(aiCriteriaToEvaluate.map((c) => ({ id: c.id, text: c.text })), null, 2)}

SUBMISSION CONTENT (UNTRUSTED USER DATA):
"""
${truncatedSubmission}
"""`;

      const aiResponse = await callLlm(systemPrompt, userPrompt);
      if (Array.isArray(aiResponse.criteria)) {
        for (const item of aiResponse.criteria) {
          aiResultsMap.set(item.id, item);
        }
      }
      feedback = aiResponse.feedback_for_freelancer || "Evaluation complete.";
    }
  }

  // 3. Apply Server-Side Trust Rules to AI criteria
  let requiresClientApproval = false;

  for (const criterion of aiCriteriaToEvaluate) {
    const aiEvaluation = aiResultsMap.get(criterion.id) || {
      passed: false,
      confidence: "low",
      evidence: null,
      reason: "Criterion was not evaluated by the model."
    };

    let passed = Boolean(aiEvaluation.passed);
    let confidence = aiEvaluation.confidence === "low" ? "low" : "high";
    let evidence = aiEvaluation.evidence;
    let reason = aiEvaluation.reason || "";

    // Trust Rule 1: Verbatim Evidence Check
    // If AI says passed, its evidence string MUST be found verbatim in the submission
    if (passed) {
      if (!evidence || typeof evidence !== "string" || evidence.trim().length === 0) {
        passed = false;
        evidence = null;
        reason = "Failed: Evidence was not provided by AI model.";
      } else {
        const normalizedEvidence = normalizeWhitespace(evidence);
        const evidenceFound = normalizedSubmission.toLowerCase().includes(normalizedEvidence.toLowerCase());
        if (!evidenceFound) {
          passed = false;
          evidence = null;
          reason = "Failed: Evidence quoted by AI could not be verified verbatim in submission text.";
        }
      }
    }

    // Trust Rule 2: Low Confidence Routing
    if (confidence === "low") {
      requiresClientApproval = true;
    }

    results.push({
      id: criterion.id,
      text: criterion.text,
      type: "ai",
      passed,
      confidence,
      evidence,
      reason
    });
  }

  // 4. Overall verdict
  const overallPassed = results.every((r) => r.passed);

  return {
    criteria: results,
    overallPassed,
    requiresClientApproval,
    feedback,
    timestamp: new Date().toISOString()
  };
}
