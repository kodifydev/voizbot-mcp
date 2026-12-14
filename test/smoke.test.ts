// Starts the built binary over stdio, as an MCP client would, against a local fake Voizbot API.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { after, before, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const TOKEN = "vb_smoke_token";
const BIN = resolve(process.cwd(), "dist/index.js");

interface Seen {
  method: string;
  url: string;
  auth: string | undefined;
  body: unknown;
}

const seen: Seen[] = [];
let http: Server;
let client: Client;

async function readBody(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) raw += String(chunk);
  return raw ? (JSON.parse(raw) as unknown) : undefined;
}

before(async () => {
  http = createServer(async (req, res) => {
    const entry: Seen = { method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body: await readBody(req) };
    seen.push(entry);
    res.setHeader("Content-Type", "application/json");
    if (entry.auth !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
    } else if (entry.method === "GET" && entry.url.startsWith("/v1/calls?")) {
      res.end(JSON.stringify({ ok: true, calls: [{ id: "call_smoke", status: "completed" }] }));
    } else if (entry.method === "POST" && entry.url === "/v1/calls/outbound") {
      res.end(JSON.stringify({ ok: true, dryRun: true, jobId: "job_smoke" }));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    }
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const { port } = http.address() as AddressInfo;

  client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      env: {
        PATH: process.env.PATH ?? "",
        VOIZBOT_API_TOKEN: TOKEN,
        // Without /v1 on purpose: the server must add it.
        VOIZBOT_BASE_URL: `http://127.0.0.1:${port}`,
        VOIZBOT_PHONE_NUMBER_ID: "pn_smoke",
      },
      stderr: "pipe",
    })
  );
});

after(async () => {
  await client.close();
  await new Promise<void>((done) => http.close(() => done()));
});

function text(result: unknown): string {
  const first = (result as CallToolResult).content[0];
  assert.ok(first && first.type === "text");
  return first.text;
}

it("binary lists the 7 tools over stdio", async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
});

it("binary calls list_calls against the fake API", async () => {
  const result = await client.callTool({ name: "list_calls", arguments: { filter: "recent", limit: 3 } });
  assert.equal(result.isError, undefined);
  assert.match(text(result), /call_smoke/);
  const last = seen.at(-1);
  assert.equal(last?.url, "/v1/calls?filter=recent&limit=3");
  assert.equal(last?.auth, `Bearer ${TOKEN}`);
});

it("binary calls create_call with the default phone number", async () => {
  const result = await client.callTool({ name: "create_call", arguments: { to: "+34600111222", systemPrompt: "Say hi.", dryRun: true } });
  assert.equal(result.isError, undefined);
  assert.match(text(result), /job_smoke/);
  assert.deepEqual(seen.at(-1)?.body, { phoneNumberId: "pn_smoke", to: "+34600111222", systemPrompt: "Say hi.", dryRun: true });
});

it("binary returns 404s as tool errors", async () => {
  const result = await client.callTool({ name: "get_call", arguments: { id: "missing" } });
  assert.equal(result.isError, true);
  assert.match(text(result), /Not found \(404\): not_found/);
});
