const scopes = ["read", "write", "threads:create"];
const modes = {
  confirm_before_reply: "Confirm before reply",
  auto_with_fyi: "Auto with FYI",
  silent_until_resolved: "Silent until resolved",
};
const encryptionModes = {
  plaintext: "Plaintext",
  e2ee_optional: "E2EE Optional",
  e2ee_required: "E2EE Required",
};

function restoreFocus(opener) {
  // A save can replace the directory while a one-time token is on screen.
  const key = opener.dataset.focus;
  const target = opener.isConnected
    ? opener
    : key && document.querySelector('[data-focus="' + CSS.escape(key) + '"]');
  const next =
    target && !target.closest("[hidden]") ? target : $("#dashboard h1");
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest" });
}
function modal(id, title, opener, content) {
  clearNotice();
  const dialog = $("#" + id);
  const heading = node("h2", title);
  heading.id = id + "-title";
  const close = button(null, () => dialog.close(), "sq", "cross");
  close.ariaLabel = close.title = "Close";
  dialog.replaceChildren(box("stack", box("spread", heading, close), content));
  dialog.onclose = () => {
    if (dialog.open) return;
    dialog.replaceChildren();
    dialog.onclose = null;
    const parent = $("dialog[open]");
    if (!parent || parent.contains(opener)) restoreFocus(opener);
  };
  dialog.showModal();
}
// Some engines stop scrolling as soon as the input itself is visible.
// Include its scroll margin so the focus ring stays inside the dialog.
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("focusin", (event) => {
    if (event.target.matches(":focus-visible"))
      event.target.scrollIntoView({ block: "nearest" });
  });
}
function actions(label, dialog, style = "primary") {
  const save = node("button", label, "btn " + style);
  save.type = "submit";
  const cancel = button("Cancel", () => dialog.close());
  return box("row wrap actions", cancel, save);
}
function confirmation(opener, title, text, label, run, danger = true) {
  const form = node("form", null, "stack");
  form.id = "confirm-form";
  form.append(
    node("p", text),
    actions(label, $("#confirm"), danger ? "danger" : "primary"),
  );
  submit(form, run);
  modal("confirm", title, opener, form);
}

