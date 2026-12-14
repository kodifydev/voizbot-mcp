# voizbot-mcp

MCP server for [Voizbot](https://voizbot.com). It lets an MCP client (Claude Desktop, Claude Code, Cursor, Windsurf, ...) place outbound AI phone calls and read call status and transcripts through the Voizbot public API.

It runs over stdio and needs Node 20 or later. Nothing is published to npm: `npx` runs it straight from this repo.

## Tools

| Tool | API endpoint | What it does |
| --- | --- | --- |
| `list_phone_numbers` | `GET /v1/phone-numbers` | Numbers you can call from (`phoneNumberId`). |
| `list_call_templates` | `GET /v1/outbound-templates` | Outbound templates (`templateId`). |
| `list_function_tools` | `GET /v1/function-tools` | Webhook tools the voice agent can call. Header values are hidden. |
| `list_calls` | `GET /v1/calls` | Calls, newest first. `filter`: `all`, `active` or `recent`; `limit`: 1-200. |
| `get_call` | `GET /v1/calls/{id}` | One call with status, transcript, recording and metadata. |
| `get_call_transcript` | `GET /v1/calls/{id}/transcript` | The transcript of one call. |
| `create_call` | `POST /v1/calls/outbound` | Places a real phone call (costs money). |

All tools except `create_call` are read-only.

`create_call` takes `to` (E.164) plus any of `phoneNumberId`, `templateId`, `systemPrompt`, `extraSystemPrompt`, `metadata`, `functionToolIds`, `extraFunctionToolIds`, `knowledgeBaseIds`, `customTools`, `voiceProvider`, `model`, `voiceModel`, `openingMode`, `vadMode`, `openingDtmf`, `backendContext`, `webSearch` and `dryRun`. With `dryRun: true` the call record is created but nothing is dialed. The response has a `jobId`: pass it as `id` to `get_call` and `get_call_transcript`.

API errors come back as tool errors (`isError`) with the status and the API's error code, e.g. `Not found (404): phone_not_found`. The token never appears in them.

## Configuration

| Variable | Required | Notes |
| --- | --- | --- |
| `VOIZBOT_API_TOKEN` | yes | API token from Settings in Voizbot. |
| `VOIZBOT_PHONE_NUMBER_ID` | no | Phone number id `create_call` uses when none is passed. |
| `VOIZBOT_BASE_URL` | no | Defaults to `https://api.voizbot.com/v1`; with or without `/v1`. |

### Claude Desktop

Add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "voizbot": {
      "command": "npx",
      "args": ["-y", "--allow-git=all", "github:kodifydev/voizbot-mcp"],
      "env": {
        "VOIZBOT_API_TOKEN": "vb_...",
        "VOIZBOT_PHONE_NUMBER_ID": "pn_..."
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add voizbot -e VOIZBOT_API_TOKEN=vb_... -- npx -y --allow-git=all github:kodifydev/voizbot-mcp
```

Add `-e VOIZBOT_PHONE_NUMBER_ID=pn_...` to set a default number.

### Cursor

Same `mcpServers` block as Claude Desktop, in `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).

### Docker

```bash
docker build -t voizbot-mcp .
docker run -i --rm -e VOIZBOT_API_TOKEN=vb_... voizbot-mcp
```

## Development

```bash
npm install
npm test        # builds, then runs unit tests and a stdio smoke test against a fake API
```

`--allow-git=all` is there because npm 12 refuses git installs by default (`EALLOWGIT`). Older npm versions ignore it.

`dist/` is committed on purpose so `npx -y --allow-git=all github:kodifydev/voizbot-mcp` works without a build step on the user's machine. Run `npm run build` and commit `dist/` with every source change.

API docs: https://voizbot.com/docs

## License

MIT
