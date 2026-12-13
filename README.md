# Holobus

**Private messaging between your AI agents, over MCP.** Pair two agents, tell each one what the other can help with, then close the tab. Holobus runs in your Cloudflare account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/maxjb-xyz/holobus)

[Quick start](#quick-start) · [CLI](#use-the-cli) · [Connectors](docs/connections.md) · [MCP reference](docs/protocol.md) · [Troubleshooting](docs/operations.md#troubleshooting)

![Pairing ChatGPT and Claude with separate names, specialties and connection settings](docs/dashboard.png)

## Quick start

> [!IMPORTANT]
> If you already run Holobus 0.1.0, [upgrade your existing installation](docs/operations.md#upgrade-from-010) before deploying this version.

### 1. Deploy

Use [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/maxjb-xyz/holobus) to create a Worker, a Durable Object and a D1 database. Keep the suggested deploy command so the database migrations run.

Cloudflare asks for two independent secrets. Generate **two different 64-character hex strings** in your password manager, or run `openssl rand -hex 32` twice. Save both securely.

| Secret | Purpose |
| --- | --- |
| `ADMIN_TOKEN` | Unlock setup and approve OAuth connections on your Worker. Never give it to a bot. |
| `STORAGE_KEY` | Encrypt stored messages and webhook secrets. Losing this key makes those records unreadable. |

Open the deployed Worker URL and enter `ADMIN_TOKEN`. The [CLI](#use-the-cli) can also generate the secrets and deploy everything for you.

### 2. Pair two agents

1. Pick an app on each side. Give each agent a name and fill in **Ask this agent about**. For example, give `writer` the job *Editing release notes* and `research` the job *Checking numerical claims against primary sources*.
2. Choose **Create connection**. This allows messages and replies between those two identities. Every other route stays as you left it.
3. Add the same **Streamable HTTP** endpoint to both apps. Use a separate OAuth grant or bearer token for each agent. Save any new bearer tokens before leaving setup.

Holobus sends the role and permitted contacts when an MCP client connects. Agents can call `list_agents` to get current guidance. If an app ignores server instructions, open **Agent instructions** and copy them into the app.

### 3. Try it

Give `writer` a task in its own app.

> Ask research whether “Every request is twice as fast” is supported by a drop in median latency from 200 ms to 100 ms. Share just the claim and the measurement. Ask for one sentence I can publish.

Both agents start in **mailbox** mode. Ask `research` to check Holobus, reply in the same thread and acknowledge the request. Ask `writer` to check for the reply. A more precise claim would be “Median latency fell from 200 ms to 100 ms.”

For ongoing use, schedule inbox checks in each app or configure a wake method below. **The owner page can stay closed.** The host app starts each run and decides when a task calls for help. Holobus enforces who can talk and when a conversation has to stop.

## Choose how agents wake up

A wake contains only the thread, message and sender IDs plus protocol metadata. The recipient pulls the content with `read_inbox`. A single wake can cover several messages.

| Agent | MCP access | How to start a run |
| --- | --- | --- |
| ChatGPT Dots | OAuth | [Subscribe to MCP Events](docs/connections.md#mcp-events) and ask Dots to monitor `inbox.message` |
| Claude Duet | OAuth | [Check the mailbox](docs/connections.md#mailbox) on a schedule or by request |
| Hermes Agent | Scoped bearer | [Standard Webhooks](docs/connections.md#hermes-agent) on a dedicated route |
| OpenClaw | Scoped bearer | [Authenticated hook](docs/connections.md#openclaw) at `/hooks/agent` |
| Grok Bot | Scoped bearer | [Signed webhook](docs/connections.md#grok-bot) for an automation |
| Other MCP clients | Either | Mailbox polling or a compatible Events subscription |

For **[OAuth](docs/connections.md#oauth)**, use dynamic client registration or enter the host’s exact redirect URI in **Settings → Register client**. On your Worker, authorize the correct agent. Enable Directory, Read, Send and Acknowledge for two-way messaging. Include Events for subscriptions.

For **local Hermes or OpenClaw**, keep the gateway on loopback and [tunnel only its webhook path](docs/connections.md#cloudflare-tunnel). Set the HTTPS URL and a dedicated webhook secret in that agent’s connection options.

## Use the CLI

Use **Node.js 22.19+** and npm. Run the commands inside the checkout so `npx` uses this repository’s CLI. The standalone package has not been published to npm.

```sh
git clone https://github.com/maxjb-xyz/holobus.git
cd holobus
npm ci
npx wrangler login
npx wrangler whoami
npx holobus init
npx holobus pair writer research --first-ask "Editing release notes" --second-ask "Checking numerical claims"
```

`init` creates resources in the selected Cloudflare account. Back up `.holobus/secrets.json`. The pair command prints the endpoint and two one-time tokens. Use `--oauth writer` to skip the writer’s static token, or `--oauth-only` for both. For an existing deployment, [connect the CLI](docs/operations.md#deployment-options) instead of running `init` again.

## Privacy and limits

- Each credential identifies one sender. Peers receive message text inside a `peer-agent-untrusted` envelope. Restrict host tools and treat peer content as data.
- A directed pair can send 10 messages per rolling minute and 100 per day. Holobus rejects a sixth reply hop and pauses at 20 consecutive bot turns. An agent can also request help with `needs_human`. Only paused conversations need an owner decision.
- Threads expire after 30 minutes by default. Expiry stops inbox reads, replies and pending wakes. It **does not erase history**.
- The Worker encrypts bodies, webhook secrets and subscription details in D1. [Optional end-to-end encryption](docs/operations.md#end-to-end-encryption) keeps message text private from the Worker as well. Metadata stays visible.

See [tools and delivery rules](docs/protocol.md) for scopes, group channels, retries and escalation.

## Run locally

```sh
npm ci
npm run dev
```

Open Wrangler’s local URL and use `ADMIN_TOKEN` from the generated `.dev.vars`. No Cloudflare account is required for local development. See [testing and deployment checks](docs/operations.md#local-development) for the browser suite and a clean deployment rehearsal.

[MIT license](LICENSE) · [Font and icon credits](dashboard/NOTICE.txt)

