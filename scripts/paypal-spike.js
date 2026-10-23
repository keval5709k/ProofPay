#!/usr/bin/env node

/**
 * ProofPay — Phase 1 PayPal Spike
 * 
 * Standalone script to verify PayPal Sandbox integration:
 * 1. OAuth2 token retrieval
 * 2. Order creation with intent: AUTHORIZE
 * 3. Approval flow (via local redirect listener or terminal)
 * 4. Authorize order
 * 5. Capture authorization
 * 6. Optional: Void & Reauthorize tests
 */

import http from "node:http";
import readline from "node:readline";
import crypto from "node:crypto";
import dotenv from "dotenv";

dotenv.config();

const PAYPAL_ENV = process.env.PAYPAL_ENV;
const CLIENT_ID = process.env.PAYPAL_CLIENT_ID;
const CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET;
const PORT = parseInt(process.env.PORT || "3000", 10);
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

// Enforce Section 9 Money-Safety Rule 1: Sandbox only
if (PAYPAL_ENV !== "sandbox") {
  console.error("FATAL: ProofPay only supports PAYPAL_ENV=sandbox. Refusing to run.");
  process.exit(1);
}

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("FATAL: PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET must be set in .env");
  process.exit(1);
}

const SANDBOX_BASE = "https://api-m.sandbox.paypal.com";

async function getAccessToken() {
  const credentials = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
  const res = await fetch(`${SANDBOX_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`OAuth2 failed [${res.status}]: ${errorText}`);
  }

  const data = await res.json();
  return data.access_token;
}

async function createAuthorizeOrder(accessToken, milestoneId = "spike-m1", amountUsd = "10.00") {
  const requestId = `order-${milestoneId}-${Date.now()}`;
  const payload = {
    intent: "AUTHORIZE",
    purchase_units: [
      {
        reference_id: milestoneId,
        custom_id: milestoneId,
        description: `Milestone: ${milestoneId}`,
        amount: {
          currency_code: "USD",
          value: amountUsd
        }
      }
    ],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: "ProofPay Escrow-Lite",
          shipping_preference: "NO_SHIPPING",
          user_action: "PAY_NOW",
          return_url: `${BASE_URL}/paypal/return?milestone=${milestoneId}`,
          cancel_url: `${BASE_URL}/paypal/cancel?milestone=${milestoneId}`
        }
      }
    }
  };

  const res = await fetch(`${SANDBOX_BASE}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": requestId
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Create order failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

async function authorizeOrder(accessToken, orderId) {
  const res = await fetch(`${SANDBOX_BASE}/v2/checkout/orders/${orderId}/authorize`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({})
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Authorize order failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

async function captureAuthorization(accessToken, authorizationId, milestoneId = "spike-m1") {
  const requestId = `capture-${milestoneId}-${Date.now()}`;
  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/capture`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": requestId
    },
    body: JSON.stringify({
      final_capture: true
    })
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Capture failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

async function voidAuthorization(accessToken, authorizationId) {
  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/void`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    }
  });

  if (res.status === 204) {
    return { status: "VOIDED" };
  }

  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: res.status, body: text };
  }
}

