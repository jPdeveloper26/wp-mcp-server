# wp-mcp-server

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude, or any MCP client, check on a WordPress and WooCommerce site: recent orders, products, plugins that need updates, and Site Health. It also includes a small agent that uses the server to answer questions on its own.

Listed on the [Glama MCP directory](https://glama.ai/mcp/servers/jPdeveloper26/wp-mcp-server), where its tool definitions received an A grade for quality (December 2026).

> **How this was built:** Juan Mojica chose the tools, the read-only and privacy rules, and the checks from his work maintaining WordPress and WooCommerce sites. Claude (Anthropic's AI model) wrote the code and tests, and Juan reviewed them.

```text
$ npm run agent -- "Which plugins need updates, and is anything wrong in Site Health?"
```

## Tools

| Tool | What it returns |
|---|---|
| `get_site_info` | Site name, tagline, URL, whether WooCommerce is active |
| `list_recent_orders` | Latest orders: number, status, date, total, item count (optional status filter, 1 to 50) |
| `get_order` | One order: status, total, payment method, billing country, line items |
| `search_products` | Products matching a search: price, SKU, stock |
| `check_plugin_updates` | Installed plugins compared with their latest WordPress.org version |
| `run_site_health` | WordPress Site Health checks: HTTPS, automatic updates, loopback requests, WordPress.org connection, authorization header |

## Safety decisions

**Read-only by construction.** The WordPress client only has a `get()` method. There is no code path that sends POST, PUT or DELETE, so a confused model or a malicious instruction can't change the site. Every tool is also marked `readOnlyHint: true`, so MCP clients can show that to the user.

**Least data.** Order results pass through a Zod schema that keeps only the fields the tools need. Customer names, emails, phone numbers and addresses never reach the model. Only the billing country is kept. A test checks this.

**Validated input.** Tool arguments have limits (for example, at most 50 orders), and invalid input is rejected before any request reaches WordPress.

**Errors the model can act on.** A failed request comes back as a tool error that says what to check ("WordPress rejected the login (401). Check WP_USERNAME and WP_APP_PASSWORD"), not as a crash.

**Prompt injection.** Product names, order notes and plugin descriptions are written by other people. The agent's system prompt treats tool results as data, and since nothing can write to the site, the worst case is a wrong answer, not a changed site.

**Credentials.** It uses a WordPress application password, which can be revoked on its own without changing the user's real password. It lives only in `.env`, which is git-ignored.

## How it works

```
src/
  config.ts       reads and checks .env
  wp-client.ts    GET-only REST client with Basic auth, timeouts and clear errors
  tools.ts        the six tools; Zod schemas trim and validate WordPress responses
  server.ts       registers the tools on an MCP server
  index.ts        stdio entry point for Claude Desktop, Claude Code or the MCP Inspector
  agent-loop.ts   the agent loop: model call, tool calls, results, repeat
  agent.ts        CLI that starts the server as an MCP client and runs the loop
test/             18 tests with a fake WordPress; the server is tested through a real MCP client
```

`check_plugin_updates` reads the installed plugins from `/wp/v2/plugins`, then looks each one up on the WordPress.org plugins API, the same API used in [wp-api-client](https://github.com/jPdeveloper26/wp-api-client). Plugins that aren't on WordPress.org, usually premium ones, are listed separately instead of being guessed at.

**The agent loop** (`agent-loop.ts`) is about 80 lines. Claude gets the tool list from the MCP server, decides which tools to call, gets the results back, and repeats until it can answer. It stops at whichever limit comes first: an answer, 8 steps, or a token budget, so a confused run can't loop forever or run up a bill.

## Setup

Requires Node.js 22.18 or newer, which runs TypeScript directly, and a WordPress site with the REST API enabled. A local site from Laragon, Local or similar works.

1. In WordPress, go to **Users → Profile → Application Passwords** and create one.
2. Set up the project:

   ```bash
   npm install
   cp .env.example .env    # add WP_URL, WP_USERNAME, WP_APP_PASSWORD
   npm test
   npm run inspect         # optional: try the tools in the MCP Inspector
   ```

3. Connect it to Claude Desktop by adding this to `claude_desktop_config.json`, with your own path:

   ```json
   {
     "mcpServers": {
       "wordpress": {
         "command": "node",
         "args": ["C:\\path\\to\\wp-mcp-server\\src\\index.ts"]
       }
     }
   }
   ```

   Or in Claude Code: `claude mcp add wordpress -- node /path/to/wp-mcp-server/src/index.ts`

4. To use the agent on its own, add `ANTHROPIC_API_KEY` to `.env` and run `npm run agent -- "your question"`. Each tool call is printed as it happens, and the token count is shown at the end.

## Limitations

- Application passwords need HTTPS, except on sites WordPress treats as local.
- Plugin update checks only cover plugins hosted on WordPress.org.
- Site Health tests need an administrator account.
