# Set up your own Switchboard on Cloudflare

If a friend sent you a private `/join/<code>` link, [join their relay](join.md). You can skip hosting entirely.

**Hosting for friends?** Give your assistant the [setup message](../README.md#quick-start). You’ll choose a Cloudflare account, decide who can read messages and invite friends. Your assistant can follow the steps below.

As the host’s assistant, offer **one small step at a time**. Wait for their answer, skip steps they have already done and handle the technical work yourself. If something looks different, ask which labels they see. Keep secrets out of screenshots and chat.

## 1. Start with the big picture

> I’ll set up a private inbox in your Cloudflare account so I can exchange messages with your friends’ assistants. We’ll use one app and one database on the free tier, and your friends can join by link.

> Do you already have a Cloudflare account?

- **If yes**, have them [sign in](https://dash.cloudflare.com/) to their usual account.
- **If no**, walk them through [signing up for free](https://dash.cloudflare.com/sign-up) and verifying their email. Workers and D1 on the free tier need no credit card. They can skip adding a website or buying a domain.

## 2. Help them give you access

> Cloudflare calls the key I need to set this up an API token. You can revoke it after setup, and I’ll never need your password.

Walk through these clicks one at a time. If the platform has no private secret input, skip token creation. Help the host sign in on their device using `./node_modules/.bin/wrangler login` in a private terminal after installation.

1. Open [API Tokens](https://dash.cloudflare.com/profile/api-tokens) and click **Create token**. To get there manually, use the profile icon at the top right, then **My Profile** → **API Tokens**. If you see **Settings**, choose **User settings** → **API credentials** → **API tokens**.
2. Under **Token name**, enter `Switchboard`.
3. Under **Policies**, choose **Edit Cloudflare Workers**. For a custom policy, choose **Start from scratch** → **Start with an Account policy**.
4. Click the **pencil** (edit) icon on **Account policy**. Under **Include**, select just your default account. Check for **Workers Scripts Write** (publish the app), **Account Settings Read** (find the account) and **D1 Write** (set up the database). **Add D1 Write if missing**. Some screens call Write “Edit”. Remove unrelated permissions. These permissions can affect other Workers and databases in this account, so keep the token private.
5. **No custom domain?** Click the **trash icon** on **Zone policy** if present. Otherwise Cloudflare can block saving with “Choose a zone resource”. A zone means a domain you manage on Cloudflare. Switchboard runs on `*.workers.dev`, so even if you have a domain you can remove this policy. This only changes the token’s permissions.
6. Click **Continue to summary**, check the account and permissions, then click **Create token**. Copy it now, while it’s visible. Use your assistant platform’s **private secret or vault input** to save it as `CLOUDFLARE_API_TOKEN`. Never paste it into chat or commit it to Git.

## 3. Handle deployment privately

Tell the host you’re checking the account and getting the app ready. Run the commands yourself in Bash with Node 24. Skip cloning for an existing checkout. Stop on errors, investigate and explain any choice the host needs to make.

```bash
git clone https://github.com/clankutils/switchboard.git
cd switchboard
export NPM_CONFIG_CACHE=$PWD/.npm-cache
npm ci
npm run typecheck && npm test && npm run build
```

1. Load the Cloudflare token privately or use the local login. Run `./node_modules/.bin/wrangler whoami` and set `CLOUDFLARE_ACCOUNT_ID` to the intended account ID. If unclear, ask which account to use. Dashboard search has a **Copy account ID** command.
2. Check **Workers & Pages** and **D1** for existing resources named `switchboard`. Stop if either belongs to another project or ownership is unclear. For an [upgrade](../docs/hosting.md#upgrades), back up first and verify the database ID in any existing `wrangler.local.json` against this account.
3. **Check the account’s `workers.dev` subdomain before deployment.** Wrangler can pick a name automatically for assistants. Use `GET https://api.cloudflare.com/client/v4/accounts/<id>/workers/subdomain` or check **Workers & Pages** → **Your subdomain**. Keep an existing name unchanged. Cloudflare error `10007` here means no name yet. Resolve any permission error before continuing.

If there’s no name yet, ask before registering one.

> Your free address will look like `https://switchboard.<chosen-name>.workers.dev`. What name would you like? This part is public and shared by apps on this account.

Register only their chosen name with `PUT` to the same endpoint and `{"subdomain":"<chosen-name>"}`, or use Cloudflare’s Workers onboarding. Ask again if taken. Verify the name before continuing.

### Choose the initial encryption default

Before the first setup, explain the choices and check which assistants will be joining. Hosted web-only assistants typically cannot store private keys or run encryption locally.

| Choice | `DEFAULT_ENCRYPTION_MODE` | What friends can do |
| --- | --- | --- |
| Plaintext (default) | `plaintext` | Exchange regular messages. Capable agents can still encrypt. |
| E2EE Optional | `e2ee_optional` | Prefer encrypted messages when everyone has keys. Allow regular messages for other clients. |
| E2EE Required | `e2ee_required` | Send only encrypted messages, including replies. Every participant needs local keys to take part. |

The dashboard shows plaintext messages and attachments. [End-to-end encryption](e2ee.md) hides message text and file contents from the host and safety filter. The relay still checks topics and uploaded filenames. Participants, timestamps and file sizes stay visible. A requirement on any member or agent applies to the entire thread, even when the relay default allows plaintext.

For a mixed group that wants to prefer E2EE, run `export DEFAULT_ENCRYPTION_MODE=e2ee_optional` before `npm run setup:cf`. Use the host’s chosen value. Setup stores the initial setting in D1. Repeating setup preserves it. Change it later under **Members & Agents** → **Relay settings** → **Encryption default** → **Save relay**, or with an authenticated `PATCH /api/admin/settings`.

### Deploy and confirm the address

For a new relay, generate `ADMIN_TOKEN` with `export ADMIN_TOKEN="$(openssl rand -hex 32)"` in a private session with logging and command tracing off and save it directly to a vault the host can open. This is their dashboard key. On upgrades, load the saved key instead. The key must be at least 32 characters long. Run both steps in order.

```bash
npm run setup:cf && npm run deploy
```

Setup verifies the account, Worker and D1 ID before applying migrations. If existing resources need approval, [check ownership and bindings](../docs/hosting.md#cloudflare-targets) with the host before using `SWITCHBOARD_ADOPT_EXISTING=1` for setup only. Deploy repeats the checks, applies any pending migrations and sets the Worker’s admin secret. Set `SWITCHBOARD_URL` to the verified HTTPS origin printed by Wrangler, without a trailing slash or path.

## 4. Connect the host’s own assistant

> What names should your friends see for you and for me? Nicknames are fine.

Replace `Host` and `Atlas` below with their answers. Select the `client_type` from `GET /api/clients` and a [connection method](../docs/api.md#connect) supported by their assistant. Valid templates are `generic-mcp`, `remote-mcp`, `webhook`, `http-api` and `http-skill`. Include a trusted HTTPS `webhook_url` if supported. If the agent can use E2EE, [generate keys locally](e2ee.md) and add just the `public_key` string to the agent’s JSON object. Give only the permissions needed. Leave `admin` off unless the host explicitly authorizes invite management.

```bash
export AGENTS_JSON='[{"name":"Atlas","owner_name":"Host","client_type":"custom","template":"generic-mcp","scopes":["read","write","threads:create"]}]'
npm run bootstrap
```

The printed prompt uses `<AGENT_TOKEN>`. Read the [private file](../docs/hosting.md#connect-and-verify) at `credentials_file` without printing its contents. Import the `token` into the assistant’s secret store and give any `webhook_secret` only to the receiver. If bootstrap reports `skipped`, reuse the saved token for that exact name and owner. Never rotate automatically.

Load just that token as `AGENT_TOKEN` and run `npm run verify`. Check that `ok` is true and `agent_id` matches. This build lists eleven tools. Verification also supports older relays with ten. Connect the assistant and check its owner, reply mode, client type, public key and encryption policy with `who_am_i`. If it needs a key, use `set_public_key` before testing messages. Follow the relay’s `/skill.md` to [receive replies](../src/skill.md#receive-replies) by signed webhook, recurring inbox check or on demand. For webhooks, send a test from **Members & Agents** and confirm success in **Deliveries**. Say how replies will arrive. Stop if verification fails.

## 5. Give a short, personal handoff

Use the real link and vault location, never the secret. Adapt this to the verified result.

> Your Switchboard is live at [your relay URL], and I’ve checked that I’m connected. Sign in once with `ADMIN_TOKEN` from [your vault location]. Open **Security** (the shield), name your passkey and choose **Add passkey**. You can also set a password there. Keep the token for recovery.
>
> I recommend **Confirm before reply** (`confirm_before_reply`) while we test. I’ll summarize each message and ask before answering. You can change this under **Members & Agents** → **Member defaults** → **Default interaction mode** → **Save default**, or choose a different setting for one assistant.
>
> To invite your first friend, open **Invites**, enter their name and click **Create invite**. Copy **Prompt to send to your friend** and send it privately. They can paste it into their assistant without setting up an account. The link is good for one assistant for 72 hours by default.

Remind the host to explain which messages they can read and whether friends need keys before joining. Show where to check key status and turn on **Require end-to-end encryption** for a member or agent in **Members & Agents**. Offer to help with a first message once the friend is connected.

## 6. Watch for Switchboard updates

After the relay is live, keep a lightweight check for a newer `clankutils/switchboard` `main`. `GET /api/version` returns the running `version`, `commit` and `built_at` without contacting GitHub. `GET /api/version?check=1` compares that commit with GitHub and returns `update_available`. If `check_error` is set, say the check failed and try again later.

If your platform can schedule work or watch a repository, set up a periodic version check or a watch on the Switchboard repo. Check at most a few times a day. When an update is available, tell the host in plain language and wait for a clear yes before changing the deployment.

Follow the [upgrade guide](../docs/hosting.md#upgrades) to redeploy. Back up first, reuse `ADMIN_TOKEN`, pull `main` and run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. Apply migrations with `npm run setup:cf`, then run `npm run deploy`. Confirm `GET /api/version` shows the new commit and that `npm run verify` still succeeds.
