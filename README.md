# ProofPay

> AI-verified milestone payments for freelancers, built on PayPal (sandbox) for the "Build What's Next with PayPal and AI" hackathon.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](file:///Users/kevalchorada/Desktop/proofPay/LICENSE)

---

## What It Is
ProofPay is a milestone-based payment platform where a client and a freelancer agree on a job, AI generates testable acceptance criteria, and milestone funds are authorized via PayPal sandbox. When the freelancer submits their work, AI inspects the submission against each criterion, quotes verbatim evidence, and gates the release of funds. If all criteria pass, ProofPay captures the payment automatically; if any criteria fail, clear actionable feedback is provided and human review or revision workflows kick in.

## The Problem
Freelancers fear non-payment after investing time and effort into a project, while clients fear paying upfront for deliverables that fail to meet specifications. This tension creates friction, delays, and payment disputes. ProofPay resolves this by introducing a neutral, evidence-based AI verifier on top of PayPal's authorize and capture payment rails.

## Live Demo
- **Hosted URL:** Coming soon (Render Web Service)

---

## How ProofPay Uses PayPal

ProofPay interacts directly with PayPal's REST APIs (sandbox only) using Node.js built-in `fetch` without intermediary SDKs:

1. **OAuth2 Authentication** (`POST /v1/oauth2/token`): Caches client credentials access tokens in-memory.
2. **Create Order** (`POST /v2/checkout/orders`): Creates an order with `intent: "AUTHORIZE"`, a unique `PayPal-Request-Id` for idempotency, and experience context for sandbox approval redirection.
3. **Authorize Payment** (`POST /v2/checkout/orders/{order_id}/authorize`): Locks buyer funds on milestone approval and moves the milestone status to `FUNDED`.
4. **Capture Payment** (`POST /v2/payments/authorizations/{authorization_id}/capture`): Triggers auto-release or client-approved release of funds upon verified milestone completion, using idempotent keys (`capture-{milestoneId}`).
5. **Void Authorization** (`POST /v2/payments/authorizations/{authorization_id}/void`): Releases held funds back to the client if a milestone is canceled or human review rejects the submission.
6. **Reauthorize Payment** (`POST /v2/payments/authorizations/{authorization_id}/reauthorize`): Allows extending authorization holds beyond the 3-day honor period within the 29-day sandbox window.
7. **Webhooks** (`POST /webhooks/paypal`): Verifies webhook signatures using `POST /v1/notifications/verify-webhook-signature` to maintain an append-only audit ledger of PayPal payment lifecycle events.

---

## How ProofPay Uses AI

ProofPay integrates an LLM (Anthropic Messages API by default, swappable via `src/ai.js`) across two critical lifecycle stages:

1. **Contract → Milestones & Criteria Generation**: Takes a Statement of Work (SOW) and budget, breaks them into 2–4 milestones, adjusts milestone amounts to sum exactly to the budget, and creates objective, testable criteria (`ai`, `min_words`, `contains_text`).
2. **Work Verification with Strict Server-Side Trust Rules**:
   - **Deterministic first**: Word count and phrase containment are checked in pure Node.js code.
   - **Verbatim evidence validation**: For AI criteria, the LLM must provide a verbatim quote from the submission. The server independently checks that the evidence quote exists in the submission text; missing quotes cause an immediate fail.
   - **Confidence gating**: Any `confidence: "low"` rating routes the milestone to human client review (`AWAITING_CLIENT`) rather than auto-release.
   - **Prompt injection defense**: Submissions are treated as untrusted data with strict system boundaries preventing instructions inside submissions from overriding evaluation rules.

---

## Architecture Diagram

```mermaid
flowchart LR
  subgraph Browser
    UI[Static UI: index.html / project.html]
  end
  subgraph Server[Express Application]
    API[REST API Routes]
    SM[State Machine & Money Rules]
    AI[ai.js Adapter]
    PP[paypal.js Client]
    DB[(SQLite: proofpay.db)]
  end
  UI -->|fetch| API
  API --> SM
  SM --> DB
  SM --> AI
  SM --> PP
  AI -->|HTTPS| LLM[(AI Provider)]
  PP -->|HTTPS| PAYPAL[(PayPal Sandbox REST API)]
  PAYPAL -.Webhooks.-> API
  UI -->|Redirect Approval| PAYPALUI[PayPal Sandbox Approval Page]
  PAYPALUI -->|Return URL| API
```

---

## Getting Started Locally

### Prerequisites
- Node.js 20+ (test with `node -v`)
- npm 10+
- A PayPal Developer account ([developer.paypal.com](https://developer.paypal.com/))
- Anthropic API key (or configured AI provider)

### Installation
```bash
git clone https://github.com/your-username/proofpay.git
cd proofpay
npm install
```

### Environment Configuration
Copy the example environment file:
```bash
cp .env.example .env
```
Open `.env` and configure:
```ini
PORT=3000
BASE_URL=http://localhost:3000
PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID=your_paypal_sandbox_client_id
PAYPAL_CLIENT_SECRET=your_paypal_sandbox_client_secret
PAYPAL_WEBHOOK_ID=
AI_PROVIDER=anthropic
AI_API_KEY=your_ai_api_key
AI_MODEL=claude-3-5-sonnet-20241022
AI_MOCK=0
MAX_MILESTONE_USD=50
MAX_BUDGET_USD=150
REAUTH_AFTER_HOURS=72
ADMIN_KEY=dev_admin_key
DB_PATH=./proofpay.db
```

### PayPal Sandbox Account Setup
1. Go to [developer.paypal.com](https://developer.paypal.com/) → **Dashboard** → **Apps & Credentials**.
2. Switch to **Sandbox** and click **Create App**. Copy your Client ID and Client Secret into `.env`.
3. Under **Testing Tools** → **Sandbox Accounts**, note:
   - One **Business Account** (merchant receiving payments).
   - One **Personal Account** (client funding milestones).

### Running the Server
```bash
npm start
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

### Running Tests
Automated tests use Node's built-in test runner (`node:test`):
```bash
npm test
```

## Demo Walkthrough

1. Open the app and select **Load Demo Project**.
2. As the client, fund the first milestone in PayPal Sandbox. The authorization holds sandbox funds; it does not pay the freelancer yet.
3. Switch to the freelancer perspective and submit [`demo-assets/weak.txt`](demo-assets/weak.txt). ProofPay returns evidence-based feedback and requests a revision.
4. Submit [`demo-assets/good.txt`](demo-assets/good.txt). The criteria pass, and auto-release captures the sandbox authorization. The milestone card and audit ledger show the resulting PayPal IDs.
5. The client can manually approve or void a milestone routed to review. A hosted deployment can additionally display verified PayPal webhook events in its ledger.

For a concise judge click-path and webhook setup, see [`docs/JUDGE_GUIDE.md`](docs/JUDGE_GUIDE.md). The deployment blueprint is in [`render.yaml`](render.yaml).

---

## Known Limitations

- **Escrow-Lite**: ProofPay uses PayPal's native `AUTHORIZE` and `CAPTURE` flow rather than a licensed escrow or multi-party marketplace disbursement system.
- **Authorization Window**: PayPal authorizations have a 3-day honor period during which captures are guaranteed, and are valid for up to 29 days total.
- **Reauthorization**: Demonstrated in code and sandbox tests, but subject to PayPal sandbox limitations on elapsed time.
- **Role Switcher**: The UI includes a client/freelancer perspective toggle for demonstration purposes; production deployments require full authentication.
- **Sandbox Only**: Built exclusively for PayPal sandbox environments; safeguards prevent execution in live environments.
- **Hosted Database**: Render's standard web-service disk is ephemeral; the demo project is reseeded whenever the database is empty.

---

## Tools Used

- **PayPal REST API** (OAuth2, Orders v2, Payments v2, Webhooks)
- **Anthropic Messages API / LLM** for milestone planning and evidence verification
- **Node.js 20+** & **Express**
- **better-sqlite3** for local embedded database storage
- **Vanilla HTML5, CSS3, & JavaScript** for lightweight UI without build steps
- **Render** for public web hosting

---

## License

This project is open-source under the [MIT License](file:///Users/kevalchorada/Desktop/proofPay/LICENSE).