async function testReauthorize(accessToken, authorizationId, amountUsd = "10.00") {
  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/reauthorize`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      amount: {
        currency_code: "USD",
        value: amountUsd
      }
    })
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { status: res.status, body: text };
  }
  return { httpStatus: res.status, data: json };
}

function promptLine(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function run() {
  console.log("==================================================");
  console.log("        PROOFPAY — PAYPAL SANDBOX SPIKE           ");
  console.log("==================================================");
  console.log(`Environment : ${PAYPAL_ENV}`);
  console.log(`Endpoint    : ${SANDBOX_BASE}`);
  console.log(`Local Return: ${BASE_URL}/paypal/return`);
  console.log("--------------------------------------------------\n");

  console.log("Step 1: Fetching OAuth2 Access Token...");
  const token = await getAccessToken();
  console.log("✓ OAuth2 token obtained successfully.\n");

  const milestoneId = `spike-${crypto.randomBytes(4).toString("hex")}`;
  console.log(`Step 2: Creating AUTHORIZE Order for $10.00 (milestone: ${milestoneId})...`);
  const order = await createAuthorizeOrder(token, milestoneId, "10.00");
  const orderId = order.id;
  const approvalLink = order.links.find((l) => l.rel === "payer-action" || l.rel === "approve")?.href;

  console.log(`✓ Order Created!`);
  console.log(`  Order ID     : ${orderId}`);
  console.log(`  Order Status : ${order.status}`);
  console.log(`\n--------------------------------------------------`);
  console.log(`👉 PLEASE APPROVE THE ORDER IN YOUR BROWSER:`);
  console.log(approvalLink);
  console.log(`--------------------------------------------------`);
  console.log(`\nLog in using your Sandbox Personal (Buyer) account and confirm.`);
  console.log(`Waiting for redirect callback at ${BASE_URL}/paypal/return ...\n`);

  // Start temporary local HTTP server to receive the redirect
  let approvalResolve;
  const approvalPromise = new Promise((resolve) => {
    approvalResolve = resolve;
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, BASE_URL);
    if (url.pathname === "/paypal/return") {
      const returnedToken = url.searchParams.get("token") || orderId;
      const payerId = url.searchParams.get("PayerID");

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <!DOCTYPE html>
        <html>
        <head><title>ProofPay Sandbox Spike</title><style>body{font-family:system-ui,sans-serif;padding:40px;background:#0f172a;color:#f8fafc;text-align:center;}h1{color:#38bdf8;}code{background:#1e293b;padding:4px 8px;border-radius:4px;color:#a5f3fc;}</style></head>
        <body>
          <h1>✓ Approval Received!</h1>
          <p>Order ID: <code>${returnedToken}</code></p>
          <p>Payer ID: <code>${payerId || "N/A"}</code></p>
          <p>You can return to the terminal. Authorization and Capture are proceeding.</p>
        </body>
        </html>
      `);

      approvalResolve({ orderId: returnedToken, payerId });
    } else if (url.pathname === "/paypal/cancel") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>Payment Cancelled</h1><p>You cancelled the sandbox approval.</p>");
      console.log("Approval cancelled by user on PayPal page.");
    } else {
      res.writeHead(404);
      res.end("Not Found");
    }
  });

  server.listen(PORT);

  // Allow manual entry in case browser redirect cannot reach localhost
  const manualPromise = promptLine("Alternatively, press Enter once approved in browser (or paste order ID if different): ").then((val) => {
    return { orderId: val || orderId, payerId: "manual" };
  });

  const approvalResult = await Promise.race([approvalPromise, manualPromise]);
  server.close();

  console.log(`\nStep 3: Authorizing Order ${approvalResult.orderId}...`);
  const authResponse = await authorizeOrder(token, approvalResult.orderId);
  const authorization = authResponse.purchase_units?.[0]?.payments?.authorizations?.[0];

  if (!authorization) {
    console.error("FATAL: No authorization found in PayPal response:", JSON.stringify(authResponse, null, 2));
    process.exit(1);
  }

  const authorizationId = authorization.id;
  console.log("✓ Authorization Successful!");
  console.log(`  Authorization ID : ${authorizationId}`);
  console.log(`  Auth Status      : ${authorization.status}`);
  console.log(`  Amount           : ${authorization.amount.value} ${authorization.amount.currency_code}`);
  console.log(`  Expiration Time  : ${authorization.expiration_time || "N/A"}`);
  console.log("\n--------------------------------------------------");
  console.log("Choose next action to test:");
  console.log("1. CAPTURE the authorization (full release payment flow)");
  console.log("2. VOID the authorization (client cancellation / reject flow)");
  console.log("3. Test REAUTHORIZE behavior (stretch exploration)");
  console.log("--------------------------------------------------");

  const choice = await promptLine("Enter choice [1/2/3] (default 1): ");

  if (choice === "2") {
    console.log(`\nTesting VOID on authorization ${authorizationId}...`);
    const voidResult = await voidAuthorization(token, authorizationId);
    console.log("✓ Void completed:", voidResult);
  } else if (choice === "3") {
    console.log(`\nTesting REAUTHORIZE on authorization ${authorizationId}...`);
    const reauthResult = await testReauthorize(token, authorizationId, "10.00");
    console.log(`Reauthorize HTTP Status: ${reauthResult.httpStatus}`);
    console.log("Response:", JSON.stringify(reauthResult.data, null, 2));
    console.log("\nNote: PayPal documentation states reauthorization is valid after the 3-day honor period.");
  } else {
    console.log(`\nStep 4: Capturing Authorization ${authorizationId}...`);
    const captureResult = await captureAuthorization(token, authorizationId, milestoneId);
    const captureId = captureResult.id;
    console.log("✓ Capture Successful!");
    console.log(`  Capture ID     : ${captureId}`);
    console.log(`  Capture Status : ${captureResult.status}`);
    console.log(`  Amount         : ${captureResult.amount?.value || "10.00"} ${captureResult.amount?.currency_code || "USD"}`);
    console.log(`  Create Time    : ${captureResult.create_time || new Date().toISOString()}`);
    console.log("\n==================================================");
    console.log("🎉 SUCCESS: Full PayPal Authorize & Capture Flow Verified!");
    console.log(`  Summary of Sandbox IDs:`);
    console.log(`  - Order ID         : ${orderId}`);
    console.log(`  - Authorization ID : ${authorizationId}`);
    console.log(`  - Capture ID       : ${captureId}`);
    console.log("==================================================");
  }
}

run().catch((err) => {
  console.error("\n❌ Error in PayPal spike:", err.message);
  process.exit(1);
});
