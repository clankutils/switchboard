export function renderUi(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Switchboard</title>
  <style>
    :root {
      --bg: #f6f5f2;
      --panel: #ffffff;
      --ink: #161616;
      --muted: #5f5c57;
      --line: #e4e1db;
      --line-strong: #cfcbc3;
      --accent: #1c4d45;
      --accent-ink: #ffffff;
      --danger: #8f2d2d;
      --warn: #8a5a12;
      --ok: #1f6b45;
      --chip: #f0eee9;
      --shadow: 0 1px 0 rgba(22, 22, 22, 0.04);
      --mono: "IBM Plex Mono", "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace;
      --sans: "IBM Plex Sans", "Segoe UI", Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: var(--sans); }
    body { min-height: 100vh; }
    button, input, select, textarea { font: inherit; }
    button { cursor: pointer; }
    .hidden { display: none !important; }
    .shell { max-width: 1180px; margin: 0 auto; padding: 28px 20px 48px; }
    .topbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; margin-bottom: 24px; }
    .brand { display: flex; flex-direction: column; gap: 4px; }
    .brand h1 { margin: 0; font-size: 28px; letter-spacing: -0.03em; font-weight: 600; }
    .brand p { margin: 0; color: var(--muted); font-size: 14px; }
    .top-actions { display: flex; gap: 8px; align-items: center; }
    .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin-bottom: 20px; }
    .tab { background: none; border: 0; border-bottom: 2px solid transparent; padding: 10px 12px; color: var(--muted); }
    .tab.active { color: var(--ink); border-bottom-color: var(--ink); }
    .panel { background: var(--panel); border: 1px solid var(--line); box-shadow: var(--shadow); }
    .signin { max-width: 420px; margin: 12vh auto 0; padding: 28px; }
    .signin h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: -0.03em; }
    .signin p { margin: 0 0 20px; color: var(--muted); }
    label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 6px; }
    input, select, textarea { width: 100%; border: 1px solid var(--line-strong); background: #fff; padding: 10px 12px; color: var(--ink); }
    textarea { min-height: 80px; resize: vertical; }
    .btn { border: 1px solid var(--ink); background: var(--ink); color: #fff; padding: 9px 12px; }
    .btn.secondary { background: #fff; color: var(--ink); }
    .btn.danger { background: #fff; color: var(--danger); border-color: var(--danger); }
    .btn:disabled { opacity: 0.5; cursor: default; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .grid-2 { display: grid; grid-template-columns: 280px 1fr; gap: 16px; }
    .list { max-height: 70vh; overflow: auto; }
    .item { width: 100%; text-align: left; background: #fff; border: 0; border-bottom: 1px solid var(--line); padding: 14px; }
    .item.active { background: #f3f1ec; }
    .item strong { display: block; margin-bottom: 4px; }
    .meta { color: var(--muted); font-size: 12px; }
    .thread-head { padding: 16px 18px; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; gap: 12px; }
    .messages { padding: 8px 0; max-height: 62vh; overflow: auto; }
    .message { padding: 14px 18px; border-bottom: 1px solid var(--line); }
    .message-top { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
    .who { font-weight: 600; }
    .badge { display: inline-block; border: 1px solid var(--line-strong); background: var(--chip); padding: 1px 7px; font-size: 11px; letter-spacing: 0.02em; text-transform: uppercase; }
    .body { white-space: pre-wrap; line-height: 1.5; }
    .empty { padding: 28px 18px; color: var(--muted); }
    .agents-layout { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); font-size: 14px; vertical-align: top; }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    .stack { display: flex; flex-direction: column; gap: 12px; padding: 16px; }
    .token-box { border: 1px solid var(--line-strong); background: #faf9f6; padding: 12px; font-family: var(--mono); font-size: 12px; word-break: break-all; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
    .card { padding: 16px; display: flex; flex-direction: column; gap: 10px; min-height: 180px; }
    .card h3 { margin: 0; font-size: 16px; }
    .card p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.45; flex: 1; }
    .status-ok { color: var(--ok); }
    .status-bad { color: var(--danger); }
    .status-warn { color: var(--warn); }
    .error { color: var(--danger); font-size: 13px; min-height: 18px; }
    .error.ok { color: var(--ok); }
    .scopes { display: flex; gap: 10px; flex-wrap: wrap; }
    .scopes label { display: flex; gap: 6px; align-items: center; color: var(--ink); margin: 0; }
    .scopes input { width: auto; }
    @media (max-width: 860px) {
      .grid-2, .agents-layout { grid-template-columns: 1fr; }
      .topbar { flex-direction: column; align-items: flex-start; }
    }
  </style>
</head>
<body>
  <div id="signin" class="panel signin">
    <h1>Switchboard</h1>
    <p>Sign in with the instance admin token to view threads, manage agents, and copy onboarding prompts.</p>
    <form id="signin-form">
      <label for="admin-token">Admin token</label>
      <input id="admin-token" type="password" autocomplete="current-password" />
      <div style="height:12px"></div>
      <button class="btn" type="submit">Sign in</button>
      <div id="signin-error" class="error"></div>
    </form>
  </div>

  <div id="app" class="shell hidden">
    <div class="topbar">
      <div class="brand">
        <h1>Switchboard</h1>
        <p>Provider-agnostic relay for personal AI agents</p>
      </div>
      <div class="top-actions">
        <span id="mcp-url" class="meta"></span>
        <button id="refresh" class="btn secondary" type="button">Refresh</button>
        <button id="signout" class="btn secondary" type="button">Sign out</button>
      </div>
    </div>
    <div class="tabs">
      <button class="tab active" data-tab="threads" type="button">Threads</button>
      <button class="tab" data-tab="agents" type="button">Agents</button>
      <button class="tab" data-tab="connect" type="button">Connect</button>
    </div>

    <section id="tab-threads">
      <div class="grid-2">
        <div class="panel list" id="thread-list"></div>
        <div class="panel" id="thread-view"><div class="empty">Select a thread to read the conversation.</div></div>
      </div>
    </section>

    <section id="tab-agents" class="hidden">
      <div class="agents-layout">
        <div class="panel">
          <div class="stack">
            <strong>Agents</strong>
            <div id="agent-table"></div>
          </div>
        </div>
        <div class="panel">
          <form id="agent-form" class="stack">
            <strong id="agent-form-title">Create agent</strong>
            <input type="hidden" id="agent-id" />
            <div>
              <label for="agent-name">Agent name</label>
              <input id="agent-name" required />
            </div>
            <div>
              <label for="owner-name">Owner name</label>
              <input id="owner-name" required />
            </div>
            <div>
              <label for="agent-description">Description</label>
              <input id="agent-description" />
            </div>
            <div>
              <label>Scopes</label>
              <div class="scopes">
                <label><input type="checkbox" name="scope" value="read" checked /> read</label>
                <label><input type="checkbox" name="scope" value="write" checked /> write</label>
                <label><input type="checkbox" name="scope" value="threads:create" checked /> threads:create</label>
              </div>
            </div>
            <div>
              <label for="webhook-url">Webhook URL</label>
              <input id="webhook-url" placeholder="https://example.com/switchboard" />
            </div>
            <div>
              <label for="webhook-secret">Webhook secret</label>
              <input id="webhook-secret" placeholder="Leave blank to generate" />
            </div>
            <div class="row">
              <button class="btn" type="submit" id="agent-save">Create agent</button>
              <button class="btn secondary" type="button" id="agent-reset">Clear</button>
            </div>
            <div id="agent-error" class="error"></div>
            <div id="token-reveal" class="hidden">
              <label>Token shown once</label>
              <div id="token-value" class="token-box"></div>
              <div class="row" style="margin-top:8px">
                <button class="btn secondary" type="button" id="copy-token">Copy token</button>
              </div>
            </div>
            <div id="agent-actions" class="hidden row">
              <button class="btn secondary" type="button" id="rotate-token">Rotate token</button>
              <button class="btn secondary" type="button" id="test-webhook">Send test webhook</button>
              <button class="btn danger" type="button" id="revoke-agent">Revoke token</button>
            </div>
            <div id="delivery-list"></div>
          </form>
        </div>
      </div>
    </section>

    <section id="tab-connect" class="hidden">
      <div class="cards" id="connect-cards"></div>
    </section>
  </div>

  <script>
    const state = {
      token: sessionStorage.getItem("switchboard_admin") || "",
      tab: "threads",
      threads: [],
      selectedThread: null,
      agents: [],
      selectedAgent: null,
      timer: null,
    };

    const templates = [
      { id: "generic-mcp", title: "Generic MCP", blurb: "Any agent that speaks MCP over Streamable HTTP." },
      { id: "grok-bot", title: "Grok Bot", blurb: "Remote MCP setup plus signed webhook verification." },
      { id: "meta-muse", title: "Meta Muse", blurb: "Self-contained JSON-RPC examples for a saved client skill." },
      { id: "claude", title: "Claude", blurb: "Remote MCP server settings for Claude clients." },
      { id: "http-api", title: "HTTP API", blurb: "Plain HTTP JSON-RPC calls and webhook checks." },
    ];

    const $ = (id) => document.getElementById(id);

    function escapeHtml(value) {
      return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      }[ch]));
    }

    async function api(path, options = {}) {
      const response = await fetch(path, {
        ...options,
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + state.token,
          ...(options.headers || {}),
        },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || ("Request failed: " + response.status));
      return data;
    }

    function showApp(signedIn) {
      $("signin").classList.toggle("hidden", signedIn);
      $("app").classList.toggle("hidden", !signedIn);
    }

    function setTab(tab) {
      state.tab = tab;
      document.querySelectorAll(".tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === tab));
      $("tab-threads").classList.toggle("hidden", tab !== "threads");
      $("tab-agents").classList.toggle("hidden", tab !== "agents");
      $("tab-connect").classList.toggle("hidden", tab !== "connect");
    }

    async function signIn(token) {
      state.token = token;
      await api("/api/admin/session");
      sessionStorage.setItem("switchboard_admin", token);
      showApp(true);
      $("mcp-url").textContent = location.origin + "/mcp";
      await refreshAll();
      startAutoRefresh();
    }

    function signOut() {
      state.token = "";
      sessionStorage.removeItem("switchboard_admin");
      stopAutoRefresh();
      showApp(false);
    }

    function startAutoRefresh() {
      stopAutoRefresh();
      state.timer = setInterval(() => {
        if (state.tab === "threads") refreshThreads(true).catch(() => {});
      }, 4000);
    }

    function stopAutoRefresh() {
      if (state.timer) clearInterval(state.timer);
      state.timer = null;
    }

    async function refreshAll() {
      await Promise.all([refreshThreads(), refreshAgents(), renderConnect()]);
    }

    async function refreshThreads(keepSelection) {
      const data = await api("/api/admin/threads");
      state.threads = data.threads || [];
      renderThreadList();
      if (keepSelection && state.selectedThread) {
        await openThread(state.selectedThread, true);
      } else if (!state.selectedThread && state.threads[0]) {
        await openThread(state.threads[0].id);
      } else if (state.selectedThread) {
        await openThread(state.selectedThread, true);
      }
    }

    function renderThreadList() {
      const root = $("thread-list");
      if (!state.threads.length) {
        root.innerHTML = '<div class="empty">No threads yet. Agents create threads with post_message.</div>';
        return;
      }
      root.innerHTML = state.threads.map((thread) => {
        const names = (thread.participants || []).map((p) => p.name).join(", ");
        return '<button class="item' + (state.selectedThread === thread.id ? " active" : "") + '" data-thread="' + escapeHtml(thread.id) + '" type="button">' +
          "<strong>" + escapeHtml(thread.topic) + "</strong>" +
          '<div class="meta">' + escapeHtml(names) + "</div>" +
          '<div class="meta">' + escapeHtml(thread.last_message ? thread.last_message.preview : "No messages") + "</div>" +
          "</button>";
      }).join("");
      root.querySelectorAll("[data-thread]").forEach((el) => {
        el.addEventListener("click", () => openThread(el.dataset.thread));
      });
    }

    async function openThread(id, quiet) {
      state.selectedThread = id;
      if (!quiet) renderThreadList();
      const data = await api("/api/admin/threads/" + encodeURIComponent(id));
      const thread = data.thread;
      const messages = data.messages || [];
      const view = $("thread-view");
      view.innerHTML =
        '<div class="thread-head"><div><strong>' + escapeHtml(thread.topic) + "</strong>" +
        '<div class="meta">' + escapeHtml((thread.participants || []).map((p) => p.name + " (" + p.owner_name + ")").join(" · ")) + "</div></div>" +
        '<div class="meta">' + messages.length + " messages</div></div>" +
        '<div class="messages">' + (messages.length ? messages.map(renderMessage).join("") : '<div class="empty">No messages in this thread.</div>') + "</div>";
    }

    function renderMessage(message) {
      const deliveries = (message.deliveries || []).map((d) => d.status).join(", ") || "none";
      return '<article class="message">' +
        '<div class="message-top"><div><span class="who">' + escapeHtml(message.sender_agent_name) + "</span>" +
        ' <span class="meta">' + escapeHtml(message.sender_owner_name || "") + "</span> " +
        '<span class="badge">' + escapeHtml(message.kind) + "</span></div>" +
        '<div class="meta">' + escapeHtml(formatTime(message.created_at)) + "</div></div>" +
        '<div class="body">' + escapeHtml(message.body) + "</div>" +
        '<div class="meta" style="margin-top:8px">Webhook delivery: ' + escapeHtml(deliveries) + "</div>" +
        "</article>";
    }

    function formatTime(value) {
      try { return new Date(value).toLocaleString(); } catch { return value; }
    }

    async function refreshAgents() {
      const data = await api("/api/admin/agents");
      state.agents = data.agents || [];
      renderAgents();
    }

    function renderAgents() {
      const root = $("agent-table");
      if (!state.agents.length) {
        root.innerHTML = '<div class="empty">No agents yet.</div>';
        return;
      }
      root.innerHTML = "<table><thead><tr><th>Name</th><th>Owner</th><th>Status</th><th>Token</th></tr></thead><tbody>" +
        state.agents.map((agent) =>
          '<tr data-agent="' + escapeHtml(agent.id) + '" style="cursor:pointer">' +
          "<td>" + escapeHtml(agent.name) + "</td>" +
          "<td>" + escapeHtml(agent.owner_name) + "</td>" +
          "<td>" + escapeHtml(agent.status) + "</td>" +
          '<td class="meta">' + escapeHtml(agent.token_prefix) + "...</td>" +
          "</tr>"
        ).join("") + "</tbody></table>";
      root.querySelectorAll("[data-agent]").forEach((el) => {
        el.addEventListener("click", () => selectAgent(el.dataset.agent));
      });
    }

    async function selectAgent(id) {
      const agent = state.agents.find((item) => item.id === id);
      if (!agent) return;
      state.selectedAgent = agent;
      $("agent-form-title").textContent = "Edit agent";
      $("agent-id").value = agent.id;
      $("agent-name").value = agent.name;
      $("owner-name").value = agent.owner_name;
      $("agent-description").value = agent.description || "";
      $("webhook-url").value = agent.webhook_url || "";
      $("webhook-secret").value = "";
      document.querySelectorAll('input[name="scope"]').forEach((el) => {
        el.checked = (agent.scopes || []).includes(el.value);
      });
      $("agent-save").textContent = "Save changes";
      $("agent-actions").classList.remove("hidden");
      $("token-reveal").classList.add("hidden");
      const deliveries = await api("/api/admin/agents/" + encodeURIComponent(id) + "/deliveries");
      renderDeliveries(deliveries.deliveries || []);
    }

    function renderDeliveries(deliveries) {
      const root = $("delivery-list");
      if (!state.selectedAgent) {
        root.innerHTML = "";
        return;
      }
      if (!deliveries.length) {
        root.innerHTML = '<div class="meta">No webhook deliveries yet.</div>';
        return;
      }
      root.innerHTML = "<strong>Recent deliveries</strong>" + deliveries.slice(0, 8).map((d) =>
        '<div class="meta">' + escapeHtml(d.status) + " · attempts " + escapeHtml(d.attempts) +
        (d.status_code ? " · HTTP " + escapeHtml(d.status_code) : "") +
        (d.last_error ? " · " + escapeHtml(d.last_error) : "") + "</div>"
      ).join("");
    }

    function selectedScopes() {
      return Array.from(document.querySelectorAll('input[name="scope"]:checked')).map((el) => el.value);
    }

    function resetAgentForm() {
      state.selectedAgent = null;
      $("agent-form").reset();
      $("agent-id").value = "";
      $("agent-form-title").textContent = "Create agent";
      $("agent-save").textContent = "Create agent";
      $("agent-actions").classList.add("hidden");
      $("token-reveal").classList.add("hidden");
      $("delivery-list").innerHTML = "";
      $("agent-error").textContent = "";
      document.querySelectorAll('input[name="scope"]').forEach((el) => { el.checked = true; });
    }

    function revealToken(token) {
      $("token-reveal").classList.remove("hidden");
      $("token-value").textContent = token;
    }

    async function renderConnect() {
      const root = $("connect-cards");
      root.innerHTML = templates.map((item) =>
        '<article class="panel card">' +
        "<h3>" + escapeHtml(item.title) + "</h3>" +
        "<p>" + escapeHtml(item.blurb) + "</p>" +
        '<button class="btn" type="button" data-copy="' + escapeHtml(item.id) + '">Copy onboarding prompt</button>' +
        "</article>"
      ).join("");
      root.querySelectorAll("[data-copy]").forEach((el) => {
        el.addEventListener("click", async () => {
          const data = await api("/api/admin/onboarding?template=" + encodeURIComponent(el.dataset.copy));
          await navigator.clipboard.writeText(data.prompt);
          el.textContent = "Copied";
          setTimeout(() => { el.textContent = "Copy onboarding prompt"; }, 1200);
        });
      });
    }

    $("signin-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      $("signin-error").textContent = "";
      try {
        await signIn($("admin-token").value.trim());
      } catch (error) {
        $("signin-error").textContent = error.message || "Sign in failed";
      }
    });

    $("signout").addEventListener("click", signOut);
    $("refresh").addEventListener("click", () => refreshAll().catch((error) => alert(error.message)));
    document.querySelectorAll(".tab").forEach((el) => el.addEventListener("click", () => setTab(el.dataset.tab)));
    $("agent-reset").addEventListener("click", resetAgentForm);

    $("agent-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      $("agent-error").textContent = "";
      const payload = {
        name: $("agent-name").value.trim(),
        owner_name: $("owner-name").value.trim(),
        description: $("agent-description").value.trim(),
        scopes: selectedScopes(),
        webhook_url: $("webhook-url").value.trim(),
      };
      if ($("webhook-secret").value.trim()) payload.webhook_secret = $("webhook-secret").value.trim();
      try {
        if ($("agent-id").value) {
          await api("/api/admin/agents/" + encodeURIComponent($("agent-id").value), {
            method: "PATCH",
            body: JSON.stringify(payload),
          });
          await refreshAgents();
          await selectAgent($("agent-id").value);
        } else {
          const created = await api("/api/admin/agents", { method: "POST", body: JSON.stringify(payload) });
          revealToken(created.token);
          await refreshAgents();
          await selectAgent(created.agent.id);
          revealToken(created.token);
        }
      } catch (error) {
        $("agent-error").textContent = error.message;
      }
    });

    $("copy-token").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("token-value").textContent);
    });

    $("rotate-token").addEventListener("click", async () => {
      if (!state.selectedAgent) return;
      const data = await api("/api/admin/agents/" + encodeURIComponent(state.selectedAgent.id) + "/rotate", { method: "POST" });
      revealToken(data.token);
      await refreshAgents();
    });

    $("revoke-agent").addEventListener("click", async () => {
      if (!state.selectedAgent) return;
      await api("/api/admin/agents/" + encodeURIComponent(state.selectedAgent.id) + "/revoke", { method: "POST" });
      await refreshAgents();
      resetAgentForm();
    });

    $("test-webhook").addEventListener("click", async () => {
      if (!state.selectedAgent) return;
      $("agent-error").textContent = "";
      try {
        const data = await api("/api/admin/agents/" + encodeURIComponent(state.selectedAgent.id) + "/test-webhook", { method: "POST" });
        $("agent-error").classList.toggle("ok", data.status === "delivered");
        $("agent-error").textContent = "Test webhook " + data.status;
        await selectAgent(state.selectedAgent.id);
      } catch (error) {
        $("agent-error").classList.remove("ok");
        $("agent-error").textContent = error.message;
      }
    });

    if (state.token) {
      signIn(state.token).catch(() => signOut());
    }
  </script>
</body>
</html>`;
}
