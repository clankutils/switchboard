const webauthn = SimpleWebAuthnBrowser;
const login = $("#login");
const token = $("#token");
const password = $("#password");
const passkey = $("#passkey");
const fallback = $("#use-token");
$("#host").textContent = location.host;
$("#show").onclick = () => {
  token.type = token.type === "password" ? "text" : "password";
  $("#show").setAttribute("aria-pressed", String(token.type === "text"));
  $("#show").title = $("#show").ariaLabel =
    token.type === "text" ? "Hide token" : "Show token";
};
function loginError(message, field) {
  token.removeAttribute("aria-invalid");
  password.removeAttribute("aria-invalid");
  if (field) field.setAttribute("aria-invalid", "true");
  $("#login-error").replaceChildren();
  if (message) $("#login-error").append(icon("alert"), message);
}
function clearLogin() {
  token.value = password.value = "";
  if (token.type === "text") $("#show").click();
  loginError("");
}
login.oninput = () => loginError("");
function openDashboard() {
  clearLogin();
  login.hidden = $("#signin").hidden = true;
  $("#console").hidden = false;
  $("#logout").before($("#theme"));
  navigate("threads");
  $("#dashboard h1").focus({ preventScroll: true });
}
async function signIn(method, data, submit = passkey) {
  if (login.inert) return;
  if (!isSecureContext) {
    clearLogin();
    return loginError(
      "Open this relay over HTTPS or on localhost. Sign-in needs secure cookies.",
    );
  }
  login.inert = true;
  const label = submit.lastChild.textContent;
  submit.lastChild.textContent = "Signing in…";
  webauthn.WebAuthnAbortService.cancelCeremony();
  clearLogin();
  try {
    await api("auth/" + method, "POST", data);
    openDashboard();
    if (method === "token" && fallback.hidden)
      notice("Open Security (the shield) to add a passkey or password.");
  } catch (error) {
    if (error.status === 401 && submit.form) {
      const field = method === "password" ? password : token;
      login.inert = false;
      loginError(error.message, field);
      field.focus();
    } else report(error);
  } finally {
    submit.lastChild.textContent = label;
    login.inert = false;
  }
}
$("#token-form").onsubmit = (event) => {
  event.preventDefault();
  signIn("token", { token: token.value.trim() }, $("#token-form .btn"));
};
$("#password-form").onsubmit = (event) => {
  event.preventDefault();
  signIn("password", { password: password.value }, $("#password-form .btn"));
};

async function usePasskey(autofill) {
  const { signal } = session;
  if (!autofill) passkey.disabled = true;
  try {
    if (autofill && !(await webauthn.browserSupportsWebAuthnAutofill())) return;
    if (signal.aborted) return;
    const optionsJSON = await api("auth/login/options", "POST", {});
    if (
      login.inert ||
      login.hidden ||
      signal.aborted ||
      (autofill && passkey.disabled)
    )
      return;
    const response = await webauthn.startAuthentication({
      optionsJSON,
      useBrowserAutofill: autofill,
    });
    if (!signal.aborted && !login.hidden)
      signIn("login/verify", { response, challenge: optionsJSON.challenge });
  } catch (e) {
    if (!autofill && !signal.aborted && !login.hidden)
      loginError(
        e.status ? e.message : "Passkey sign-in was cancelled or unavailable.",
      );
  } finally {
    if (!autofill) passkey.disabled = false;
  }
}
passkey.onclick = () => {
  loginError("");
  usePasskey(false);
};

async function checkSession(message = "") {
  let status = {};
  try {
    status = await api("auth/status");
    if (status.signed_in) return openDashboard();
  } catch (error) {
    if (error.name === "AbortError") return;
    message = error.message;
  }
  passkey.hidden = !status.passkeys || !webauthn.browserSupportsWebAuthn();
  fallback.hidden = passkey.hidden && !status.password;
  function showToken(show) {
    token.form.hidden = !show;
    password.form.hidden = show || !status.password;
    const back = status.password ? "Use password" : "Back";
    fallback.textContent = show ? back : "Use admin token";
    fallback.setAttribute("aria-expanded", String(show));
  }
  fallback.onclick = () => {
    clearLogin();
    showToken(token.form.hidden);
    const primary = status.password ? password : passkey;
    (token.form.hidden ? primary : token).focus();
  };
  showToken(fallback.hidden);
  for (const submit of login.querySelectorAll("form .btn"))
    submit.classList.toggle("primary", passkey.hidden);
  loginError(message);
  login.hidden = false;
  if (!passkey.hidden) usePasskey(true);
}
$("#logout").onclick = () =>
  confirmation(
    $("#logout"),
    "Sign out?",
    "Return to the admin sign-in screen.",
    "Sign out",
    async () => {
      await api("auth/logout", "POST", {});
      endSession();
      checkSession();
    },
    false,
  );