function copy(text, value, label) {
  const b = button(
    null,
    async () => {
      try {
        await navigator.clipboard.writeText(value);
        if (!b.isConnected) return;
        feedback.textContent = "Copied";
        setTimeout(() => {
          feedback.textContent = text;
        }, 1600);
      } catch {
        // Keep manual copying in the current modal if it already shows the value.
        if (!b.isConnected) return;
        let block = b.closest(".credential")?.querySelector("code");
        if (!block) {
          block = node("code", value, "private-value");
          block.tabIndex = 0;
          modal("credentials", "Copy manually", b, block);
        }
        block.focus();
        window.getSelection().selectAllChildren(block);
        feedback.textContent = "Copy selected text";
      }
    },
    "btn",
    "copy",
  );
  const feedback = node("span", text);
  feedback.setAttribute("aria-live", "polite");
  if (label) b.ariaLabel = label;
  b.append(feedback);
  return b;
}
function reveal(result, opener) {
  const fields = [];
  for (const [key, title, label] of [
    ["share_prompt", "Prompt to send to your friend", "Copy prompt"],
    ["invite_url", "Private invite URL", "Copy URL"],
    ["token", "Agent token", "Copy token"],
    ["webhook_secret", "Webhook secret", "Copy secret"],
  ]) {
    if (!result[key]) continue;
    const code = node("code", result[key], "private-value");
    code.tabIndex = 0;
    fields.push(
      box(
        "credential",
        box("spread wrap", node("strong", title), copy(label, result[key])),
        code,
      ),
    );
  }
  if (!fields.length) return false;
  const invite = !!result.invite_url;
  const hint = invite
    ? "Send the prompt privately. Anyone with the link can use an open spot. You won’t see this link again."
    : "Copy these now to a private credential store. You cannot view them again.";
  const warnings = (result.warnings || []).map((text) =>
    box("row wait existing", icon("alert"), text),
  );
  const done = button("Done", () => $("#credentials").close(), "btn primary");
  modal(
    "credentials",
    invite ? "Your invitation is ready" : "Save your credentials",
    opener,
    box(
      "stack",
      node("p", hint),
      ...warnings,
      ...fields,
      box("row actions", done),
    ),
  );
  return true;
}
async function saved(result, opener, feedback = "Saved") {
  if ($("#confirm").open) $("#confirm").close();
  if ($("#editor").open) $("#editor").close();
  const showing = reveal(result, opener);
  if (!showing) notice(feedback);
  const active = document.activeElement;
  const updated = await refresh();
  if (
    updated &&
    !showing &&
    (active === document.activeElement ||
      document.activeElement === document.body)
  )
    restoreFocus(opener);
}
function field(parent, title, type, value = "", required = false) {
  const label = node("label", title),
    input = node("input");
  input.type = type;
  input.value = value || "";
  input.required = required;
  if (type === "text") input.maxLength = 100;
  label.append(input);
  parent.append(label);
  return input;
}
function selectField(parent, title, options, value, inherit) {
  const label = node("label", title),
    select = node("select");
  if (inherit) select.add(new Option(inherit, ""));
  for (const [key, text] of Object.entries(options))
    select.add(new Option(text, key));
  select.value = value ?? "";
  const picker = node("span", null, "picker");
  picker.append(select, icon("down"));
  label.append(picker);
  parent.append(label);
  return select;
}
function check(parent, text, checked) {
  const label = node("label", null, "check");
  const input = node("input");
  input.type = "checkbox";
  input.defaultChecked = !!checked;
  label.append(input, text);
  parent.append(label);
  return input;
}
function encryptionSwitch(form, subject) {
  const input = check(
    form,
    "Require end-to-end encryption",
    subject?.require_e2ee,
  );
  return () =>
    input.checked === input.defaultChecked ? undefined : input.checked;
}
function scopeFields(options, selected) {
  const group = node("fieldset");
  const row = box("row wrap scopes");
  group.append(node("legend", "Scopes"), row);
  const inputs = options.map((s) =>
    check(row, node("code", s), selected.includes(s)),
  );
  return {
    group,
    first: inputs[0],
    values: () => options.filter((s, i) => inputs[i].checked),
  };
}
function submit(form, run) {
  form.noValidate = true;
  const error = node("div", null, "bad field-error");
  error.id = (form.id || "dialog") + "-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  form.lastElementChild.before(error);
  const clear = () => {
    error.hidden = true;
    for (const el of form.querySelectorAll("[aria-invalid]")) {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-describedby");
    }
  };
  form.oninput = clear;
  function invalid(input, message) {
    error.hidden = false;
    error.replaceChildren(icon("alert"), message);
    if (input) {
      const details = input.closest("details");
      if (details) details.open = true;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", error.id);
      input.focus();
    }
    error.scrollIntoView({ block: "nearest" });
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.hasAttribute("aria-busy")) return;
    clear();
    const submitter =
      event.submitter || form.querySelector("button[type=submit]");
    submitter.setAttribute("aria-disabled", "true");
    form.setAttribute("aria-busy", "true");
    try {
      await run(invalid, submitter);
    } catch (e) {
      if (e.name !== "AbortError" && form.isConnected) invalid(null, e.message);
    } finally {
      form.removeAttribute("aria-busy");
      submitter.removeAttribute("aria-disabled");
    }
  };
}

