const form = document.getElementById("need-form");
const needInput = document.getElementById("need-input");
const formMessage = document.getElementById("form-message");
const resultPanel = document.getElementById("result-panel");
const resultTitle = document.getElementById("result-title");
const resultReason = document.getElementById("result-reason");

const saveButton = document.getElementById("save-plan");
const savedList = document.getElementById("saved-plans");
const savedMessage = document.getElementById("saved-message");
const submitButton = form.querySelector("button[type=submit]");
let currentNeed = null;
let requestVersion = 0;
let displayedPlanId = null;
let listVersion = 0;
let changingPlan = false;
const refreshButton = document.getElementById("refresh-plans");
const accountForm = document.getElementById("account-form");
const accountMessage = document.getElementById("account-message");
const signOut = document.getElementById("sign-out");
let currentUser = null;
let accountVersion = 0;
let accountBusy = false;
let publicMode = false;
let accountModeReady = false;
const publicAccount = document.getElementById("public-account");

function setUser(user) {
  currentUser = user;
  ++accountVersion;
  ++requestVersion;
  ++listVersion;
  currentNeed = null;
  displayedPlanId = null;
  needInput.value = "";
  needInput.removeAttribute("aria-invalid");
  needInput.setAttribute("aria-describedby", "need-help");
  resultPanel.hidden = true;
  savedList.replaceChildren();
  formMessage.textContent = "";
  saveButton.disabled = true;
  refreshButton.disabled = !user;
  accountForm.hidden = !accountModeReady || publicMode || Boolean(user);
  publicAccount.hidden = !accountModeReady || !publicMode || Boolean(user);
  signOut.hidden = !user;
  accountMessage.textContent = user ? `Signed in as ${user.username}.` : "Sign in to use saved plans.";
  savedMessage.textContent = user ? "Loading your plans…" : "Sign in to see your saved plans.";
}

async function api(url, options = {}) {
  const version = accountVersion;
  const response = await fetch(url, { ...options, credentials: "same-origin" });
  const body = await response.json();
  if (version !== accountVersion) throw new Error("Account changed. Please try again.");
  if (response.status === 401 && url.startsWith("/api/assessments")) setUser(null);
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}
// Check credentials -> start a session -> clear the old view -> load only this user's plans.
accountForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (accountBusy || changingPlan) return;
  const focusedAccountControl = accountForm.contains(document.activeElement);
  accountBusy = true;
  const credentials = { username: document.getElementById("username").value, password: document.getElementById("password").value };
  const route = event.submitter?.id === "create-account" ? "/api/register" : "/api/login";
  setUser(null);
  accountForm.querySelectorAll("button").forEach(button => { button.disabled = true; });
  accountMessage.textContent = "Checking your account…";
  try {
    const session = await api(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials) });
    setUser(session.user);
    if (focusedAccountControl && (accountForm.contains(document.activeElement) || document.activeElement === document.body)) needInput.focus();
    await loadPlans();
  } catch (error) { accountMessage.textContent = error.message; }
  finally {
    document.getElementById("password").value = "";
    accountBusy = false;
    accountForm.querySelectorAll("button").forEach(button => { button.disabled = false; });
  }
});
signOut.addEventListener("click", async () => {
  if (accountBusy || changingPlan) return;
  if (publicMode) { window.location.assign("/auth/logout"); return; }
  accountBusy = true;
  setUser(null);
  // Show sign-in -> focus Username now -> do not move focus when the reply arrives.
  document.getElementById("username").focus();
  accountForm.querySelectorAll("button").forEach(button => { button.disabled = true; });
  try { await api("/api/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); }
  catch { accountMessage.textContent = "Sign-out could not be confirmed. Reload and try again."; }
  finally {
    accountBusy = false;
    accountForm.querySelectorAll("button").forEach(button => { button.disabled = false; });
  }
});
async function checkSession() {
  if (!accountModeReady || accountBusy || changingPlan) return;
  const version = accountVersion;
  try {
    const session = await api("/api/session");
    // Check who is signed in on return. Keep a draft or an open editor
    // when it is still the same person. Refresh plans stays available.
    if (session.user?.id === currentUser?.id) {
      if (!currentUser) accountMessage.textContent = "Sign in to use saved plans.";
      return;
    }
    setUser(session.user);
    if (currentUser) await loadPlans();
  } catch {
    // An old session check must not clear a newer sign-in or sign-out.
    if (version !== accountVersion) return;
    setUser(null);
    accountMessage.textContent = "Could not check sign-in. Reload to try again.";
  }
}
function showPlan(plan, saved = false) {
  currentNeed = plan.need;
  displayedPlanId = saved ? plan.id : null;
  resultTitle.textContent = plan.recommendation.title;
  resultReason.textContent = plan.recommendation.reason;
  // Older saved plans have no tradeoff field. Do not invent a past result.
  const tradeoff = plan.recommendation.tradeoff || "";
  document.getElementById("result-tradeoff").textContent = tradeoff;
  document.getElementById("tradeoff-row").hidden = !tradeoff;
  resultPanel.hidden = false;
  saveButton.disabled = saved || !currentUser;
  saveButton.textContent = saved ? "Saved" : currentUser ? "Save plan" : "Sign in to save";
}
needInput.addEventListener("input", () => {
  if (needInput.hasAttribute("aria-invalid")) {
    needInput.removeAttribute("aria-invalid");
    needInput.setAttribute("aria-describedby", "need-help");
    formMessage.textContent = "";
  }
  requestVersion += 1;
  currentNeed = null;
  displayedPlanId = null;
  resultPanel.hidden = true;
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  const need = needInput.value.trim();

  const version = ++requestVersion;
  currentNeed = null;
  displayedPlanId = null;
  resultPanel.hidden = true;
  if (!need || need.length > 400) {
    formMessage.textContent = "Please describe your need using 1–400 characters.";
    needInput.setAttribute("aria-invalid", "true");
    needInput.setAttribute("aria-describedby", "need-help form-message");
    needInput.focus();
    return;
  }

  needInput.removeAttribute("aria-invalid");
  needInput.setAttribute("aria-describedby", "need-help");
  submitButton.disabled = true;
  formMessage.textContent = "Generating a recommendation…";
  try {
    const plan = await api("/api/recommendations", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ need })
    });
    if (version !== requestVersion) return;
    showPlan(plan);
    formMessage.textContent = "Recommendation ready. It is not saved yet.";
  } catch {
    if (version === requestVersion) formMessage.textContent = "We could not load a suggestion. Your text is still here. Choose Review options to try again.";
  } finally { submitButton.disabled = false; }
});

