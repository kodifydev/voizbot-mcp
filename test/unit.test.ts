import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { VoizbotClient, type FetchFn } from "../src/client.js";
import { DEFAULT_BASE_URL, loadConfig, normalizeBaseUrl, type Config } from "../src/config.js";
import { createServer } from "../src/server.js";

const TOKEN = "vb_secret_token_123";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(status: number, payload: unknown, captured: Captured[] = []): FetchFn {
  return async (input, init) => {
    captured.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return new Response(text, { status, headers: { "Content-Type": "application/json" } });
  };
}

function config(overrides: Partial<Config> = {}): Config {
  return { apiToken: TOKEN, baseUrl: "https://api.example.test/v1", defaultPhoneNumberId: undefined, ...overrides };
}

async function connect(cfg: Config, fetchFn: FetchFn) {
  const server = createServer(cfg, new VoizbotClient(cfg, fetchFn));
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function text(result: unknown): string {
  const first = (result as CallToolResult).content[0];
  assert.ok(first && first.type === "text");
  return first.text;
}

describe("config", () => {
  it("normalizes the base URL with or without /v1", () => {
    assert.equal(normalizeBaseUrl(undefined), DEFAULT_BASE_URL);
    assert.equal(normalizeBaseUrl("  "), DEFAULT_BASE_URL);
    assert.equal(normalizeBaseUrl("https://api.voizbot.com"), "https://api.voizbot.com/v1");
    assert.equal(normalizeBaseUrl("https://api.voizbot.com/"), "https://api.voizbot.com/v1");
    assert.equal(normalizeBaseUrl("https://api.voizbot.com/v1/"), "https://api.voizbot.com/v1");
    assert.equal(normalizeBaseUrl("http://localhost:3000/v1"), "http://localhost:3000/v1");
  });

  it("reads the environment", () => {
    const cfg = loadConfig({ VOIZBOT_API_TOKEN: " t ", VOIZBOT_BASE_URL: "http://x", VOIZBOT_PHONE_NUMBER_ID: "pn_1" });
    assert.deepEqual(cfg, { apiToken: "t", baseUrl: "http://x/v1", defaultPhoneNumberId: "pn_1" });
    assert.equal(loadConfig({}).baseUrl, DEFAULT_BASE_URL);
    assert.equal(loadConfig({ VOIZBOT_API_BASE_URL: "http://cli" }).baseUrl, "http://cli/v1");
  });
});

describe("client", () => {
  it("builds URLs and skips undefined query values", () => {
    const client = new VoizbotClient(config());
    assert.equal(client.buildUrl("/calls", { filter: "recent", limit: 5 }), "https://api.example.test/v1/calls?filter=recent&limit=5");
    assert.equal(client.buildUrl("/calls", { filter: undefined }), "https://api.example.test/v1/calls");
  });

  it("sends the bearer token and a JSON body", async () => {
    const captured: Captured[] = [];
    const client = new VoizbotClient(config(), fakeFetch(200, { ok: true }, captured));
    await client.request("POST", "/calls/outbound", { body: { to: "+34600111222" } });
    assert.equal(captured[0]?.url, "https://api.example.test/v1/calls/outbound");
    assert.equal(captured[0]?.method, "POST");
    assert.equal(captured[0]?.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(captured[0]?.headers["Content-Type"], "application/json");
    assert.deepEqual(captured[0]?.body, { to: "+34600111222" });
  });

  it("does not call the API without a token", async () => {
    const captured: Captured[] = [];
    const client = new VoizbotClient(config({ apiToken: "" }), fakeFetch(200, {}, captured));
    await assert.rejects(client.request("GET", "/calls"), /VOIZBOT_API_TOKEN is not set/);
    assert.equal(captured.length, 0);
  });

  const cases: Array<[number, unknown, RegExp]> = [
    [401, { ok: false, error: "unauthorized" }, /rejected the API token \(401\)/],
    [404, { ok: false, error: "phone_not_found" }, /Not found \(404\): phone_not_found/],
    [400, { ok: false, error: "invalid_payload", details: { fieldErrors: { to: ["Required"] } } }, /Invalid request \(400\): invalid_payload - details: .*Required/],
    [422, { ok: false, error: "no_twilio", message: "Configure your Twilio Account SID" }, /\(422\): no_twilio - Configure your Twilio/],
    [429, "slow down", /Rate limited.*slow down/],
    [500, { ok: false, error: "boom", jobId: "job_1" }, /Voizbot API error \(500\): boom/],
  ];
  for (const [status, payload, pattern] of cases) {
    it(`maps HTTP ${status}`, async () => {
      const client = new VoizbotClient(config(), fakeFetch(status, payload));
      await assert.rejects(client.request("GET", "/calls"), (error: Error) => {
        assert.match(error.message, pattern);
        return true;
      });
    });
  }

  it("never puts the token in error text", async () => {
    const echo = new VoizbotClient(config(), fakeFetch(500, { error: `bad token ${TOKEN}` }));
    await assert.rejects(echo.request("GET", "/calls"), (error: Error) => {
      assert.ok(!error.message.includes(TOKEN));
      assert.match(error.message, /\[redacted\]/);
      return true;
    });
    const down = new VoizbotClient(config(), async () => {
      throw new Error(`connect ECONNREFUSED Bearer ${TOKEN}`);
    });
    await assert.rejects(down.request("GET", "/calls"), (error: Error) => {
      assert.ok(!error.message.includes(TOKEN));
      assert.match(error.message, /Could not reach the Voizbot API/);
      return true;
    });
  });
});

describe("MCP server", () => {
  it("lists the 7 tools with their annotations", async () => {
    const client = await connect(config(), fakeFetch(200, {}));
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["create_call", "get_call", "get_call_transcript", "list_call_templates", "list_calls", "list_function_tools", "list_phone_numbers"]
    );
    for (const tool of tools) {
      if (tool.name === "create_call") {
        assert.equal(tool.annotations?.destructiveHint, false);
        assert.equal(tool.annotations?.openWorldHint, true);
        assert.match(tool.description ?? "", /REAL outbound phone call/);
        assert.deepEqual(tool.inputSchema.required, ["to"]);
      } else {
        assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
      }
    }
  });

  it("maps each read tool to its endpoint", async () => {
    const captured: Captured[] = [];
    const client = await connect(config(), fakeFetch(200, { ok: true }, captured));
    await client.callTool({ name: "list_phone_numbers", arguments: {} });
    await client.callTool({ name: "list_call_templates", arguments: {} });
    await client.callTool({ name: "list_function_tools", arguments: {} });
    await client.callTool({ name: "list_calls", arguments: { filter: "active", limit: 10 } });
    await client.callTool({ name: "get_call", arguments: { id: "call/1" } });
    await client.callTool({ name: "get_call_transcript", arguments: { id: "call_2" } });
    assert.deepEqual(
      captured.map((c) => `${c.method} ${c.url.replace("https://api.example.test/v1", "")}`),
      [
        "GET /phone-numbers",
        "GET /outbound-templates",
        "GET /function-tools",
        "GET /calls?filter=active&limit=10",
        "GET /calls/call%2F1",
        "GET /calls/call_2/transcript",
      ]
    );
  });

  it("create_call uses the default phone number and returns the API body", async () => {
    const captured: Captured[] = [];
    const client = await connect(
      config({ defaultPhoneNumberId: "pn_default" }),
      fakeFetch(200, { ok: true, dryRun: true, jobId: "job_9" }, captured)
    );
    const result = await client.callTool({
      name: "create_call",
      arguments: { to: "+34600111222", templateId: "tpl_1", metadata: { leadId: "l1", score: 3 }, dryRun: true },
    });
    assert.equal(result.isError, undefined);
    assert.match(text(result), /"jobId": "job_9"/);
    assert.deepEqual(captured[0]?.body, {
      phoneNumberId: "pn_default",
      to: "+34600111222",
      templateId: "tpl_1",
      metadata: { leadId: "l1", score: 3 },
      dryRun: true,
    });
  });

  it("create_call without a phone number fails before calling the API", async () => {
    const captured: Captured[] = [];
    const client = await connect(config(), fakeFetch(200, {}, captured));
    const result = await client.callTool({ name: "create_call", arguments: { to: "+34600111222" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /Missing phoneNumberId/);
    assert.equal(captured.length, 0);
  });

  it("list_function_tools hides webhook header values", async () => {
    const client = await connect(
      config(),
      fakeFetch(200, {
        ok: true,
        tools: [{ id: "ft_1", name: "book", webhookHeaders: { "X-Api-Key": "sk_live_abc" } }, { id: "ft_2", webhookHeaders: null }],
        defaults: { functionWebhookUrl: "https://hooks.example.test", functionWebhookHeaders: { Authorization: "Bearer xyz" } },
      })
    );
    const output = text(await client.callTool({ name: "list_function_tools", arguments: {} }));
    assert.ok(!output.includes("sk_live_abc") && !output.includes("Bearer xyz"));
    const parsed = JSON.parse(output) as { tools: Array<{ id: string; webhookHeaders: unknown }> };
    assert.deepEqual(parsed.tools[0]?.webhookHeaders, { "X-Api-Key": "[hidden]" });
    assert.equal(parsed.tools[1]?.webhookHeaders, null);
    assert.match(output, /"Authorization": "\[hidden\]"/);
    assert.match(output, /hooks\.example\.test/);
  });

  it("returns API errors as isError without the token", async () => {
    const client = await connect(config(), fakeFetch(401, { ok: false, error: "unauthorized" }));
    const result = await client.callTool({ name: "list_calls", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(text(result), /VOIZBOT_API_TOKEN/);
    assert.ok(!text(result).includes(TOKEN));
  });
});