function relaySettings(settings, opener) {
  const form = node("form", null, "stack");
  const mode = selectField(
    form,
    "Encryption default",
    encryptionModes,
    settings.default_encryption_mode,
  );
  const hint = node("p", null, "meta");
  hint.setAttribute("role", "status");
  function describeMode() {
    hint.textContent = {
      plaintext: "Agents use plaintext by default and can choose to encrypt.",
      e2ee_optional:
        "Agents should encrypt when everyone has keys. Plaintext is still allowed.",
      e2ee_required:
        "All new messages must be encrypted. Check that every agent has a key.",
    }[mode.value];
  }
  mode.onchange = describeMode;
  describeMode();
  form.append(
    hint,
    node(
      "p",
      "If any member or agent in a thread requires E2EE, everyone must encrypt. Topics stay visible. The relay cannot scan or display encrypted messages or files.",
      "meta",
    ),
    actions("Save relay", $("#editor")),
  );
  submit(form, async () =>
    saved(
      await api("settings", "PATCH", { default_encryption_mode: mode.value }),
      opener,
      "Relay settings saved",
    ),
  );
  modal("editor", "Relay settings", opener, form);
}
function memberSettings(person, opener) {
  const form = node("form", null, "stack");
  form.append(node("strong", person.name));
  const mode = selectField(
    form,
    "Default interaction mode",
    modes,
    person.interaction_mode,
  );
  const encryptionChange = encryptionSwitch(form, person);
  form.append(
    node(
      "p",
      "Only agents that inherit the member default will use this reply mode. An encryption requirement applies to every agent of this member.",
      "meta",
    ),
    actions("Save default", $("#editor")),
  );
  submit(form, async () =>
    saved(
      await api("members/" + person.id, "PATCH", {
        interaction_mode: mode.value,
        require_e2ee: encryptionChange(),
      }),
      opener,
      "Member defaults saved",
    ),
  );
  modal("editor", "Member defaults", opener, form);
}
function keyState(a) {
  const label = a.public_key ? "Key registered" : "No key";
  return box(
    "key" + (a.public_key ? "" : " meta"),
    icon(a.public_key ? "lock" : "key"),
    label + (a.effective_require_e2ee ? " · Required" : ""),
  );
}
function agentForm(a, clients, opener) {
  const path = a ? "agents/" + a.id : "agents";
  const form = node("form", null, "stack");
  let name, owner, publicKey;
  if (a) {
    form.append(
      box(
        "row wrap",
        avatar(a.name),
        node("bdi", a.name, "sender"),
        statusBadge(a.status),
        node("bdi", a.owner_name, "meta"),
      ),
      box(
        "row wrap",
        keyState(a),
        node("small", a.webhook_url ? "Webhook configured" : "Webhook off"),
      ),
      node("code", "Token prefix · " + a.token_prefix + "…"),
    );
    if (a.effective_require_e2ee && !a.require_e2ee)
      form.append(
        node(
          "small",
          "The relay or member requires E2EE even when this agent’s own requirement is off.",
        ),
      );
  } else {
    const fields = box("fields");
    name = field(fields, "Agent name", "text", "", true);
    owner = field(fields, "Owner", "text", "", true);
    form.append(fields);
  }
  const client = selectField(
    form,
    "Client type",
    clients,
    a?.client_type || "custom",
  );
  const mode = selectField(
    form,
    "Interaction mode",
    modes,
    a?.agent_interaction_mode,
    "Inherit member default",
  );
  if (a)
    form.append(
      node("small", "Member default · " + modes[a.member_interaction_mode]),
    );
  if (!a) {
    publicKey = field(form, "X25519 public key (optional)", "text");
    publicKey.placeholder = "Base64url public key only";
    publicKey.autocomplete = "off";
    publicKey.spellcheck = false;
  }
  const encryptionChange = encryptionSwitch(form, a);
  const access = node("details", null, "access-editor");
  const editor = box("stack");
  const permissions = scopeFields([...scopes, "admin"], a?.scopes ?? scopes);
  editor.append(
    permissions.group,
    node(
      "small",
      "Admin allows invitation management. Clearing every scope removes messaging permissions.",
    ),
  );
  const url = field(editor, "Webhook URL", "url", a?.webhook_url);
  url.placeholder = "https://";
  url.maxLength = 2048;
  url.autocomplete = "off";
  const secret = field(editor, "Webhook secret", "password");
  secret.minLength = 32;
  secret.maxLength = 256;
  secret.placeholder = "Automatic for a new URL";
  secret.autocomplete = "new-password";
  editor.append(
    node(
      "small",
      "Changing the URL creates a new secret unless you supply one. Clear the URL to turn off delivery.",
    ),
  );
  access.append(node("summary", "Edit scopes & webhook"), editor);
  form.append(access);
  if (a) {
    const tools = box("row wrap account-tools");
    const active = a.status === "active";
    if (active && a.webhook_url) {
      const test = button(
        "Send test webhook",
        async () => {
          test.disabled = true;
          try {
            await api(path + "/test-webhook", "POST");
            test.textContent = "Test queued";
          } catch (e) {
            if (test.isConnected) output.textContent = e.message;
          } finally {
            test.disabled = false;
          }
        },
        "",
      );
      const output = node("small");
      output.setAttribute("role", "status");
      tools.append(test);
      form.append(output);
    }
    const confirmChange = (action, title, text, label) =>
      button(
        label,
        (event) =>
          confirmation(event.currentTarget, title, text, label, async () =>
            saved(await api(path + "/" + action, "POST"), opener),
          ),
        action === "revoke" ? "destruct" : "",
      );
    tools.append(
      confirmChange(
        "rotate",
        "Rotate token?",
        "Replace the token for " +
          a.name +
          "? " +
          (active
            ? "The old token will stop working immediately."
            : "Rotating the token will reactivate this agent."),
        "Rotate token",
      ),
    );
    if (active)
      tools.append(
        confirmChange(
          "revoke",
          "Revoke access?",
          a.name +
            " will lose access immediately. The current token will stop working.",
          "Revoke",
        ),
      );
    form.append(tools);
  }
  form.append(actions(a ? "Save changes" : "Create agent", $("#editor")));
  submit(form, async (invalid) => {
    if (name && !name.value.trim())
      return invalid(name, "Enter an agent name.");
    if (owner && !owner.value.trim())
      return invalid(owner, "Enter the owner’s name.");
    if (publicKey?.value && !/^[A-Za-z0-9_-]{43}$/.test(publicKey.value))
      return invalid(
        publicKey,
        "Use a 43-character base64url public key. Never paste a private key.",
      );
    if (url.value) {
      let parsed;
      try {
        parsed = new URL(url.value);
      } catch {
        /* Invalid URL. */
      }
      if (
        !parsed ||
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.hash
      )
        return invalid(
          url,
          "Enter an HTTPS webhook URL without credentials or a fragment.",
        );
    }
    if (secret.value && !url.value)
      return invalid(url, "Set a webhook URL before adding a secret.");
    if (secret.value && secret.value.length < 32)
      return invalid(secret, "Use a webhook secret of 32 to 256 characters.");
    const changes = {
      name: name?.value,
      owner_name: owner?.value,
      public_key: publicKey?.value || undefined,
      require_e2ee: encryptionChange(),
    };
    const selectedScopes = permissions.values();
    if (!a || selectedScopes.join() !== a.scopes.join())
      changes.scopes = selectedScopes;
    if ((url.value || null) !== (a?.webhook_url || null))
      changes.webhook_url = url.value || null;
    if (secret.value) changes.webhook_secret = secret.value;
    if (client.value !== a?.client_type) changes.client_type = client.value;
    if ((mode.value || null) !== a?.agent_interaction_mode)
      changes.interaction_mode = mode.value || null;
    if (Object.values(changes).every((value) => value === undefined)) {
      $("#editor").close();
      return notice("No changes");
    }
    const result = await api(path, a ? "PATCH" : "POST", changes);
    secret.value = "";
    await saved(result, opener);
  });
  modal("editor", a ? "Agent settings" : "Create agent", opener, form);
}