function setListBusy(busy) {
  changingPlan = busy;
  refreshButton.disabled = busy || !currentUser;
  signOut.disabled = busy;
  savedList.querySelectorAll("button, textarea").forEach(control => { control.disabled = busy; });
}

// Change a local plan -> wait for the server -> clear stale results -> refresh the list.
async function changePlan(plan, method, body, message) {
  if (changingPlan || !currentUser || accountBusy) return;
  ++requestVersion;
  ++listVersion;
  setListBusy(true);
  message.textContent = method === "PUT" ? "Saving changes…" : "Deleting…";
  try {
    await api(`/api/assessments/${plan.id}`, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    if (displayedPlanId === plan.id) {
      ++requestVersion;
      displayedPlanId = null;
      currentNeed = null;
      resultPanel.hidden = true;
      formMessage.textContent = "This saved plan changed. Open it again or review a new need.";
    }
    const note = method === "PUT" ? "Plan updated." : "Plan deleted.";
    setListBusy(false);
    await loadPlans(note);
    refreshButton.focus();
  } catch {
    message.textContent = "Could not confirm the change. Refresh the saved plans before trying again.";
  } finally { setListBusy(false); }
}

function addPlanControls(item, plan, needLabelId) {
  const button = text => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "btn btn-outline-primary me-2 mt-2";
    control.textContent = text;
    return control;
  };
  const edit = button("Edit plan");
  const remove = button("Delete plan");
  for (const control of [edit, remove]) control.setAttribute("aria-describedby", needLabelId);
  const editor = document.createElement("form");
  editor.hidden = true;
  editor.noValidate = true;
  const label = document.createElement("label");
  label.htmlFor = `edit-${plan.id}`;
  label.className = "form-label mt-3";
  label.textContent = "Edit this plan's need";
  const input = document.createElement("textarea");
  input.id = label.htmlFor;
  input.className = "form-control";
  input.rows = 3;
  input.maxLength = 400;
  const update = button("Save changes");
  update.type = "submit";
  const cancelEdit = button("Cancel edit");
  const editMessage = document.createElement("p");
  editMessage.setAttribute("role", "status");
  editMessage.id = `edit-note-${plan.id}`;
  input.setAttribute("aria-describedby", editMessage.id);
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    editMessage.textContent = "";
  });
  editor.append(label, input, update, cancelEdit, editMessage);
  const confirmation = document.createElement("div");
  confirmation.hidden = true;
  const question = document.createElement("p");
  question.textContent = `Delete this plan: “${plan.need}”? This cannot be undone.`;
  question.id = `delete-note-${plan.id}`;
  const confirm = button("Yes, delete plan");
  const cancelDelete = button("Keep plan");
  for (const control of [confirm, cancelDelete]) control.setAttribute("aria-describedby", question.id);
  const deleteMessage = document.createElement("p");
  deleteMessage.setAttribute("role", "status");
  confirmation.append(question, confirm, cancelDelete, deleteMessage);
  // Edit -> show current text -> validate -> save. Cancel never sends a request.
  edit.addEventListener("click", () => {
    confirmation.hidden = true;
    editor.hidden = false;
    input.value = plan.need;
    input.removeAttribute("aria-invalid");
    editMessage.textContent = "";
    input.focus();
  });
  cancelEdit.addEventListener("click", () => { editor.hidden = true; edit.focus(); });
  editor.addEventListener("submit", event => {
    event.preventDefault();
    const need = input.value.trim();
    if (!need || need.length > 400) {
      editMessage.textContent = "Please describe your need using 1–400 characters.";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    input.removeAttribute("aria-invalid");
    changePlan(plan, "PUT", { need }, editMessage);
  });
  // Delete -> show an on-page question -> send only after Yes. Keep plan cancels.
  remove.addEventListener("click", () => {
    editor.hidden = true;
    confirmation.hidden = false;
    deleteMessage.textContent = "";
    cancelDelete.focus();
  });
  cancelDelete.addEventListener("click", () => { confirmation.hidden = true; remove.focus(); });
  confirm.addEventListener("click", () => changePlan(plan, "DELETE", { confirm: true }, deleteMessage));
  item.append(edit, remove, editor, confirmation);
}

