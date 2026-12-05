/**
 * ProofPay — Frontend Application Logic
 *
 * Implements:
 * - Project creation & list management (index.html)
 * - Interactive milestone workspace (project.html)
 * - Role switcher (Client vs Freelancer)
 * - Real PayPal Sandbox funding redirection and ID displays
 * - Work submission & AI verification polling
 * - Safe text rendering (textContent only; zero unsafe innerHTML)
 */

// Helper to escape or safely set text content
function setText(element, text) {
  if (typeof element === "string") {
    element = document.getElementById(element);
  }
  if (element) {
    element.textContent = text !== null && text !== undefined ? String(text) : "";
  }
}

// Format USD currency
function formatUsd(amount) {
  const num = parseFloat(amount);
  return isNaN(num) ? "$0.00" : `$${num.toFixed(2)} USD`;
}

// Format relative/readable date
function formatDate(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return isoString;
  }
}

// Show alert banner
function showAlert(containerId, message, type = "info") {
  const container = document.getElementById(containerId);
  if (!container) return;

  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const alertDiv = document.createElement("div");
  alertDiv.className = `alert alert-${type}`;

  const textSpan = document.createElement("span");
  textSpan.textContent = message;
  alertDiv.appendChild(textSpan);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-outline btn-sm";
  closeBtn.textContent = "✕";
  closeBtn.style.padding = "2px 8px";
  closeBtn.onclick = () => {
    container.style.display = "none";
  };
  alertDiv.appendChild(closeBtn);

  container.appendChild(alertDiv);
  container.style.display = "block";
}

/* ==========================================================================
   PAGE: INDEX.HTML
   ========================================================================== */

function initIndexPage() {
  const form = document.getElementById("form-create-project");
  const loadDemoBtn = document.getElementById("btn-load-demo");
  const projectsList = document.getElementById("projects-list");
  const projectsLoading = document.getElementById("projects-loading");
  const projectsEmpty = document.getElementById("projects-empty");
  const projectsCount = document.getElementById("projects-count");

  // Load existing projects
  async function loadProjects() {
    projectsLoading.style.display = "block";
    projectsEmpty.style.display = "none";

    try {
      const res = await fetch("/api/projects");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const projects = data.projects || [];

      projectsLoading.style.display = "none";
      setText(projectsCount, `(${projects.length})`);

      while (projectsList.firstChild) {
        projectsList.removeChild(projectsList.firstChild);
      }

      if (projects.length === 0) {
        projectsEmpty.style.display = "block";
        return;
      }

      projects.forEach((proj) => {
        const item = document.createElement("div");
        item.className = "card";
        item.style.padding = "16px";
        item.style.border = "1px solid var(--border-color)";
        item.style.display = "flex";
        item.style.alignItems = "center";
        item.style.justifyContent = "space-between";
        item.style.flexWrap = "wrap";
        item.style.gap = "12px";

        const infoDiv = document.createElement("div");
        const titleH3 = document.createElement("h3");
        titleH3.style.fontSize = "1rem";
        titleH3.style.fontWeight = "700";
        titleH3.style.marginBottom = "4px";
        setText(titleH3, proj.title);
        infoDiv.appendChild(titleH3);

        const metaP = document.createElement("p");
        metaP.style.fontSize = "0.8rem";
        metaP.style.color = "var(--text-secondary)";
        metaP.textContent = `Budget: ${formatUsd(proj.budget_usd)} • Created: ${formatDate(proj.created_at)}`;
        infoDiv.appendChild(metaP);

        item.appendChild(infoDiv);

        const viewLink = document.createElement("a");
        viewLink.href = `/project.html?id=${encodeURIComponent(proj.id)}`;
        viewLink.className = "btn btn-outline btn-sm";
        viewLink.textContent = "Open Workspace ➔";
        item.appendChild(viewLink);

        projectsList.appendChild(item);
      });
    } catch (err) {
      projectsLoading.style.display = "none";
      showAlert("index-notification", `Failed to load projects: ${err.message}`, "danger");
    }
  }

  // Handle Create Project Form Submit
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById("btn-create-submit");
      const title = document.getElementById("project-title").value.trim();
      const sowText = document.getElementById("project-sow").value.trim();
      const budget = parseFloat(document.getElementById("project-budget").value);
      const autoRelease = document.getElementById("project-auto-release").checked;

      submitBtn.disabled = true;
      submitBtn.textContent = "Creating Project...";

      try {
        const createRes = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            sow_text: sowText,
            budget_usd: budget,
            auto_release: autoRelease
          })
        });

        if (!createRes.ok) {
          const errData = await createRes.json();
          throw new Error(errData.error || `HTTP ${createRes.status}`);
        }

        const project = await createRes.json();

        // Immediately trigger AI milestone generation
        submitBtn.textContent = "AI Generating Milestones...";
        const genRes = await fetch(`/api/projects/${project.id}/generate-milestones`, {
          method: "POST"
        });

        if (!genRes.ok) {
          const genErr = await genRes.json();
          throw new Error(genErr.error || "Failed to generate milestones.");
        }

        // Navigate to project page
        window.location.href = `/project.html?id=${encodeURIComponent(project.id)}`;
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Create Project & Generate Milestones";
        showAlert("index-notification", err.message, "danger");
      }
    });
  }

  // Handle Load Demo Project Button
  if (loadDemoBtn) {
    loadDemoBtn.addEventListener("click", async () => {
      loadDemoBtn.disabled = true;
      loadDemoBtn.textContent = "Loading Demo...";

      try {
        const res = await fetch("/api/projects");
        const data = await res.json();
        const demo = (data.projects || []).find(
          (p) => p.id === "demo-bean-and-brew-project" || p.title.includes("Bean & Brew")
        );

        if (demo) {
          window.location.href = `/project.html?id=${encodeURIComponent(demo.id)}`;
          return;
        }

        // Create Bean & Brew demo if not already in DB
        const createRes = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Landing page copy for Bean & Brew (coffee roaster)",
            sow_text:
              "Write homepage copy for a small coffee roaster. Milestone 1: hero section and three benefit blocks. Milestone 2: FAQ section and a closing call-to-action. Tone: friendly, plain language, no jargon. Must mention free shipping.",
            budget_usd: 25.0,
            auto_release: true
          })
        });

        const newDemo = await createRes.json();
        await fetch(`/api/projects/${newDemo.id}/generate-milestones`, { method: "POST" });
        window.location.href = `/project.html?id=${encodeURIComponent(newDemo.id)}`;
      } catch (err) {
        loadDemoBtn.disabled = false;
        loadDemoBtn.textContent = "Load Demo Project ➔";
        showAlert("index-notification", `Error loading demo: ${err.message}`, "danger");
      }
    });
  }

  loadProjects();
}