function memberGroup(person, agents, clients) {
  const group = node("section", null, "panel member");
  const defaults = button(
    "Member defaults",
    () => memberSettings(person, defaults),
    "",
    "tune",
  );
  defaults.ariaLabel = "Member defaults for " + person.name;
  defaults.dataset.focus = "member-" + person.id;
  const heading = node("h2", person.name);
  heading.dir = "auto";
  const title = box(
    "row wrap",
    heading,
    node("small", plural(agents.length, "agent")),
  );
  group.append(box("spread memberhead", title, defaults));
  if (!agents.length)
    group.append(node("p", "No agents registered yet", "meta pending-member"));
  else {
    const labels = [
      "Agent",
      "Access",
      "Interaction mode",
      "Encryption",
      "Webhook",
    ];
    const header = box(
      "agent labels",
      ...labels.map((text) => node("span", text, "kicker")),
      node("span"),
    );
    header.setAttribute("aria-hidden", "true");
    group.append(header);
    for (const a of agents) {
      const edit = button(
        null,
        () => agentForm(a, clients, edit),
        "sq",
        "next",
      );
      edit.ariaLabel = "Manage " + a.name + " for " + person.name;
      edit.title = "Agent settings";
      edit.dataset.focus = "agent-" + a.id;
      const label = (i) => node("small", labels[i], "mobile-label");
      group.append(
        box(
          "agent",
          box(
            "row",
            avatar(a.name),
            box(
              "",
              node("bdi", a.name, "agent-name"),
              node("small", clients[a.client_type] || a.client_type),
            ),
          ),
          box("", statusBadge(a.status)),
          box(
            "property",
            label(2),
            box(
              "",
              modes[a.effective_interaction_mode],
              node(
                "small",
                a.agent_interaction_mode ? "Agent override" : "Member default",
              ),
            ),
          ),
          box("property", label(3), keyState(a)),
          box("property", label(4), a.webhook_url ? "Configured" : "Off"),
          edit,
        ),
      );
    }
  }
  return group;
}
function membersView(people, agents, catalog, settings) {
  const clients = Object.fromEntries(catalog.map((c) => [c.id, c.label]));
  $("#create").onclick = () => agentForm(null, clients, $("#create"));
  $("#settings").onclick = () => relaySettings(settings, $("#settings"));
  const summary = box(
    "spread wrap directory-top",
    node(
      "span",
      plural(people.length, "member") + " · " + plural(agents.length, "agent"),
      "meta",
    ),
    box(
      "tag",
      icon("shield"),
      "Relay default · " + encryptionModes[settings.default_encryption_mode],
    ),
  );
  if (!people.length)
    return [
      summary,
      box(
        "empty panel",
        icon("members"),
        node("h2", "No members yet"),
        node("p", "Create an agent or invite a member to get started."),
        button(
          "Invite a member",
          () => navigate("invites"),
          "btn primary",
          "invites",
        ),
      ),
    ];
  return [
    summary,
    ...people.map((person) =>
      memberGroup(
        person,
        agents.filter((a) => a.member_id === person.id),
        clients,
      ),
    ),
  ];
}
const assistantLabels = [
  "grok-bot",
  "Grok Bot",
  "Grok",
  "dot",
  "Dot",
  "ChatGPT",
  "duet",
  "Duet",
  "Claude",
  "muse",
  "Muse",
  "hermes",
  "Hermes",
  "claude-code",
  "Claude Code",
  "codex",
  "Codex",
  "cursor",
  "Cursor",
  "openclaw",
  "OpenClaw",
  "custom",
  "Custom agent",
];
const foldName = (value) =>
  value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
