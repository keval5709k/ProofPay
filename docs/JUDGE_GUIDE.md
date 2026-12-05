# Judge Guide

The live demo is sandbox-only. No real funds are used.

1. Open the hosted URL and select **Load Demo Project**.
2. In the Client view, fund milestone 1. Complete PayPal's sandbox approval using the sandbox buyer credentials supplied separately in the submission testing instructions.
3. Back in ProofPay, switch to **Freelancer** and paste `demo-assets/weak.txt`. Submit it. The first attempt should request a revision because it lacks the required phrase, word count, and third benefit block.
4. Paste `demo-assets/good.txt` and submit again. It satisfies the demo criteria; with auto-release on, ProofPay captures the sandbox authorization and displays the PayPal capture ID.
5. Switch to Client view to inspect the append-only ledger. It records orders, authorizations, verification results, captures, voids, reauthorizations, and signature-verified PayPal webhooks.

For the human-review path, turn auto-release off when creating a project or submit a low-confidence result. The Client view then offers **Approve & Capture Payment** and **Reject & Void Authorization**.

Webhooks need the hosted Render URL. Register that URL as `https://YOUR-SERVICE.onrender.com/webhooks/paypal` in the PayPal Developer Dashboard and copy the generated webhook ID into `PAYPAL_WEBHOOK_ID`.