/* ==========================================================================
   PAGE: PROJECT.HTML
   ========================================================================== */

function initProjectPage() {
  const urlParams = new URLSearchParams(window.location.search);
  const projectId = urlParams.get("id");

  if (!projectId) {
    window.location.href = "/";
    return;
  }

  let currentProject = null;
  let currentRole = sessionStorage.getItem("proofpay_role") || "client";
  let pollTimer = null;
  let pollCount = 0;
  const draftSubmissions = new Map();
  const pendingFundingKey = "proofpay_pending_paypal_funding";
  let fundingReturnNotice = null;

  // Handle return notifications
  if (urlParams.get("funded") === "1") {
    sessionStorage.removeItem(pendingFundingKey);
    showAlert("project-alert", "✓ Milestone successfully funded! Funds are now securely held by PayPal.", "success");
  } else if (urlParams.get("cancelled") === "1") {
    sessionStorage.removeItem(pendingFundingKey);
    fundingReturnNotice = {
      milestoneId: urlParams.get("milestone"),
      message: "PayPal checkout was cancelled. No funds were authorized. You can try funding this milestone again."
    };
    showAlert("project-alert", "PayPal checkout was cancelled. No funds were authorized; the milestone is still ready to fund.", "warning");
  }

  // Setup Role Switcher
  const btnClient = document.getElementById("role-btn-client");
  const btnFreelancer = document.getElementById("role-btn-freelancer");

  function setRole(role) {
    currentRole = role;
    sessionStorage.setItem("proofpay_role", role);
    if (role === "client") {
      btnClient.classList.add("active");
      btnFreelancer.classList.remove("active");
    } else {
      btnFreelancer.classList.add("active");
      btnClient.classList.remove("active");
    }
    if (currentProject) {
      renderMilestones(currentProject);
    }
  }

  if (btnClient && btnFreelancer) {
    btnClient.onclick = () => setRole("client");
    btnFreelancer.onclick = () => setRole("freelancer");
    setRole(currentRole);
  }

  // Fetch full project data
  async function loadProject() {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
      if (!res.ok) {
        if (res.status === 404) {
          showAlert("project-alert", "Project not found.", "danger");
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }

      currentProject = await res.json();
      renderProjectHeader(currentProject);
      renderMilestones(currentProject);
      renderLedger(currentProject.events || []);

      // Check if any milestone is in SUBMITTED state (needs polling)
      const hasPendingVerification = (currentProject.milestones || []).some(
        (m) => m.status === "SUBMITTED"
      );

      if (hasPendingVerification) {
        if (!pollTimer) {
          pollCount = 0;
          pollTimer = setInterval(async () => {
            pollCount++;
            if (pollCount > 15) {
              clearInterval(pollTimer);
              pollTimer = null;
            }
            await loadProject();
          }, 2000);
        }
      } else if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    } catch (err) {
      showAlert("project-alert", `Error loading project: ${err.message}`, "danger");
    }
  }

  // A client can leave PayPal with the browser's Back button instead of the
  // PayPal cancel URL. Browsers commonly restore this page from their back/
  // forward cache, including the old disabled "Connecting" button. Fetch the
  // current server state whenever the workspace returns to the foreground so
  // the UI is rebuilt with a usable action.
  let lastReturnRefreshAt = 0;
  function getIncompleteFundingNotice(now) {
    const rawPendingFunding = sessionStorage.getItem(pendingFundingKey);
    if (!rawPendingFunding) return null;

    try {
      const pendingFunding = JSON.parse(rawPendingFunding);
      const isCurrentProject = pendingFunding.projectId === projectId;
      const isRecent = now - pendingFunding.startedAt < 10 * 60 * 1000;
      if (isCurrentProject && isRecent) {
        sessionStorage.removeItem(pendingFundingKey);
        return {
          milestoneId: pendingFunding.milestoneId,
          message: "PayPal checkout was not completed. You may have returned before logging in. No funds were authorized, and you can try funding this milestone again."
        };
      }
      if (!isRecent) sessionStorage.removeItem(pendingFundingKey);
    } catch {
      sessionStorage.removeItem(pendingFundingKey);
    }
    return null;
  }

  function refreshAfterExternalReturn() {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - lastReturnRefreshAt < 500) return;
    lastReturnRefreshAt = now;
    const incompleteFundingNotice = getIncompleteFundingNotice(now);
    if (incompleteFundingNotice) fundingReturnNotice = incompleteFundingNotice;

    loadProject().then(() => {
      if (!incompleteFundingNotice) return;
      showAlert("project-alert", incompleteFundingNotice.message, "warning");
      const milestoneNotice = document.getElementById(`funding-return-notice-${incompleteFundingNotice.milestoneId}`);
      milestoneNotice?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  window.addEventListener("pageshow", refreshAfterExternalReturn);
  window.addEventListener("focus", refreshAfterExternalReturn);
  document.addEventListener("visibilitychange", refreshAfterExternalReturn);

  // Render Project Details in Header
  function renderProjectHeader(proj) {
    setText("proj-title", proj.title);
    setText("proj-budget", formatUsd(proj.budget_usd));
    setText("proj-created-at", `Created ${formatDate(proj.created_at)}`);
    setText("proj-sow", proj.sow_text);

    const autoBadge = document.getElementById("proj-auto-release-badge");
    if (autoBadge) {
      autoBadge.className = proj.auto_release ? "badge badge-funded" : "badge badge-draft";
      setText(autoBadge, proj.auto_release ? "Auto-Release ON" : "Manual Release");
    }

    // Draft Actions Bar
    const draftBar = document.getElementById("project-draft-actions");
    const milestones = proj.milestones || [];
    const allDraft = milestones.length > 0 && milestones.every((m) => m.status === "DRAFT");

    if (draftBar) {
      draftBar.style.display = allDraft && currentRole === "client" ? "flex" : "none";
    }

    setText("milestones-count-badge", `${milestones.length} Milestones`);
  }

  // Render Milestones
  function renderMilestones(proj) {
    const container = document.getElementById("milestones-container");
    const loading = document.getElementById("milestones-loading");
    if (loading) loading.style.display = "none";
    if (!container) return;

    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }

    const milestones = proj.milestones || [];

    milestones.forEach((m) => {
      const card = document.createElement("div");
      card.className = "milestone-card";
      if (m.status === "FUNDED" || m.status === "AWAITING_CLIENT" || m.status === "NEEDS_HUMAN_REVIEW") {
        card.classList.add("active-state");
      }

      // 1. Header Row
      const headerRow = document.createElement("div");
      headerRow.className = "milestone-header";

      const titleWrap = document.createElement("div");
      titleWrap.className = "milestone-title-area";

      const numBadge = document.createElement("span");
      numBadge.className = "milestone-num";
      numBadge.textContent = `M${m.idx}`;
      titleWrap.appendChild(numBadge);

      const titleEl = document.createElement("h3");
      titleEl.className = "milestone-title";
      setText(titleEl, m.title);
      titleWrap.appendChild(titleEl);

      headerRow.appendChild(titleWrap);

      const metaRight = document.createElement("div");
      metaRight.style.display = "flex";
      metaRight.style.alignItems = "center";
      metaRight.style.gap = "12px";

      const amountEl = document.createElement("span");
      amountEl.className = "milestone-amount";
      setText(amountEl, formatUsd(m.amount_usd));
      metaRight.appendChild(amountEl);

      const statusBadge = document.createElement("span");
      statusBadge.className = `badge badge-${m.status.toLowerCase()}`;
      setText(statusBadge, m.status.replace(/_/g, " "));
      metaRight.appendChild(statusBadge);

      headerRow.appendChild(metaRight);
      card.appendChild(headerRow);

      // Description
      if (m.description) {
        const descEl = document.createElement("p");
        descEl.className = "milestone-desc";
        setText(descEl, m.description);
        card.appendChild(descEl);
      }

      // 2. Acceptance Criteria Checklist
      const criteriaSection = document.createElement("div");
      criteriaSection.className = "criteria-section";

      const criteriaTitle = document.createElement("div");
      criteriaTitle.className = "criteria-title";
      criteriaTitle.textContent = "Acceptance Criteria (AI & Code Verified)";
      criteriaSection.appendChild(criteriaTitle);

      const criteriaList = document.createElement("ul");
      criteriaList.className = "criteria-list";

      const verdictMap = new Map();
      if (m.last_verdict && Array.isArray(m.last_verdict.criteria)) {
        m.last_verdict.criteria.forEach((c) => verdictMap.set(c.id, c));
      }

      (m.criteria || []).forEach((crit) => {
        const item = document.createElement("li");
        item.className = "criteria-item";

        const topRow = document.createElement("div");
        topRow.className = "criteria-header-row";

        const textWrap = document.createElement("div");
        textWrap.className = "criteria-text-wrap";

        const vInfo = verdictMap.get(crit.id);
        const iconSpan = document.createElement("span");

        if (vInfo) {
          if (vInfo.passed) {
            iconSpan.className = "status-icon passed";
            iconSpan.textContent = "✓";
          } else {
            iconSpan.className = "status-icon failed";
            iconSpan.textContent = "✗";
          }
        } else {
          iconSpan.className = "status-icon pending";
          iconSpan.textContent = "⚪";
        }
        textWrap.appendChild(iconSpan);

        const textSpan = document.createElement("span");
        setText(textSpan, crit.text);
        textWrap.appendChild(textSpan);

        topRow.appendChild(textWrap);

        const typeBadge = document.createElement("span");
        typeBadge.className = "criteria-type-badge";
        setText(typeBadge, crit.type.replace(/_/g, " "));
        topRow.appendChild(typeBadge);

        item.appendChild(topRow);

        // Render verbatim evidence quote if present
        if (vInfo) {
          if (vInfo.evidence) {
            const evBox = document.createElement("div");
            evBox.className = "evidence-box";

            const evLabel = document.createElement("div");
            evLabel.className = "evidence-label";
            evLabel.textContent = "Quoted Verbatim Evidence:";
            evBox.appendChild(evLabel);

            const evQuote = document.createElement("div");
            evQuote.className = "evidence-quote";
            setText(evQuote, `“${vInfo.evidence}”`);
            evBox.appendChild(evQuote);

            if (vInfo.reason) {
              const evReason = document.createElement("div");
              evReason.className = "evidence-reason";
              setText(evReason, vInfo.reason);
              evBox.appendChild(evReason);
            }

            item.appendChild(evBox);
          } else if (vInfo.reason) {
            const evReason = document.createElement("div");
            evReason.className = "evidence-reason";
            evReason.style.color = vInfo.passed ? "var(--text-secondary)" : "#f87171";
            setText(evReason, vInfo.reason);
            item.appendChild(evReason);
          }
        }

        criteriaList.appendChild(item);
      });

      criteriaSection.appendChild(criteriaList);
      card.appendChild(criteriaSection);

      // 3. Verdict & Feedback Summary Box (if present)
      if (m.last_verdict) {
        const vBox = document.createElement("div");
        vBox.className = `verdict-box ${m.last_verdict.overallPassed ? "passed" : "failed"}`;

        const vTitle = document.createElement("div");
        vTitle.className = "verdict-title";
        vTitle.textContent = m.last_verdict.overallPassed
          ? "✓ All Criteria Passed Verification"
          : "✗ Verification Criteria Incomplete";
        vBox.appendChild(vTitle);

        if (m.last_verdict.feedback) {
          const vFeedback = document.createElement("div");
          vFeedback.className = "verdict-feedback";
          setText(vFeedback, m.last_verdict.feedback);
          vBox.appendChild(vFeedback);
        }

        card.appendChild(vBox);
      }

      // 4. PayPal IDs Panel (Real API data)
      if (m.paypal_order_id || m.paypal_authorization_id || m.paypal_capture_id) {
        const ppBox = document.createElement("div");
        ppBox.className = "paypal-ids-panel";

        if (m.paypal_order_id) {
          const row = document.createElement("div");
          row.className = "paypal-id-row";
          const lbl = document.createElement("span");
          lbl.className = "paypal-label";
          lbl.textContent = "PayPal Order ID:";
          const val = document.createElement("span");
          val.className = "paypal-val";
          setText(val, m.paypal_order_id);
          row.appendChild(lbl);
          row.appendChild(val);
          ppBox.appendChild(row);
        }

        if (m.paypal_authorization_id) {
          const row = document.createElement("div");
          row.className = "paypal-id-row";
          const lbl = document.createElement("span");
          lbl.className = "paypal-label";
          lbl.textContent = "PayPal Authorization ID (Funds Held):";
          const val = document.createElement("span");
          val.className = "paypal-val";
          setText(val, m.paypal_authorization_id);
          row.appendChild(lbl);
          row.appendChild(val);
          ppBox.appendChild(row);
        }

        if (m.paypal_capture_id) {
          const row = document.createElement("div");
          row.className = "paypal-id-row";
          const lbl = document.createElement("span");
          lbl.className = "paypal-label";
          lbl.textContent = "PayPal Capture ID (Funds Released):";
          const val = document.createElement("span");
          val.className = "paypal-val";
          val.style.color = "#34d399";
          setText(val, m.paypal_capture_id);
          row.appendChild(lbl);
          row.appendChild(val);
          ppBox.appendChild(row);
        }

        card.appendChild(ppBox);
      }

      // 5. Contextual Action Area
      const actionsArea = document.createElement("div");
      actionsArea.className = "milestone-actions";

      if (fundingReturnNotice?.milestoneId === m.id) {
        const returnNotice = document.createElement("div");
        returnNotice.id = `funding-return-notice-${m.id}`;
        returnNotice.className = "alert alert-warning funding-return-notice";
        returnNotice.setAttribute("role", "status");
        setText(returnNotice, fundingReturnNotice.message);
        actionsArea.appendChild(returnNotice);
      }

      // CLIENT ROLE ACTIONS
      if (currentRole === "client") {
        if (m.status === "AWAITING_FUNDING") {
          const fundBtn = document.createElement("button");
          fundBtn.className = "btn btn-primary";
          fundBtn.textContent = `Fund Milestone via PayPal (${formatUsd(m.amount_usd)})`;
          fundBtn.onclick = () => fundMilestone(m.id, fundBtn);
          actionsArea.appendChild(fundBtn);

          const fundNote = document.createElement("span");
          fundNote.className = "help-text";
          fundNote.textContent = "Funds are authorized on PayPal and held securely, not paid out yet.";
          actionsArea.appendChild(fundNote);
        } else if (m.status === "FUNDED") {
          const voidBtn = document.createElement("button");
          voidBtn.className = "btn btn-outline btn-sm";
          voidBtn.textContent = "Cancel & Void Authorization";
          voidBtn.onclick = () => voidMilestone(m.id, voidBtn);
          actionsArea.appendChild(voidBtn);

          const reauthBtn = document.createElement("button");
          reauthBtn.className = "btn btn-outline btn-sm";
          reauthBtn.textContent = "Refresh Authorization";
          reauthBtn.title = "Available after the PayPal authorization's three-day honor period.";
          reauthBtn.onclick = () => reauthorizeMilestone(m.id, reauthBtn);
          actionsArea.appendChild(reauthBtn);

          const statusNotice = document.createElement("span");
          statusNotice.className = "help-text";
          statusNotice.textContent = "Milestone is funded. Waiting for freelancer to submit deliverable.";
          actionsArea.appendChild(statusNotice);
        } else if (m.status === "AWAITING_CLIENT" || m.status === "NEEDS_HUMAN_REVIEW") {
          const approveBtn = document.createElement("button");
          approveBtn.className = "btn btn-success";
          approveBtn.textContent = "Approve & Capture Payment ➔";
          approveBtn.onclick = () => releaseMilestone(m.id, approveBtn);
          actionsArea.appendChild(approveBtn);

          const rejectBtn = document.createElement("button");
          rejectBtn.className = "btn btn-danger";
          rejectBtn.textContent = "Reject & Void Authorization";
          rejectBtn.onclick = () => voidMilestone(m.id, rejectBtn);
          actionsArea.appendChild(rejectBtn);
        } else if (m.status === "RELEASED") {
          const doneMsg = document.createElement("span");
          doneMsg.style.color = "var(--success)";
          doneMsg.style.fontWeight = "600";
          doneMsg.textContent = "✓ Milestone Completed & Payment Captured.";
          actionsArea.appendChild(doneMsg);
        } else if (m.status === "VOIDED") {
          const voidMsg = document.createElement("span");
          voidMsg.style.color = "var(--text-muted)";
          voidMsg.textContent = "Milestone authorization was voided.";
          actionsArea.appendChild(voidMsg);
        } else if (m.status === "DRAFT") {
          const draftMsg = document.createElement("span");
          draftMsg.className = "help-text";
          draftMsg.textContent = "Milestone is in Draft. Confirm the project above to lock criteria and enable funding.";
          actionsArea.appendChild(draftMsg);
        }
      }

      // FREELANCER ROLE ACTIONS
      if (currentRole === "freelancer") {
        if (m.status === "FUNDED" || m.status === "REVISION_REQUESTED") {
          const submitWrap = document.createElement("div");
          submitWrap.style.width = "100%";

          const submitLabel = document.createElement("label");
          submitLabel.textContent = `Submit Deliverable (Attempt ${m.attempts + 1} of 2)`;
          submitLabel.style.fontWeight = "700";
          submitLabel.style.marginBottom = "6px";
          submitWrap.appendChild(submitLabel);

          // Sample Fill Helpers (for easy testing)
          const sampleRow = document.createElement("div");
          sampleRow.style.display = "flex";
          sampleRow.style.gap = "8px";
          sampleRow.style.marginBottom = "8px";
          sampleRow.style.flexWrap = "wrap";

          const weakSampleBtn = document.createElement("button");
          weakSampleBtn.type = "button";
          weakSampleBtn.className = "btn btn-outline btn-sm";
          weakSampleBtn.textContent = "📝 Paste Weak Sample (Fails AI Check)";
          weakSampleBtn.onclick = () => {
            submissionTextarea.value =
              "Welcome to Bean & Brew coffee. We roast coffee every day.\nBenefit 1: Fresh taste.\nBenefit 2: Fast delivery.\nVisit us again.";
            draftSubmissions.set(m.id, submissionTextarea.value);
          };
          sampleRow.appendChild(weakSampleBtn);

          const goodSampleBtn = document.createElement("button");
          goodSampleBtn.type = "button";
          goodSampleBtn.className = "btn btn-outline btn-sm";
          goodSampleBtn.textContent = "✨ Paste Good Sample (Passes AI Check)";
          goodSampleBtn.onclick = () => {
            submissionTextarea.value =
              "# Fresh Artisan Coffee Roasted Daily for Your Soul\n\n" +
              "Wake up to perfection. At Bean & Brew, we source organic single-origin beans with free shipping on every single bag! " +
              "Our master roasters craft each roast in small batches to preserve vibrant aroma, bold chocolate notes, and clean acidity.\n\n" +
              "Benefit 1: Small-Batch Freshness\n" +
              "Every bag is hand-roasted in small batches to ensure that you receive peak aroma and crema. You will never receive stale warehouse beans.\n\n" +
              "Benefit 2: Ethical Direct-Trade Sourcing\n" +
              "We partner directly with sustainable coffee farms and cooperatives around the world, guaranteeing higher wages and ecological biodiversity.\n\n" +
              "Benefit 3: Fast Free Shipping Right to Your Doorstep\n" +
              "Enjoy convenient recurring deliveries with free shipping on all coffee subscription plans. Cancel or adjust your schedule anytime without penalty.";
            draftSubmissions.set(m.id, submissionTextarea.value);
          };
          sampleRow.appendChild(goodSampleBtn);

          // File upload button
          const fileInput = document.createElement("input");
          fileInput.type = "file";
          fileInput.accept = ".txt,.md,.html";
          fileInput.style.display = "none";
          fileInput.onchange = (e) => {
            const file = e.target.files?.[0];
            if (file) {
              const reader = new FileReader();
              reader.onload = (event) => {
                submissionTextarea.value = event.target?.result || "";
                draftSubmissions.set(m.id, submissionTextarea.value);
              };
              reader.readAsText(file);
            }
          };

          const uploadBtn = document.createElement("button");
          uploadBtn.type = "button";
          uploadBtn.className = "btn btn-outline btn-sm";
          uploadBtn.textContent = "📁 Upload File (.txt, .md, .html)";
          uploadBtn.onclick = () => fileInput.click();
          sampleRow.appendChild(uploadBtn);
          sampleRow.appendChild(fileInput);

          submitWrap.appendChild(sampleRow);

          const submissionTextarea = document.createElement("textarea");
          submissionTextarea.placeholder = "Paste your completed deliverable or drag-and-drop a text file here...";
          submissionTextarea.style.minHeight = "140px";
          if (draftSubmissions.has(m.id)) {
            submissionTextarea.value = draftSubmissions.get(m.id);
          }
          submissionTextarea.addEventListener("input", (e) => {
            draftSubmissions.set(m.id, e.target.value);
          });
          submitWrap.appendChild(submissionTextarea);

          const submitBtnRow = document.createElement("div");
          submitBtnRow.style.marginTop = "10px";
          submitBtnRow.style.display = "flex";
          submitBtnRow.style.alignItems = "center";
          submitBtnRow.style.gap = "12px";

          const submitActionBtn = document.createElement("button");
          submitActionBtn.className = "btn btn-primary";
          submitActionBtn.textContent = "Submit Work for AI Verification";
          submitActionBtn.onclick = () => submitDeliverable(m.id, submissionTextarea.value, submitActionBtn);
          submitBtnRow.appendChild(submitActionBtn);

          submitWrap.appendChild(submitBtnRow);
          actionsArea.appendChild(submitWrap);
        } else if (m.status === "AWAITING_FUNDING") {
          const waitMsg = document.createElement("span");
          waitMsg.className = "help-text";
          waitMsg.textContent = "Waiting for client to authorize milestone funds on PayPal before work begins.";
          actionsArea.appendChild(waitMsg);
        } else if (m.status === "SUBMITTED") {
          const verifyingMsg = document.createElement("span");
          verifyingMsg.style.color = "var(--purple)";
          verifyingMsg.style.display = "flex";
          verifyingMsg.style.alignItems = "center";
          verifyingMsg.style.gap = "8px";
          verifyingMsg.innerHTML = '<span class="spinner"></span> AI is verifying submission against criteria...';
          actionsArea.appendChild(verifyingMsg);
        } else if (m.status === "RELEASED") {
          const passMsg = document.createElement("span");
          passMsg.style.color = "var(--success)";
          passMsg.style.fontWeight = "600";
          passMsg.textContent = "🎉 Milestone verified & funds captured to your PayPal balance!";
          actionsArea.appendChild(passMsg);
        } else if (m.status === "AWAITING_CLIENT") {
          const clientRevMsg = document.createElement("span");
          clientRevMsg.style.color = "var(--warning)";
          clientRevMsg.textContent = "Work verified. Awaiting manual client payment approval.";
          actionsArea.appendChild(clientRevMsg);
        } else if (m.status === "NEEDS_HUMAN_REVIEW") {
          const humanMsg = document.createElement("span");
          humanMsg.style.color = "var(--danger)";
          humanMsg.textContent = "Multiple revision attempts exhausted. Routed to human client review.";
          actionsArea.appendChild(humanMsg);
        }
      }

      card.appendChild(actionsArea);
      container.appendChild(card);
    });
  }

  // Render Ledger Events
  function renderLedger(events) {
    const list = document.getElementById("ledger-list");
    const loading = document.getElementById("ledger-loading");
    if (loading) loading.style.display = "none";
    if (!list) return;

    while (list.firstChild) {
      list.removeChild(list.firstChild);
    }

    if (events.length === 0) {
      const empty = document.createElement("li");
      empty.style.color = "var(--text-muted)";
      empty.style.fontSize = "0.8rem";
      empty.textContent = "No events logged yet.";
      list.appendChild(empty);
      return;
    }

    // Newest first
    const reversed = [...events].reverse();

    reversed.forEach((ev) => {
      const item = document.createElement("li");
      item.className = "ledger-item";

      const topRow = document.createElement("div");
      topRow.className = "ledger-item-top";

      const typeSpan = document.createElement("span");
      typeSpan.className = "ledger-type";
      setText(typeSpan, ev.type);
      topRow.appendChild(typeSpan);

      const timeSpan = document.createElement("span");
      timeSpan.className = "ledger-time";
      setText(timeSpan, formatDate(ev.created_at));
      topRow.appendChild(timeSpan);

      item.appendChild(topRow);

      if (ev.payload) {
        const payloadDiv = document.createElement("div");
        payloadDiv.className = "ledger-payload";

        const p = ev.payload;
        const details = [];
        if (p.orderId) details.push(`Order: ${p.orderId}`);
        if (p.authorizationId) details.push(`Auth: ${p.authorizationId}`);
        if (p.captureId) details.push(`Capture: ${p.captureId}`);
        if (p.amount) details.push(`Amount: ${formatUsd(p.amount.value || p.amount)}`);
        if (p.overallPassed !== undefined) details.push(`Result: ${p.overallPassed ? "PASS" : "FAIL"}`);

        setText(payloadDiv, details.length > 0 ? details.join(" • ") : JSON.stringify(p));
        item.appendChild(payloadDiv);
      }

      list.appendChild(item);
    });
  }

  // ACTION: Fund Milestone (Redirect to PayPal)
  async function fundMilestone(milestoneId, button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> Connecting to PayPal...';

    try {
      const res = await fetch(`/api/milestones/${encodeURIComponent(milestoneId)}/fund`, {
        method: "POST"
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `HTTP ${res.status}`);
      }

      const data = await res.json();
      if (data.approvalUrl) {
        sessionStorage.setItem(pendingFundingKey, JSON.stringify({
          projectId,
          milestoneId,
          startedAt: Date.now()
        }));
        window.location.href = data.approvalUrl;
      } else {
        throw new Error("No approval URL returned from PayPal.");
      }
    } catch (err) {
      button.disabled = false;
      button.textContent = "Fund Milestone via PayPal";
      showAlert("project-alert", `Funding failed: ${err.message}`, "danger");
    }
  }

  // ACTION: Submit Deliverable for AI Verification
  async function submitDeliverable(milestoneId, content, button) {
    if (!content.trim()) {
      alert("Please enter or paste your deliverable text first.");
      return;
    }

    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> AI Verifying Deliverable... (0s)';

    // Live elapsed counter — reassures the user the request is in-flight (AI can take 20–45 s)
    const verifyStart = Date.now();
    const elapsedTimer = setInterval(() => {
      const secs = Math.round((Date.now() - verifyStart) / 1000);
      button.innerHTML = `<span class="spinner"></span> AI Verifying Deliverable... (${secs}s)`;
    }, 1000);

    try {
      const res = await fetch(`/api/milestones/${encodeURIComponent(milestoneId)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content })
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `HTTP ${res.status}`);
      }

      draftSubmissions.delete(milestoneId);
      clearInterval(elapsedTimer);
      await loadProject();
    } catch (err) {
      clearInterval(elapsedTimer);
      button.disabled = false;
      button.textContent = "Submit Work for AI Verification";
      showAlert("project-alert", `Submission error: ${err.message}`, "danger");
      await loadProject();
    }
  }

  // ACTION: Approve Release (Client)
  async function releaseMilestone(milestoneId, button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> Capturing via PayPal...';

    try {
      const res = await fetch(`/api/milestones/${encodeURIComponent(milestoneId)}/release`, {
        method: "POST"
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `HTTP ${res.status}`);
      }

      await loadProject();
      showAlert("project-alert", "✓ Payment captured and released successfully!", "success");
    } catch (err) {
      button.disabled = false;
      button.textContent = "Approve & Capture Payment ➔";
      showAlert("project-alert", `Capture failed: ${err.message}`, "danger");
    }
  }

  // ACTION: Void Authorization (Client)
  async function voidMilestone(milestoneId, button) {
    if (!confirm("Are you sure you want to void this milestone authorization? The funds hold on PayPal will be canceled.")) {
      return;
    }

    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> Voiding...';

    try {
      const res = await fetch(`/api/milestones/${encodeURIComponent(milestoneId)}/void`, {
        method: "POST"
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `HTTP ${res.status}`);
      }

      await loadProject();
      showAlert("project-alert", "Authorization voided on PayPal.", "info");
    } catch (err) {
      button.disabled = false;
      button.textContent = "Cancel & Void Authorization";
      showAlert("project-alert", `Void failed: ${err.message}`, "danger");
    }
  }

  async function reauthorizeMilestone(milestoneId, button) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> Refreshing authorization...';
    try {
      const res = await fetch(`/api/milestones/${encodeURIComponent(milestoneId)}/reauthorize`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      await loadProject();
      showAlert("project-alert", "Authorization refreshed on PayPal.", "success");
    } catch (err) {
      button.disabled = false;
      button.textContent = "Refresh Authorization";
      showAlert("project-alert", `Could not refresh authorization: ${err.message}`, "danger");
    }
  }

  // ACTION: Confirm Project & Lock SOW
  const confirmBtn = document.getElementById("btn-confirm-project");
  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      confirmBtn.disabled = true;
      confirmBtn.innerHTML = '<span class="spinner"></span> Confirming...';

      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/confirm`, {
          method: "POST"
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || `HTTP ${res.status}`);
        }

        await loadProject();
        showAlert("project-alert", "✓ Project confirmed! Milestones are ready to be funded.", "success");
      } catch (err) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "✓ Confirm Project & Lock SOW";
        showAlert("project-alert", `Confirmation error: ${err.message}`, "danger");
      }
    };
  }

  // ACTION: Regenerate Milestones
  const regenBtn = document.getElementById("btn-regenerate-milestones");
  if (regenBtn) {
    regenBtn.onclick = async () => {
      if (!confirm("Regenerate milestones with AI? This will replace the current draft milestones.")) {
        return;
      }

      regenBtn.disabled = true;
      regenBtn.innerHTML = '<span class="spinner"></span> Generating...';

      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/generate-milestones`, {
          method: "POST"
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || `HTTP ${res.status}`);
        }

        await loadProject();
        showAlert("project-alert", "✓ New milestones generated by AI.", "success");
      } catch (err) {
        regenBtn.disabled = false;
        regenBtn.textContent = "🤖 Regenerate Milestones with AI";
        showAlert("project-alert", `Generation error: ${err.message}`, "danger");
      }
    };
  }

  loadProject().then(() => {
    if (!fundingReturnNotice?.milestoneId) return;
    const milestoneNotice = document.getElementById(`funding-return-notice-${fundingReturnNotice.milestoneId}`);
    milestoneNotice?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
}

// Router bootstrap on DOMContentLoaded
document.addEventListener("DOMContentLoaded", () => {
  if (window.location.pathname.endsWith("project.html")) {
    initProjectPage();
  } else {
    initIndexPage();
  }
});