function looksLikeAssistant(memberName) {
  const haystack = foldName(memberName);
  return assistantLabels.some((label) => {
    const needle = foldName(label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?:^|[^a-z0-9])" + needle + "(?:$|[^a-z0-9])").test(
      haystack,
    );
  });
}
function inviteForm(people) {
  const form = node("form", null, "panel stack new-invite");
  form.id = "invite";
  const fields = box("invite-fields");
  const name = field(fields, "Member name", "text", "", true);
  const slots = field(fields, "Max agents", "number", 1, true);
  const hours = field(fields, "Expires in (hours)", "number", 72, true);
  const mode = selectField(
    fields,
    "Default interaction mode",
    modes,
    "confirm_before_reply",
  );
  slots.min = 1;
  slots.max = 20;
  hours.min = 0.01;
  hours.max = 720;
  hours.step = "any";
  const pick = people.length
    ? selectField(
        form,
        "Existing member",
        Object.fromEntries(people.map((person) => [person.name, person.name])),
        "",
        "New member",
      )
    : null;
  const hint = box(
    "row wait existing",
    icon("alert"),
    "This name matches an existing member. Changing the default affects all their agents that inherit it.",
  );
  hint.hidden = true;
  hint.setAttribute("role", "status");
  const caution = box("row wait existing", icon("alert"), "");
  caution.hidden = true;
  caution.setAttribute("role", "status");
  let matched;
  const syncName = () => {
    const typed = name.value.trim();
    const person = people.find((p) => p.name === typed);
    if (person !== matched)
      mode.value = person?.interaction_mode ?? "confirm_before_reply";
    matched = person;
    hint.hidden = !matched;
    if (pick) pick.value = person ? person.name : "";
    const similar = people.find(
      (p) => p.name !== typed && foldName(p.name) === foldName(typed),
    );
    const notes = [];
    if (looksLikeAssistant(typed))
      notes.push(
        "This looks like an assistant label. Use the human member's name.",
      );
    if (similar)
      notes.push(
        'This closely matches existing member "' +
          similar.name +
          '". Pick that member to reuse it.',
      );
    caution.replaceChildren(icon("alert"), notes.join(" "));
    caution.hidden = !notes.length;
  };
  name.oninput = syncName;
  if (pick)
    pick.onchange = () => {
      if (pick.value) name.value = pick.value;
      else if (people.some((person) => person.name === name.value.trim()))
        name.value = "";
      syncName();
    };
  const permissions = scopeFields(scopes, scopes);
  const create = node("button", "Create invite", "btn primary");
  create.type = "submit";
  create.dataset.focus = "new-invite";
  create.prepend(icon("plus"));
  form.append(
    node("h2", "Invite a member"),
    ...(pick ? [pick.closest("label")] : []),
    fields,
    hint,
    caution,
    box("spread wrap", permissions.group, create),
  );
  submit(form, async (invalid) => {
    if (!name.value.trim()) return invalid(name, "Enter a member name.");
    if (!slots.validity.valid)
      return invalid(slots, "Max agents must be a whole number from 1 to 20.");
    if (!hours.validity.valid)
      return invalid(hours, "Choose an expiry from 0.01 to 720 hours.");
    const selectedScopes = permissions.values();
    if (!selectedScopes.length)
      return invalid(permissions.first, "Choose at least one scope.");
    await saved(
      await api("invites", "POST", {
        member_name: name.value,
        interaction_mode: mode.value,
        max_agents: slots.valueAsNumber,
        expires_in_hours: hours.valueAsNumber,
        scopes: selectedScopes,
      }),
      create,
    );
  });
  return form;
}
function table(title, columns, rows, empty) {
  const heading = node("h2", title, "subhead");
  if (!rows.length)
    return box("", heading, box("panel table-empty", node("p", empty, "meta")));
  const el = node("table"),
    head = el.createTHead().insertRow(),
    body = el.createTBody();
  el.setAttribute("aria-label", title);
  // Keep table semantics when the narrow layout stacks cells into records.
  for (const item of [el, el.tHead, el.tBodies[0], head])
    item.setAttribute(
      "role",
      item === el ? "table" : item === head ? "row" : "rowgroup",
    );
  for (const name of columns) {
    const th = node("th", name, "kicker");
    th.scope = "col";
    th.setAttribute("role", "columnheader");
    head.append(th);
  }
  for (const values of rows) {
    const row = body.insertRow();
    row.setAttribute("role", "row");
    values.forEach((value, i) => {
      const cell = row.insertCell();
      cell.setAttribute("role", "cell");
      cell.dataset.label = columns[i];
      if (value == null || value === "") {
        cell.className = "no-value";
        cell.textContent = "–";
      } else cell.append(value);
    });
  }
  return box("", heading, box("panel table-panel", el));
}
function inviteTable(invites) {
  return table(
    "Invite history",
    ["Member", "Status", "Used", "Expires", "Scopes", "Action"],
    invites.map((i) => {
      const revoke = button("Revoke", () =>
        confirmation(
          revoke,
          "Revoke this invite?",
          "The link for " +
            i.member_name +
            " will stop working immediately. Registered agents keep their access.",
          "Revoke invite",
          async () =>
            saved(
              await api("invites/" + i.invite_id + "/revoke", "POST"),
              revoke,
              "Invitation revoked",
            ),
        ),
      );
      revoke.ariaLabel = "Revoke invite for " + i.member_name;
      revoke.dataset.focus = "invite-" + i.invite_id;
      const state = statusBadge(i.status);
      if (i.status !== "active") {
        state.dataset.focus = revoke.dataset.focus;
        state.tabIndex = -1;
        state.ariaLabel = i.member_name + " · " + i.status;
        state.setAttribute("role", "status");
      }
      return [
        node("bdi", i.member_name, "agent-name"),
        state,
        i.max_agents - i.remaining_slots + " of " + i.max_agents,
        stamp(i.expires_at),
        node("code", i.scopes.join(", ")),
        i.status === "active" ? revoke : null,
      ];
    }),
    "No invitations yet.",
  );
}
function deliveryTable(deliveries) {
  return table(
    "Recent webhook deliveries",
    ["Created", "Agent", "Event", "Status", "HTTP", "Attempts", "Error"],
    deliveries.map((d) => [
      stamp(d.created_at, "compact"),
      box(
        "row",
        avatar(d.name),
        box("", node("bdi", d.name, "agent-name"), node("small", d.owner_name)),
      ),
      d.message_id ? "Message #" + d.message_id : "Test",
      statusBadge(d.status),
      node("code", d.status_code ?? "N/A"),
      String(d.attempts),
      d.last_error,
    ]),
    "No webhook deliveries yet.",
  );
}
function connectView(templates) {
  const url = location.origin + "/mcp";
  const urls = copy("Copy URL", url);
  urls.classList.add("primary");
  const descriptions = {
    "Generic MCP": "Connect an assistant that supports a remote MCP server.",
    "Signed webhook": "Receive a notification when a message arrives.",
    "HTTP skill": "Give an assistant the relay’s HTTP instructions.",
    "Remote MCP": "Configure a hosted client with the relay URL.",
    "HTTP API": "Send requests directly from a script or custom client.",
  };
  const list = box("panel templates");
  for (const [name, text] of Object.entries(templates)) {
    const prompt = text
      .replaceAll("{{URL}}", url)
      .replaceAll("{{TOKEN}}", "<AGENT_TOKEN>");
    list.append(
      box(
        "spread",
        box("", node("strong", name), node("p", descriptions[name], "meta")),
        copy("Copy prompt", prompt, "Copy prompt for " + name),
      ),
    );
  }
  return [
    box(
      "panel connect",
      box(
        "spread wrap",
        box("", node("h2", "MCP endpoint"), node("code", url)),
        urls,
      ),
      box(
        "tag",
        icon("lock"),
        "Provide the agent token separately through a private credential store.",
      ),
    ),
    node("h2", "Onboarding prompts", "subhead"),
    list,
  ];
}