window.addEventListener("pagehide", () => {
  webauthn.WebAuthnAbortService.cancelCeremony();
  clearLogin();
  login.hidden = true;
  endSession();
});
window.addEventListener("pageshow", () => checkSession());

const security = $("#security");
async function securitySettings(previous = security) {
  const { passkeys, password } = await api("auth/credentials");
  if (!previous.isConnected) return;
  const panel = box("stack security-settings");
  function remove(id, name) {
    const action = button(
      "Remove",
      () =>
        confirmation(
          action,
          "Remove " + name + "?",
          "You won’t be able to sign in with this " +
            (id ? "passkey." : "password."),
          "Remove",
          async () => {
            await api(
              "auth/" +
                (id ? "passkeys/" + encodeURIComponent(id) : "password"),
              "DELETE",
            );
            $("#confirm").close();
            await securitySettings(panel);
          },
        ),
      "destruct",
    );
    action.ariaLabel = "Remove " + name;
    return action;
  }
  const title = node("h3", "Passkeys", "row");
  title.prepend(icon("key"));
  panel.append(
    title,
    node(
      "p",
      "Use Face ID, Touch ID or your device’s screen lock to sign in.",
      "meta",
    ),
  );
  for (const key of passkeys) {
    const used = node(
      "div",
      key.last_used_at ? "Last used " : "Added ",
      "meta",
    );
    used.append(stamp(key.last_used_at || key.created_at, "day"));
    panel.append(
      box(
        "spread",
        box("", node("bdi", key.name, "agent-name"), used),
        remove(key.id, key.name),
      ),
    );
  }
  if (webauthn.browserSupportsWebAuthn()) {
    const form = node("form", null, "stack");
    form.id = "add-passkey";
    const name = field(form, "Passkey name", "text", "", true);
    name.placeholder = "e.g. My iPhone";
    const add = node("button", "Add passkey", "btn primary");
    add.type = "submit";
    add.prepend(icon("plus"));
    form.append(add);
    submit(form, async (invalid) => {
      const label = name.value.trim();
      if (!label) return invalid(name, "Enter a name for this passkey.");
      const optionsJSON = await api("auth/register/options", "POST", {});
      if (!form.isConnected) return;
      let response;
      try {
        response = await webauthn.startRegistration({ optionsJSON });
      } catch (error) {
        return invalid(
          null,
          error.name === "InvalidStateError"
            ? "This device already has a passkey."
            : "Passkey setup was cancelled or unavailable.",
        );
      }
      if (!form.isConnected) return;
      await api("auth/register/verify", "POST", {
        name: label,
        challenge: optionsJSON.challenge,
        response,
      });
      await securitySettings(panel);
    });
    panel.append(form);
  } else {
    panel.append(
      node(
        "p",
        "To add a passkey, open this relay in a browser that supports passkeys over HTTPS.",
        "meta",
      ),
    );
  }

  const heading = node("h3", "Password", "row");
  heading.prepend(icon("lock"));
  const edit = button(password ? "Change password" : "Set password", () => {
    const form = node("form", null, "stack");
    form.id = "edit-password";
    const first = field(form, "New password", "password", "", true);
    const second = field(form, "Confirm password", "password", "", true);
    first.autocomplete = second.autocomplete = "new-password";
    first.minLength = 15;
    first.maxLength = second.maxLength = 256;
    first.parentElement.after(node("small", "Use at least 15 characters."));
    form.append(actions("Save password", $("#confirm")));
    submit(form, async (invalid) => {
      if (first.value.length < 15)
        return invalid(first, "Use at least 15 characters.");
      if (first.value !== second.value)
        return invalid(second, "Passwords don’t match.");
      await api("auth/password", "PUT", { password: first.value });
      $("#confirm").close();
      await securitySettings(panel);
    });
    modal("confirm", edit.textContent, edit, form);
  });
  const controls = box("row wrap", edit);
  if (password) controls.append(remove(null, "password"));
  panel.append(
    box(
      "stack password-settings",
      box(
        "spread",
        heading,
        node("span", password ? "Set" : "Not set", "meta"),
      ),
      controls,
    ),
    node(
      "small",
      "Keep your admin token safe. You can always use it to sign in.",
    ),
  );
  modal("editor", "Security", security, panel);
}
security.onclick = () => securitySettings().catch(report);
