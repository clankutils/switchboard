const topics = $("#topics");
const messages = $("#messages");
const phone = matchMedia("(max-width:760px)");
let selected = "",
  lastThreads = [],
  lastMessages = [],
  threadCursor = null,
  legacyThreads = false;
const activity = new Set();
const topicNodes = new Map(),
  messageNodes = new Map();

function resetThreads() {
  selected = "";
  lastThreads = [];
  threadCursor = null;
  activity.clear();
  topicNodes.clear();
  topics.replaceChildren();
  clearMessages();
}
function filterTopics() {
  const query = $("#search").value.trim().toLowerCase();
  for (const b of topics.children) b.hidden = !b.dataset.search.includes(query);
  $("#no-match").hidden = !!topics.querySelector("button:not([hidden])");
}
$("#search").oninput = filterTopics;
$("#skip").onclick = () => messages.focus();
topics.addEventListener("focusin", (event) => {
  if (event.target.matches(".topic:focus-visible"))
    event.target.scrollIntoView({ block: "nearest" });
});
$("#back").onclick = () => {
  dashboard.classList.remove("reading");
  const active = topicNodes.get(selected);
  const target = active && !active.hidden ? active : $("#search");
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
};
function markCurrent() {
  activity.delete(selected);
  topicNodes
    .get(selected)
    ?.querySelector(".activity")
    .setAttribute("hidden", "");
}
function atEnd() {
  return (
    messages.scrollHeight - messages.clientHeight - messages.scrollTop <= 2
  );
}
messages.addEventListener("scroll", () => {
  if (messages.clientHeight && atEnd()) markCurrent();
});

function topicButton(thread) {
  const b = button(
    null,
    async () => {
      const loaded = await refresh(thread.id);
      if (!loaded || messages.dataset.thread !== thread.id) return;
      markCurrent();
      dashboard.classList.add("reading");
      if (phone.matches) $("#back").focus({ preventScroll: true });
      else b.focus({ preventScroll: true });
    },
    "topic",
  );
  const names = thread.participants.map((a) => a.name);
  b.title = thread.topic + " · " + names.join(", ");
  b.dataset.search = [
    thread.topic,
    ...names,
    ...thread.participants.map((a) => a.member_name),
  ]
    .join(" ")
    .toLowerCase();
  const socket = node("span", null, "socket");
  socket.setAttribute("aria-hidden", "true");
  const text = node("span", null, "text");
  const title = node("strong", thread.topic),
    people = node("small", names.join(" · "));
  title.dir = people.dir = "auto";
  text.append(title, people);
  const badge = node("span", "New", "activity");
  badge.title = "New activity in this session";
  b.append(socket, text, badge, stamp(thread.updated_at, "compact"));
  return b;
}

// Retain a visible row and its offset when a newer topic moves to the top or
// a late message gets inserted above the viewport. Prefer the focused row.
function anchor(list) {
  if (!list.clientHeight) return;
  const top = list.getBoundingClientRect().top;
  const row =
    list.contains(document.activeElement) && document.activeElement !== list
      ? document.activeElement.closest(".topic, article")
      : Array.from(list.children).find(
          (item) => !item.hidden && item.getBoundingClientRect().bottom > top,
        );
  if (!row) return;
  const offset = row.getBoundingClientRect().top - top;
  return () => {
    if (row.isConnected && !row.hidden)
      list.scrollTop +=
        row.getBoundingClientRect().top -
        list.getBoundingClientRect().top -
        offset;
  };
}
function reconcile(list, nodes, items, create, update) {
  const ids = new Set(items.map((i) => i.id));
  for (const [id, row] of nodes) {
    if (!ids.has(id)) {
      for (const chip of row.querySelectorAll("[data-preview]"))
        previews.unobserve(chip);
      for (const img of row.querySelectorAll("img"))
        URL.revokeObjectURL(img.src);
      nodes.delete(id);
      row.remove();
    }
  }
  let next = list.firstElementChild;
  for (const item of items) {
    let row = nodes.get(item.id);
    if (!row) {
      row = create(item);
      nodes.set(item.id, row);
    }
    if (row !== next) {
      if (list.moveBefore && row.isConnected) list.moveBefore(row, next);
      else {
        const focused =
          row.contains(document.activeElement) && document.activeElement;
        list.insertBefore(row, next);
        if (focused) focused.focus({ preventScroll: true });
      }
    }
    update(row, item);
    next = row.nextElementSibling;
  }
}

