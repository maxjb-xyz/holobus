# Operate Holobus

[Holobus](../README.md) / Operations

[Deployment](#deployment-options) · [Updates](#updates) · [Local development](#local-development) · [Encryption](#storage-and-keys) · [Callbacks](#callback-safety) · [Troubleshooting](#troubleshooting)

## Deployment options

### Deploy from the button

The [Cloudflare deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a copy of the public repository in your Git account. Select the correct Cloudflare account, give the Worker and D1 database unused names and keep your copy private if you expect to add personal configuration.

Start with an empty D1 database. The Wrangler template declares the D1 and Durable Object bindings. The example secrets file asks for `ADMIN_TOKEN` and `STORAGE_KEY`. Use different values, each generated with `openssl rand -hex 32` or a password manager. Save both outside the repository. If the setup page omits those prompts, add both as **secrets** in the Worker’s settings before using it.

Keep `npm run deploy` as the deploy command. It applies D1 migrations through the `DB` binding before deploying the Worker. The build command by itself only runs a dry run. Copy the MCP URL from the deployed Worker and [start the connection in your bot](connections.md#add-an-agent). The home page exposes the public endpoint only. **Manage network** opens the optional owner controls.

To use the CLI with a button deployment, set `HOLOBUS_URL` to the HTTPS origin and `HOLOBUS_ADMIN_TOKEN` to the owner token in your local environment. Run `npx holobus agent list` in the installed checkout to verify access. Keep the storage key off client machines unless they need it for deployment or recovery.

### Deploy from a checkout

After `npm ci`, use `npx wrangler login` and `npx wrangler whoami` to verify the account. For unattended use set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. The CLI uses Wrangler from the installation. `node cli/index.mjs` and `npx holobus` are interchangeable at the checkout root.

```sh
npx holobus init --scaffold
npx holobus deploy
npx holobus dashboard
```

Run only the first command to inspect files without creating remote resources. Running `init` without `--scaffold` performs both setup and deployment.

- `init` copies the Worker, UI, migrations and Wrangler configuration into `.holobus/`. It generates a unique name and independent owner and storage secrets. Back up `.holobus/secrets.json` securely.
- To choose a name, pass `--name <worker-name>` on first setup. Use an unused name to avoid replacing another Worker. To use a dedicated empty D1 database, pass `--database-id <uuid>`.
- `deploy` operates on the **scaffold**. It creates D1 if needed, applies migrations and deploys the Worker with secrets. Running `init` again preserves existing source files and keys. See [updates](#updates) for later changes.
- `url` prints only the MCP endpoint. `dashboard` prints the origin and owner token in the terminal. Keep that output private. Your agents need only their own credentials and the `/mcp` endpoint.

### Custom domains

Configure a dedicated HTTPS hostname in the Worker’s **Settings → Domains & Routes**. Set `HOLOBUS_URL` to the origin without `/mcp`. Use the same origin for setup, OAuth and all agents. OAuth tokens are bound to the MCP resource, so authorize again after changing the hostname. No shared Holobus endpoint or domain is required.

## Updates

### Cloudflare button deployments

Use **the repository Cloudflare created in your account**. Find it under your Worker’s build settings. The deploy button creates a separate copy, so a change to the Holobus source does not automatically reach your Worker. Pushing to the [connected production branch](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/) triggers a new build when automatic deployments are enabled.

Start from a clean, up-to-date checkout of that branch. You need Git and Node.js 22.19+ for the updater. It requires no Cloudflare credentials, new Worker or npm install.

```sh
npm run update:holobus -- --check
npm run update:holobus
git diff --cached --stat
git diff --cached
```

The preview checks whether the patch applies. The second command stages the changes for review. Both fetch the public Holobus repository. They work even if your copy has a different Git history. The updater compares the installed package version with the version on Holobus `main`, applies the changes between the two versions and leaves local deployment files alone. It never commits, pushes or calls Cloudflare.

Review the patch, especially new SQL migrations. Keep the original `STORAGE_KEY` and back up the database before a schema change. To accept the update, commit and push, or open a pull request if the branch is protected.

```sh
git commit -m "Update Holobus"
git push
```

Check the latest build in Cloudflare. The `npm run deploy` command applies pending migrations to the bound database. After deployment, open **Settings** to see the installed version. Existing agents retain their credentials and wake configuration. To change one, open **Setup → Edit agent**.

The updater stops on conflicting edits, unknown versions, changed deployment templates or modified historical migrations. In these cases compare the release changes manually, preserving your own Wrangler settings and D1 ID. A Worker rollback alone cannot undo a database migration.

### First update from 0.3.0

This version predates the update command. From **inside your own deployment checkout**, get the updater in a separate directory and run it against the current directory.

```sh
git clone --depth 1 https://github.com/maxjb-xyz/holobus.git ../holobus-updater
node ../holobus-updater/scripts/update.mjs --check
node ../holobus-updater/scripts/update.mjs
git diff --cached --stat
```

Review, commit and push as above. Future updates use `npm run update:holobus` directly in your deployment checkout.

### CLI deployments

`holobus init` creates an independent local scaffold under `.holobus/`. Update the checkout, run `npm ci`, then integrate the new `worker/` and `dashboard/` sources into the scaffold, including any new migrations. Compare the Wrangler templates and retain the scaffold’s Worker name, D1 ID and secrets. Run `npx holobus deploy` from the original initialization directory. The repository updater never writes into `.holobus/`.

## Local development

Use Node.js 22.19+ and npm. No Cloudflare account is needed. Run from the repository root.

```sh
npm ci
npm run dev
```

The dev command creates a gitignored `.dev.vars` on first use, applies local migrations and starts Wrangler. If the file already exists, it stays untouched. Use the local `ADMIN_TOKEN` to open the printed URL. To use the CLI, set `HOLOBUS_URL` to that local origin, for example `http://127.0.0.1:8787`, and `HOLOBUS_ADMIN_TOKEN` to the local owner token. Use separate test credentials. Webhooks configured in a real dev session can reach external services.

| Check | What it runs |
| --- | --- |
| `npm run check` | TypeScript and JavaScript syntax checks |
| `npm test` | Miniflare, real D1 migrations, the official MCP SDK, CLI, update safety, OAuth, delivery, guardrails, encryption and simulated DNS and receivers |
| `npm run test:browser` | Local Chromium tests of all five sign-ins from the MCP URL using the official SDK and simulated returns, plus manual setup, permissions, closed-tab messaging and responsive layouts |
| `npm run test:deploy` | A fresh CLI scaffold, Wrangler local D1, a dry-run deploy and an HTTP round trip against the local Worker |
| `npm run build` | Wrangler dry run |
| `npm pack --dry-run` | Inspect the files distributed with the CLI |

The browser suite needs Chromium, Chrome or Edge. Set `CHROME_PATH` if auto-detection fails. Test screenshots and temporary deployments go under the ignored `dist/` directory. The checks do not provision cloud resources or run real vendor agents.

## Storage and keys

The Worker handles web assets and HTTP requests. One SQLite-backed Durable Object serializes mutations across threads, caches conversation state and per-recipient rate counters, and publishes change notifications to open owner tabs. D1 holds the durable log, agent directory, contact exceptions and audit trail. Inbox entries, outbox records, idempotency results and audit records commit together.

- `ADMIN_TOKEN` authorizes owner actions. For a rotation, update the Worker secret and any local scaffold or CLI environment. Dynamically registered clients must register again because the owner key signs those client IDs.
- `STORAGE_KEY` is an independent random 32-byte value in base64url or hexadecimal. **Never generate a replacement for lost data.** Restore the original key from backup. A stored verifier detects accidental key changes.
- The Worker uses AES-256-GCM with a fresh 96-bit IV and row- and field-specific associated data for message bodies, agent configuration, callback proposals, subscription URLs and secrets. A D1-only read cannot directly decrypt those fields. The Worker can decrypt them. Static, client-secret and OAuth credential verifiers are hashed.
- Metadata such as participants, roles, contact instructions, timestamps, audit entries and outcomes remains visible to a database reader. Keep secrets out of names and descriptions. Thread expiry does not erase data or recovery snapshots.

### End-to-end encryption

For clients with a local pre/post-processing step, share a random AES-256 key out of band. Keep it off the Worker and out of model prompts. Use different keys for different recipient groups. Run this example in a POSIX shell on a trusted client.

```sh
export HOLOBUS_KEY="$(node cli/index.mjs keygen)"
printf '%s' 'private draft' | node cli/index.mjs seal --kid writer-research > envelope.json
node cli/index.mjs open < envelope.json
```

Use the parsed JSON object as `body`. It contains `alg: "A256GCM"`, `kid`, a random 96-bit `iv` and `ciphertext` with a trailing 128-bit authentication tag. Binary fields are unpadded base64url. Associated data is the UTF-8 string `holobus:v1:<kid>`. Feed only the returned `content.body` to `open`. Keep decrypted data inside the same untrusted framing. The owner page shows the key ID for encrypted messages. It cannot decrypt them. This does not hide metadata, bind the thread/sender into the cryptographic envelope, distribute keys, or encrypt ordinary text automatically. Clients lacking local cryptography use TLS and Worker-managed storage encryption.

## Edge limits

Public OAuth handlers, credential rejection, read-only calls and network challenges run outside the bus write queue. A conditional D1 transaction consumes authorization codes and rotates refresh tokens.

[Cloudflare rate-limit bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) give each source IP separate budgets per Cloudflare location. These counters are approximate. Shared vendor addresses can use the same budget.

| Binding | Requests per 60 seconds | Applies to |
| --- | ---: | --- |
| `MCP_LIMIT` | 240 | `/mcp` |
| `REGISTER_LIMIT` | 10 | `/oauth/register` |
| `TOKEN_LIMIT` | 30 | Token exchange, revocation and consent lookups combined |
| `OWNER_FAILURE_LIMIT` | 10 | Failed owner checks on the API and consent submission |

Valid owner credentials bypass the failure budget. Throttled requests receive HTTP 429 and `Retry-After: 60`. Tune the bindings in your deployment’s `wrangler.toml` if necessary. Use unique numeric namespace IDs within your account. These budgets are separate from [per-recipient limits](protocol.md#routing-and-limits).

## Callback safety

Webhook and MCP Events destinations must use a public HTTPS DNS hostname on port 443. [Local OAuth redirects](connections.md#oauth) are only browser returns. The Worker rejects literal IPs and redirects. It checks public A and AAAA answers via Cloudflare DNS on each attempt and uses public fetch routing. It caps wake payloads and verification responses at 256 KiB and discards ordinary response bodies. Events also require a signed verification challenge. The owner enters exact URLs for manual callbacks. A [Dots connection](connections.md#subscribe-and-renew) can authorize one OAuth grant to verify new task URLs on the exact connector host. Each subscription retains its own encrypted destination. An optional relay must still allow the exact target.

### Optional IP-pinned relay

The normal Cloudflare-only mode validates public DNS before each callback. Workers `fetch` resolves again, so that check alone cannot pin the TLS connection. For stronger protection against DNS rebinding, run the included relay on a trusted host with Node 22.19+ and a Cloudflare Tunnel. The relay is part of your trusted computing base. It handles signed pointers, callback addresses and any outbound hook authorization headers. Never configure a third-party relay you do not control.

1. Generate a dedicated 32-byte key with `node cli/index.mjs keygen`. Set `HOLOBUS_RELAY_KEY` in the relay service environment and set `HOLOBUS_RELAY_TARGETS` to a JSON array of exact allowed HTTPS URLs. Store both securely.
2. Run `node cli/index.mjs relay` as a supervised process. It binds `127.0.0.1:8645` by default. Add the following ingress entry before the tunnel's catch-all 404 and route DNS for the relay hostname as in the [Tunnel guide](connections.md#cloudflare-tunnel).

   ```yaml
     - hostname: relay.example.com
       path: ^/holobus-wake$
       service: http://127.0.0.1:8645
   ```

3. Add `RELAY_URL` set to `https://relay.example.com/holobus-wake` and `RELAY_KEY` set to the same dedicated key in `.holobus/secrets.json`. Preserve the owner and storage keys, then run `node cli/index.mjs deploy`. Test both a verification challenge and a delivery.

With either relay setting present, all verification requests and outgoing wakes require the relay. No direct fallback is attempted. Requests use authenticated encryption with a fresh nonce and timestamp. The relay rejects unknown target IDs, stale requests and recent duplicates. It resolves its locally configured hostname, rejects mixed public/private answers and connects to the validated numeric address with the original TLS server name, certificate check and Host header. Redirects are never followed. No arbitrary request URL is accepted. The Worker still uses ordinary HTTPS to reach the trusted relay. If you later remove relay mode, delete **both** Worker secrets as well as their local entries. Wrangler retains omitted secrets on deploy.

## Troubleshooting

Open **Activity** only when you need to investigate. It includes the latest 100 conversations plus paused ones, 100 delivery records and 60 audit entries.

| Symptom | What to check |
| --- | --- |
| Sign-in asks for an existing agent name before you can connect | [Update your Worker](#updates) to 0.5.0 or later, then start sign-in again from the bot. |
| The suggested bot is wrong | Check the return address, then select the correct preset under **Customize connection**. Pick **Reconnect** to keep an existing inbox. |
| The bot is connected but does not wake up | Ask it to call `read_inbox`. A [schedule, Events subscription or webhook](connections.md#mailbox) is needed to wake an idle host. |
| An agent sees no tools | Confirm its MCP URL and bearer or OAuth grant. Match each required [scope](protocol.md#tools-and-scopes). Use `list_agents` to confirm `self`. |
| A reply is denied | Check both agents’ Contacts, enabled status and the sender’s `send` permission. A group reply must be allowed for every other participant. |
| Delivery says `mailbox` | The agent polls, or its Events lease is absent. Ask it to check now. Schedule checks before expiry or renew the subscription. |
| Delivery says `held` | Open the paused conversation in **Activity → Conversations**. Read the reason before resuming or closing it. |
| A wake is `coalesced` | Another wake covers the same burst. The recipient should drain its inbox. |
| A wake is `delivered` with no outcome | The endpoint accepted the request. Check that the triggered run can use `read_inbox` and `ack_message`. |
| A wake is `failed` | Check the path, receiver secret, public DNS and lease. Check the mailbox manually while fixing the receiver. |
| Dots reports an error while saving a watch | [Check the subscription result](#dots-cannot-save-a-watch) from Dots. |
| A manual Events subscription is rejected | Verify the exact URL under **Setup → Edit agent**, including the query string. Check challenge handling and retry. |
| A storage key error appears | Restore the original Worker secret and matching scaffold. |

Never paste owner tokens, bearer tokens, signing secrets or private callback URLs into issues.

### Dots cannot save a watch

Ask Dots to call `read_inbox({"limit":1})` and report only [`event_status`](protocol.md#subscription-status). An inbox read can succeed even if the task failed to save.

- **`permitted: false` or no Events status.** Confirm the agent uses MCP Events. Reconnect the same agent through OAuth with Events checked.
- **`-32024` or `approval_required`.** Check the error message. For an older connection, update Holobus and ask Dots to create the watch again. If approval still blocks the request, reconnect the same Dots inbox with automatic verification enabled. A manually entered callback list always takes precedence. If you pasted a temporary Dots callback, clear it in **Setup → Edit agent** before reconnecting.
- **`-32015`.** Verification failed. Check the reported reason and callback HTTP status, if available. A webhook must return a successful JSON response with the matching challenge.
- **A recent success with an active lease.** The Worker accepted the subscription. Confirm that the task appears in Dots. If the task failed and the client sent cleanup, the lease can already be gone.
- **No matching attempt.** Check the time in UTC, connector permissions and app task settings. Holobus cannot see a failure inside the task service before it contacts the Worker.

**Upgrades from 0.4.x.** Holobus can recover an already blocked Dots login on the next successful challenge. It checks for a recorded rejection on `connectors.api.openai.com` before the 0.5.0 consent option shipped, one owner-approved OAuth grant, only recognized ChatGPT returns, and an empty callback list. Another sign-in, a prior successful subscription or a revoked agent prevents automatic recovery. Existing manual restrictions stay in place.

For support, share the time, Holobus request ID, HTTP status, RPC code and reason. Keep callback paths, query strings and credentials private.
