// The three host scripts share this page's DOM and in-memory session.
const dashboard = $("#dashboard");
const view = $("#view");
const token = $("#token");
const tabs = document.querySelectorAll("nav [data-tab]");
const titles = {
  threads: "Threads",
  members: "Members & Agents",
  invites: "Invites",
  deliveries: "Deliveries",
  connect: "Connect",
};
let tab = "threads",
  auth = "",
  revision = 0,
  busy = false;
let session = new AbortController();
let offline = false,
  lastSync,
  noticeTimer,
  reconnect = false;

function node(tag, text, cls = "") {
  const el = document.createElement(tag);
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function box(cls, ...children) {
  const el = node("div", null, cls);
  el.append(...children);
  return el;
}
function button(text, fn, cls = "btn", glyph) {
  const el = node("button", text, cls);
  el.type = "button";
  el.onclick = fn;
  if (glyph) el.prepend(icon(glyph));
  return el;
}
function plural(count, name) {
  return count + " " + name + (count === 1 ? "" : "s");
}
function stamp(value, kind = "full") {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const day = { month: "short", day: "numeric" };
  const format =
    kind === "day"
      ? { ...day, year: "numeric" }
      : kind === "time" || (kind === "compact" && today)
        ? clock
        : kind === "compact"
          ? day
          : { ...day, ...clock };
  const el = node("time", date.toLocaleString(undefined, format));
  el.dateTime = value;
  el.title = el.ariaDescription = date.toLocaleString();
  return el;
}
function statusBadge(value) {
  const [glyph, style] = {
    delivered: ["check", "good"],
    active: ["check", "good"],
    used: ["check", "good"],
    revoked: ["cross", "bad"],
    failed: ["cross", "bad"],
    cancelled: ["cross", "neutral"],
    pending: ["clock", "wait"],
    retrying: ["refresh", "wait"],
    expired: ["clock", "wait"],
  }[value] || ["alert", "neutral"];
  const el = node(
    "span",
    value[0].toUpperCase() + value.slice(1),
    "status tag " + style,
  );
  el.prepend(icon(glyph));
  if (value === "delivered") el.title = "The webhook accepted this request.";
  return el;
}
function avatar(name) {
  const colors = [
    "mint",
    "blue",
    "gold",
    "lilac",
    "mint",
    "gold",
    "blue",
    "orange",
    "paper",
  ];
  // Stable across views, independent of list order and access state.
  const first = Array.from(name)[0] || "?";
  const el = node(
    "span",
    first.toLocaleUpperCase(),
    "avatar " +
      colors[first.toLocaleUpperCase().codePointAt(0) % colors.length],
  );
  el.setAttribute("aria-hidden", "true");
  return el;
}
function clearNotice() {
  clearTimeout(noticeTimer);
  $("#notice").textContent = "";
}
function notice(text) {
  $("#notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("#notice").textContent = ""), 2600);
}
function connection(connected) {
  const indicator = $("#connection");
  if (offline === !connected && indicator.title) return;
  offline = !connected;
  indicator.classList.toggle("offline", offline);
  indicator.querySelector("span").textContent = offline
    ? "Offline"
    : "Connected";
  indicator.querySelector("b").textContent = offline ? "Offline" : "Live";
  indicator.title = offline ? "Relay unavailable" : "The relay responded";
  const auto = $("#auto");
  if (offline) {
    auto.dataset.resume = String(auto.checked);
    auto.checked = false;
  } else if (auto.disabled) {
    auto.checked = auto.dataset.resume === "true";
  }
  auto.disabled = offline;
  if (connected) reconnect = false;
}
function loginError(message) {
  $("#login-error").replaceChildren();
  if (message) $("#login-error").append(icon("alert"), message);
  token.setAttribute("aria-invalid", String(!!message));
}
function report(error) {
  if (error.name === "AbortError") return;
  if (!$("#signin").hidden) {
    loginError(
      error.status === 401
        ? "Invalid admin token. Check the token for this relay and try again."
        : error.message,
    );
    return;
  }
  const alert = $("#error");
  const stale = lastSync
    ? " Showing the last update from " + lastSync + "."
    : "";
  alert.querySelector("span span").textContent = offline
    ? "Relay offline." +
      stale +
      (tab === "threads" ? " Auto-refresh is paused." : "")
    : error.message;
  alert.hidden = false;
}
function setOffline() {
  reconnect = false;
  connection(false);
  const error = Error(
    "Cannot reach the relay. Check your connection and try again.",
  );
  if (!$("#signin").hidden) return;
  report(error);
}
window.addEventListener("offline", setOffline);
window.addEventListener("online", () => {
  // A hidden tab or an open dialog must not trigger a background request.
  reconnect = offline && $("#auto").dataset.resume === "true";
  if (reconnect) pollThreads();
});

async function request(path, method = "GET", data) {
  const { signal } = session;
  let res;
  try {
    res = await fetch(path, {
      method,
      signal,
      redirect: "error",
      headers:
        path === "/api/clients"
          ? {}
          : {
              Authorization: "Bearer " + auth,
              "Content-Type": "application/json",
            },
      body: JSON.stringify(data),
    });
  } catch (error) {
    signal.throwIfAborted();
    setOffline();
    throw Error("Cannot reach the relay. Check your connection and try again.");
  }
  signal.throwIfAborted();
  if (res.status === 401 && $("#signin").hidden) {
    endSession("Your session ended. Sign in with the current admin token.");
    signal.throwIfAborted();
  }
  if (res.status >= 500) setOffline();
  if (!res.ok) {
    const details = await res.json().catch(() => ({}));
    throw Object.assign(Error(details.error || "Request failed"), {
      status: res.status,
    });
  }
  return res;
}
async function api(path, method, data) {
  const signal = session.signal;
  const result = await (
    await request("/api/admin/" + path, method, data)
  ).json();
  signal.throwIfAborted();
  return result;
}
function endSession(message = "") {
  revision++;
  auth = "";
  session.abort();
  session = new AbortController();
  busy = false;
  lastSync = undefined;
  for (const el of document.querySelectorAll("dialog")) {
    el.onclose = null;
    el.close();
    el.replaceChildren();
  }
  clearNotice();
  $("#topic").textContent = $("#participants").textContent = "";
  $("#count").textContent = $(".read-count span").textContent = "";
  $("#error span span").textContent = "";
  legacyThreads = false;
  $("#auto").disabled = reconnect = offline = false;
  $("#connection").title = "";
  $("#search").value = token.value = "";
  $("#auto").checked = true;
  $("#create").onclick = $("#settings").onclick = null;
  resetThreads();
  $("#signin").prepend($("#theme"));
  $("#console").hidden = true;
  $("#signin").hidden = false;
  navigate("threads");
  document.title = "Switchboard · Admin";
  loginError(message);
  token.focus();
}
window.addEventListener("pagehide", () => {
  if (auth) endSession();
  token.value = "";
});

async function render(current, requested, incremental) {
  if (tab === "threads") return renderThreads(current, requested, incremental);
  let content;
  if (tab === "members") {
    const [people, agents, settings, { clients }] = await Promise.all([
      api("members"),
      api("agents"),
      api("settings"),
      request("/api/clients").then((res) => res.json()),
    ]);
    if (current !== revision) return;
    content = membersView(people, agents, clients, settings);
    $("#create").hidden = $("#settings").hidden = false;
  } else if (tab === "invites") {
    const [people, invites] = await Promise.all([
      api("members"),
      api("invites"),
    ]);
    content = [inviteForm(people), inviteTable(invites)];
  } else if (tab === "deliveries") {
    content = [deliveryTable(await api("deliveries"))];
  } else {
    content = connectView(await api("templates"));
  }
  if (current !== revision) return;
  // A dialog can close before its save finishes reloading the directory.
  // Transfer focus only if the user is still on the replaced control.
  const focused = document.activeElement;
  const refocus = view.contains(focused) && focused.dataset.focus;
  view.replaceChildren(...content);
  if (refocus) restoreFocus(focused);
}
async function refresh(requested = selected, incremental = false) {
  const current = ++revision;
  busy = true;
  if (!incremental) {
    $("#refresh").setAttribute("aria-disabled", "true");
    $("#loading").hidden =
      tab === "threads"
        ? !$("#threads").hidden || !$("#empty").hidden
        : !!view.childElementCount;
  }
  try {
    await render(current, requested, incremental);
    if (current !== revision) return false;
    lastSync = new Date().toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    connection(true);
    if (document.activeElement === $("#retry")) {
      const target =
        tab === "members"
          ? $("#settings")
          : dashboard.classList.contains("reading") && phone.matches
            ? $("#back")
            : $("#refresh");
      target.focus();
    }
    $("#error").hidden = true;
    return true;
  } catch (error) {
    if (current === revision) report(error);
    return false;
  } finally {
    if (current === revision) {
      busy = false;
      $("#refresh").removeAttribute("aria-disabled");
      $("#loading").hidden = true;
    }
  }
}
function navigate(id) {
  clearNotice();
  if (tab !== id) lastSync = undefined;
  tab = id;
  dashboard.dataset.page = id;
  for (const b of tabs) {
    if (b.dataset.tab === id) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  $("#dashboard h1").textContent = titles[id];
  document.title = titles[id] + " · Switchboard";
  dashboard.classList.remove("reading");
  $("#count").hidden = $(".auto").hidden = id !== "threads";
  $("#settings").hidden = $("#create").hidden = true;
  $("#error").hidden = $("#loading").hidden = true;
  $("#refresh").hidden = id === "members";
  $("#refresh").removeAttribute("aria-disabled");
  $("#threads").hidden = $("#empty").hidden = true;
  view.hidden = id === "threads";
  view.replaceChildren();
  window.scrollTo(0, 0);
  if (auth) refresh();
}
for (const b of tabs) b.onclick = () => navigate(b.dataset.tab);
$("header .brand").onclick = (event) => {
  event.preventDefault();
  navigate("threads");
};
$("#empty button").onclick = () => {
  navigate("members");
  $("#dashboard h1").focus();
};
$("#retry").onclick = $("#refresh").onclick = () => {
  if (!busy) refresh();
};
function pollThreads() {
  if (
    auth &&
    $("#signin").hidden &&
    tab === "threads" &&
    !document.hidden &&
    !busy &&
    !$("dialog[open]") &&
    (reconnect || (!offline && $("#auto").checked))
  )
    refresh(selected, true);
}
setInterval(pollThreads, 10000);
document.addEventListener("visibilitychange", pollThreads);
$("#auto").onchange = pollThreads;

$("#host").textContent = location.host;
$("#show").onclick = () => {
  token.type = token.type === "password" ? "text" : "password";
  $("#show").setAttribute("aria-pressed", String(token.type === "text"));
  $("#show").title = $("#show").ariaLabel =
    token.type === "text" ? "Hide token" : "Show token";
};
token.oninput = () => loginError("");
$("#login").onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  loginError("");
  auth = token.value.trim();
  token.value = "";
  if (token.type === "text") $("#show").click();
  if (!auth) {
    loginError("Enter the admin token for this relay.");
    return token.focus();
  }
  const submit = $("#login button[type=submit]");
  token.disabled = submit.disabled = true;
  submit.lastChild.textContent = "Signing in…";
  const loaded = await refresh();
  token.disabled = submit.disabled = false;
  token.value = "";
  submit.lastChild.textContent = "Sign in";
  if (!loaded) {
    auth = "";
    token.focus();
    return;
  }
  $("#signin").hidden = true;
  $("#console").hidden = false;
  $("#logout").before($("#theme"));
  $("#dashboard h1").focus({ preventScroll: true });
};
$("#logout").onclick = () =>
  confirmation(
    $("#logout"),
    "Sign out?",
    "Return to the admin sign-in screen.",
    "Sign out",
    () => endSession(),
    false,
  );
navigate("threads");
document.title = "Switchboard · Admin";