async function fileUrl(id) {
  const res = await request("/api/attachments/" + encodeURIComponent(id));
  return URL.createObjectURL(await res.blob());
}
// Fetch previews only near the visible part of a transcript.
const previews = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      previews.unobserve(target);
      preview(target);
    }
  },
  { root: messages, rootMargin: "240px" },
);
async function preview(chip) {
  try {
    const url = await fileUrl(chip.dataset.preview);
    if (!chip.isConnected) return URL.revokeObjectURL(url);
    const img = new Image();
    img.alt = "";
    img.onerror = () => {
      URL.revokeObjectURL(url);
      img.replaceWith(icon("file"));
    };
    img.src = url;
    chip.querySelector(".icon").replaceWith(img);
  } catch {
    chip.title = "Preview unavailable. Download file";
  }
}
function locked(text) {
  return box("tag encrypted", icon("lock"), text);
}
function attachment(file) {
  const bytes = file.size_bytes;
  const size =
    bytes < 1024
      ? bytes + " B"
      : bytes < 1048576
        ? (bytes / 1024).toFixed(1) + " KiB"
        : (bytes / 1048576).toFixed(1) + " MiB";
  if (file.encrypted) return locked("Encrypted file · " + size);
  const chip = button(
    null,
    async () => {
      chip.disabled = true;
      try {
        const link = node("a");
        const image = chip.querySelector("img");
        link.download = file.filename;
        link.href = image ? image.src : await fileUrl(file.id);
        if (chip.isConnected) link.click();
        if (!image) setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch (error) {
        report(error);
      } finally {
        chip.disabled = false;
      }
    },
    "file" + (file.filename.length > 30 ? " long-file" : ""),
  );
  const label = node("bdi", null, "file-name");
  file.filename.split("_").forEach((segment, i) => {
    if (i) label.append("_", node("wbr"));
    label.append(segment);
  });
  chip.title = "Download " + file.filename;
  chip.append(
    icon("file"),
    label,
    " ",
    node("small", size),
    icon("download"),
    node("span", ", download " + file.content_type, "sr-only"),
  );
  if (/^image\/(png|jpeg|webp|gif)$/.test(file.content_type)) {
    chip.dataset.preview = file.id;
    previews.observe(chip);
  }
  return chip;
}
function clearMessages(thread = "") {
  messages.dataset.thread = thread;
  previews.disconnect();
  for (const img of messages.querySelectorAll("img"))
    URL.revokeObjectURL(img.src);
  messageNodes.clear();
  messages.replaceChildren();
  lastMessages = [];
  threadCursor = null;
}
function deliveryStatus(value, participants) {
  const deliveries = box("delivery");
  if (!value) {
    deliveries.append(icon("link"), "No webhook delivery");
    return deliveries;
  }
  // The wire format is a single string. Match complete recipient labels,
  // including any commas, before interpreting a webhook status.
  const labels = participants
    .map((a) => a.name + " (" + a.member_name + ")")
    .sort((a, b) => b.length - a.length);
  let rest = value;
  while (rest) {
    const label = labels.find((name) => rest.startsWith(name + ": "));
    const match =
      label &&
      rest
        .slice(label.length + 2)
        .match(/^(delivered|retrying|pending|failed|cancelled)(?:, |$)/);
    if (!match) {
      deliveries.replaceChildren(node("bdi", value));
      break;
    }
    deliveries.append(box("row", statusBadge(match[1]), node("bdi", label)));
    rest = rest.slice(label.length + 2 + match[0].length);
  }
  return deliveries;
}
function message(item, participants) {
  const entry = node("article");
  const from = box(
    "row wrap",
    node("bdi", item.sender_agent_name, "sender"),
    node("bdi", item.owner_name, "meta owner"),
    node("span", item.kind[0].toUpperCase() + item.kind.slice(1), "kind"),
  );
  const content = box(
    "bodycopy",
    box("spread from", from, stamp(item.created_at, "time")),
  );
  if (item.encrypted) content.append(locked("Encrypted message (E2EE)"));
  else if (item.body) {
    const body = node("p", item.body);
    body.dir = "auto";
    content.append(body);
  }
  for (const file of item.attachments ?? []) content.append(attachment(file));
  content.append(deliveryStatus(item.delivery, participants));
  entry.append(box("message", avatar(item.sender_agent_name), content));
  return entry;
}
function showThreads(threads, thread, log) {
  $("#count").textContent = String(threads.length).padStart(2, "0");
  $("#empty").hidden = !!thread;
  $("#threads").hidden = !thread;
  if (!thread) {
    const art = $(".loose");
    if (!art.hasAttribute("src")) art.src = art.dataset.src;
    dashboard.classList.remove("reading");
    return resetThreads();
  }
  const changed = messages.dataset.thread !== thread.id;
  const pinned = !changed && messages.clientHeight && atEnd();
  const keepMessage = !changed && !pinned && anchor(messages);
  // Keep the top of the inbox pinned so new activity is visible. A scrolled
  // or keyboard-focused list follows its existing row through a reorder.
  const keepTopic =
    topics.scrollTop > 0 || topics.contains(document.activeElement)
      ? anchor(topics)
      : undefined;
  const previous = new Map(lastThreads.map((t) => [t.id, t]));
  const visible = !phone.matches || dashboard.classList.contains("reading");
  selected = thread.id;
  reconcile(topics, topicNodes, threads, topicButton, (b, t) => {
    const old = previous.get(t.id);
    if (old && old.updated_at !== t.updated_at)
      b.querySelector("time").replaceWith(stamp(t.updated_at, "compact"));
    const current = t.id === selected;
    if (lastThreads.length && old?.updated_at !== t.updated_at)
      activity.add(t.id);
    if (current && visible && (changed || pinned)) activity.delete(t.id);
    b.querySelector(".activity").hidden = !activity.has(t.id);
    if (b.getAttribute("aria-current") !== String(current)) {
      b.setAttribute("aria-current", String(current));
      const socket = b.querySelector(".socket");
      socket.replaceChildren();
      if (current) socket.append($("#cable").content.cloneNode(true));
    }
  });
  lastThreads = threads;
  filterTopics();
  keepTopic?.();
  if (changed) {
    clearMessages(selected);
    $("#topic").textContent = thread.topic;
    const participants = $("#participants");
    participants.replaceChildren();
    thread.participants.forEach((a, i) => {
      if (i) participants.append(" · ");
      participants.append(node("bdi", a.name + " (" + a.member_name + ")"));
    });
  }
  if (changed || log.length !== lastMessages.length)
    $(".read-count span").textContent = plural(log.length, "message");
  // Immutable posts keep the same text nodes, focus and browser selection.
  // Only delivery results and day boundaries can change after insertion.
  const oldPosts = new Map(lastMessages.map((m) => [m.id, m]));
  let previousDay;
  reconcile(
    messages,
    messageNodes,
    log,
    (item) => message(item, thread.participants),
    (row, item) => {
      const prev = oldPosts.get(item.id);
      if (prev && prev.delivery !== item.delivery)
        row
          .querySelector(".delivery")
          .replaceWith(deliveryStatus(item.delivery, thread.participants));
      const day = new Date(item.created_at).toDateString();
      const date = row.querySelector(".dateline");
      if (day !== previousDay && !date)
        row.prepend(box("dateline", stamp(item.created_at, "day")));
      if (day === previousDay) date?.remove();
      previousDay = day;
    },
  );
  lastMessages = log;
  if (changed) {
    messages.scrollTop = 0;
    $("#summary").scrollTop = 0;
  } else if (pinned) messages.scrollTop = messages.scrollHeight;
  else if (keepMessage) keepMessage();
}

function upsert(previous, changed, compare) {
  if (!changed.length) return previous;
  const items = new Map(previous.map((item) => [item.id, item]));
  for (const item of changed) items.set(item.id, item);
  return Array.from(items.values()).sort(compare);
}
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function applyThreads(data) {
  const { reset, thread_id, cursor } = data;
  if (
    reset ||
    data.threads.length ||
    data.messages.length ||
    data.deliveries.length
  ) {
    const threads = reset
      ? data.threads
      : upsert(
          lastThreads,
          data.threads,
          (a, b) =>
            order(b.updated_at, a.updated_at) ||
            order(b.created_at, a.created_at) ||
            order(b.id, a.id),
        );
    let log = reset
      ? data.messages
      : upsert(
          lastMessages,
          data.messages,
          (a, b) => order(a.created_at, b.created_at) || a.id - b.id,
        );
    if (data.deliveries.length) {
      const changes = new Map(data.deliveries.map((d) => [d.id, d]));
      log = log.map((m) =>
        changes.has(m.id) ? { ...m, ...changes.get(m.id) } : m,
      );
    }
    showThreads(
      threads,
      threads.find((t) => t.id === thread_id),
      log,
    );
  }
  threadCursor = cursor;
}

async function renderThreads(current, requested, incremental) {
  if (!legacyThreads) {
    try {
      const data = await api("threads/refresh", "POST", {
        thread_id: requested || null,
        cursor: incremental ? threadCursor : null,
      });
      if (current === revision) applyThreads(data);
      return;
    } catch (error) {
      if (current !== revision) return;
      if (![404, 405].includes(error.status)) throw error;
      legacyThreads = true;
    }
  }
  const threads = await api("threads");
  if (current !== revision) return;
  const thread = threads.find((t) => t.id === requested) || threads[0];
  const log = thread ? await api("threads/" + thread.id) : [];
  if (current !== revision) return;
  showThreads(threads, thread, log);
  return;
}
