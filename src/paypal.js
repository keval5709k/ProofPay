/**
 * ProofPay — PayPal REST API Client (Sandbox Only)
 *
 * Implements Section 7 & Section 9:
 * - Hardcoded Sandbox URL (refuses to run if PAYPAL_ENV !== "sandbox")
 * - In-memory OAuth2 token caching
 * - Orders v2 create order with intent: AUTHORIZE
 * - Orders v2 authorize order
 * - Payments v2 capture authorization with idempotency key
 * - Payments v2 void authorization
 */

import dotenv from "dotenv";

dotenv.config();

const PAYPAL_ENV = process.env.PAYPAL_ENV;
if (PAYPAL_ENV !== "sandbox") {
  throw new Error("Refusing to start: ProofPay only supports PAYPAL_ENV=sandbox");
}

const SANDBOX_BASE = "https://api-m.sandbox.paypal.com";

let cachedToken = null;
let tokenExpiresAt = 0;

export async function getAccessToken(options = {}) {
  if (options.isTest) {
    return "mock-access-token";
  }

  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 60000) {
    return cachedToken;
  }

  const clientId = process.env.PAYPAL_CLIENT_ID;
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET must be configured");
  }

  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch(`${SANDBOX_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal OAuth2 failed [${res.status}]: ${errorText}`);
  }

  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = now + (data.expires_in * 1000);
  return cachedToken;
}

export async function createOrder({
  milestoneId,
  amountUsd,
  attemptNumber = 1,
  returnUrl,
  cancelUrl,
  options = {}
}) {
  if (options.isTest) {
    const mockOrderId = `MOCK-ORDER-${milestoneId}`;
    return {
      id: mockOrderId,
      orderId: mockOrderId,
      status: "PAYER_ACTION_REQUIRED",
      approvalUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${mockOrderId}`
    };
  }

  const token = await getAccessToken(options);
  const formattedAmount = Number(amountUsd).toFixed(2);
  const requestId = `order-${milestoneId}-${attemptNumber}`;

  const payload = {
    intent: "AUTHORIZE",
    purchase_units: [
      {
        reference_id: milestoneId,
        custom_id: milestoneId,
        description: `Milestone: ${milestoneId}`,
        amount: {
          currency_code: "USD",
          value: formattedAmount
        }
      }
    ],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: "ProofPay Escrow-Lite",
          shipping_preference: "NO_SHIPPING",
          user_action: "PAY_NOW",
          return_url: returnUrl,
          cancel_url: cancelUrl
        }
      }
    }
  };

  const res = await fetch(`${SANDBOX_BASE}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": requestId
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal createOrder failed [${res.status}]: ${errorText}`);
  }

  const data = await res.json();
  const approvalLink = data.links?.find(
    (l) => l.rel === "payer-action" || l.rel === "approve"
  )?.href;

  return {
    ...data,
    orderId: data.id,
    approvalUrl: approvalLink
  };
}

export async function authorizeOrder(orderId, options = {}) {
  if (options.isTest) {
    return {
      id: `MOCK-AUTH-${orderId}`,
      status: "CREATED",
      amount: { value: "10.00", currency_code: "USD" }
    };
  }

  const token = await getAccessToken(options);
  const res = await fetch(`${SANDBOX_BASE}/v2/checkout/orders/${orderId}/authorize`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({})
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal authorizeOrder failed [${res.status}]: ${errorText}`);
  }

  const data = await res.json();
  const authorization = data.purchase_units?.[0]?.payments?.authorizations?.[0];
  if (!authorization) {
    throw new Error("No authorization details returned in PayPal response");
  }

  return authorization;
}

export async function captureAuthorization({ authorizationId, milestoneId, options = {} }) {
  if (options.isTest) {
    return {
      id: `MOCK-CAPTURE-${authorizationId}`,
      status: "COMPLETED",
      amount: { value: "10.00", currency_code: "USD" }
    };
  }

  const token = await getAccessToken(options);
  const requestId = `capture-${milestoneId}`;

  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/capture`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": requestId
    },
    body: JSON.stringify({
      final_capture: true
    })
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal capture failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

export async function voidAuthorization(authorizationId, options = {}) {
  if (options.isTest) {
    return { status: "VOIDED" };
  }

  const token = await getAccessToken(options);
  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/void`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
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

/**
 * Reauthorize an existing authorization after its three-day honor period.
 * PayPal returns a new authorization ID, which must be used for later capture.
 */
export async function reauthorizeAuthorization(authorizationId, options = {}) {
  if (options.isTest) {
    return {
      id: `MOCK-REAUTH-${authorizationId}`,
      status: "CREATED"
    };
  }

  const token = await getAccessToken(options);
  const res = await fetch(`${SANDBOX_BASE}/v2/payments/authorizations/${authorizationId}/reauthorize`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({})
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal reauthorize failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

/** Verify a webhook with PayPal before it is added to the audit ledger. */
export async function verifyWebhookSignature({ headers, event, options = {} }) {
  if (options.isTest) {
    return { verification_status: headers["paypal-transmission-id"] === "valid-test-webhook" ? "SUCCESS" : "FAILURE" };
  }

  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId) {
    throw new Error("PAYPAL_WEBHOOK_ID is not configured");
  }

  const token = await getAccessToken(options);
  const payload = {
    auth_algo: headers["paypal-auth-algo"],
    cert_url: headers["paypal-cert-url"],
    transmission_id: headers["paypal-transmission-id"],
    transmission_sig: headers["paypal-transmission-sig"],
    transmission_time: headers["paypal-transmission-time"],
    webhook_id: webhookId,
    webhook_event: event
  };

  const res = await fetch(`${SANDBOX_BASE}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`PayPal webhook verification failed [${res.status}]: ${errorText}`);
  }

  return await res.json();
}