async function loadPlans(note = "") {
  if (changingPlan || !currentUser) return;
  const version = ++listVersion;
  savedMessage.textContent = "Loading saved plans…";
  try {
    const plans = await api("/api/assessments");
    if (version !== listVersion) return;
    savedList.replaceChildren();
    for (const plan of plans) {
      const item = document.createElement("li");
      const text = document.createElement("p");
      text.id = `saved-need-${plan.id}`;
      text.textContent = plan.need;
      const open = document.createElement("button");
      open.type = "button";
      open.className = "btn btn-outline-primary";
      open.textContent = "Open plan";
      open.setAttribute("aria-describedby", text.id);
      open.addEventListener("click", async () => {
        const version = ++requestVersion;
        try {
          const fullPlan = await api(`/api/assessments/${plan.id}`);
          if (version !== requestVersion) return;
          needInput.value = fullPlan.need;
          showPlan(fullPlan, true);
          formMessage.textContent = "Saved plan reopened.";
          needInput.focus();
        } catch { savedMessage.textContent = "Could not reopen this plan. Please try again."; }
      });
      item.append(text, open);
      addPlanControls(item, plan, text.id);
      savedList.append(item);
    }
    savedMessage.textContent = `${note} ${plans.length ? `Showing ${plans.length} saved plans (up to the latest 100).` : "No saved plans yet."}`.trim();
  } catch {
    if (version === listVersion) savedMessage.textContent = `${note} Saved plans are unavailable. Select Refresh plans to try again.`.trim();
  }
}
saveButton.addEventListener("click", async () => {
  if (!currentNeed || saveButton.disabled || !currentUser || accountBusy) return;
  const need = currentNeed;
  const version = requestVersion;
  saveButton.disabled = true;
  formMessage.textContent = "Saving…";
  try {
    const plan = await api("/api/assessments", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ need })
    });
    if (version === requestVersion) {
      showPlan(plan, true);
      formMessage.textContent = "Plan saved.";
    }
    await loadPlans();
  } catch {
    if (version === requestVersion) {
      formMessage.textContent = "Save could not be confirmed. Refresh the saved plans before retrying.";
      saveButton.disabled = false;
    }
  }
});
refreshButton.addEventListener("click", () => loadPlans());
async function initializeAccount() {
  try {
    const response = await fetch("/api/auth-mode", { credentials: "same-origin" });
    if (!response.ok) throw new Error("mode unavailable");
    const mode = (await response.json()).mode;
    if (!["local", "cognito"].includes(mode)) throw new Error("unknown mode");
    publicMode = mode === "cognito";
    accountModeReady = true;
  } catch {
    setUser(null);
    accountMessage.textContent = "Sign-in is unavailable. Reload to try again.";
    return;
  }
  if (publicMode) {
    document.getElementById("account-heading").textContent = "Your account";
    document.getElementById("account-intro").textContent = "Sign in to save plans. Each account can only open, edit, or delete its own plans.";
    document.getElementById("saved-heading").textContent = "My saved plans";
    document.getElementById("saved-intro").textContent = "Only fictional examples. Your saved plans belong to your account.";
    document.getElementById("demo-intro").textContent = "This demo uses server-side rules to suggest a starting point. Select Save plan to keep a fictional example.";
  }
  setUser(null);
  await checkSession();
}
initializeAccount();
window.addEventListener("focus", checkSession);
