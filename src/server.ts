import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { VoizbotClient, VoizbotError } from "./client.js";
import type { Config } from "./config.js";

export const SERVER_NAME = "voizbot";
export const SERVER_VERSION = "0.1.0";

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function run(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await action());
  } catch (error) {
    if (error instanceof VoizbotError) return fail(error.message);
    // Anything else is a bug here, not an API answer; keep the message but never the request.
    return fail(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function maskHeaders(headers: unknown): unknown {
  if (!isRecord(headers)) return headers;
  return Object.fromEntries(Object.keys(headers).map((name) => [name, "[hidden]"]));
}

/** The API returns webhook headers decrypted (often third-party API keys); keep their values out of the model's context. */
export function hideWebhookHeaders(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const result: Record<string, unknown> = { ...payload };
  if (Array.isArray(payload.tools)) {
    result.tools = payload.tools.map((tool: unknown) =>
      isRecord(tool) ? { ...tool, webhookHeaders: maskHeaders(tool.webhookHeaders) } : tool
    );
  }
  if (isRecord(payload.defaults)) {
    result.defaults = { ...payload.defaults, functionWebhookHeaders: maskHeaders(payload.defaults.functionWebhookHeaders) };
  }
  return result;
}

const callId = z.string().min(1).describe("Call id: the jobId returned by create_call or the id from list_calls.");

const customToolSchema = z.object({
  name: z.string().trim().min(1).max(64).describe("Function name the voice agent sees."),
  description: z.string().trim().min(1).max(500).describe("When the voice agent should call it."),
  parametersJsonSchema: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe("JSON Schema of the arguments."),
  webhookUrl: z.string().url().max(2048).describe("Public HTTPS URL Voizbot POSTs the arguments to."),
  webhookHeaders: z.record(z.string(), z.string()).nullable().optional(),
  webhookTimeoutMs: z.number().int().min(500).max(15000).optional(),
});

const createCallShape = {
  to: z.string().min(8).describe("Number to call, in E.164 format, e.g. +34600111222."),
  phoneNumberId: z
    .string()
    .min(1)
    .optional()
    .describe("Voizbot phone number id to call from (see list_phone_numbers). Defaults to VOIZBOT_PHONE_NUMBER_ID."),
  templateId: z.string().min(1).optional().describe("Outbound template id (see list_call_templates)."),
  systemPrompt: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Instructions for the voice agent: who it is, the goal, context, limits and when to hang up."),
  extraSystemPrompt: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Extra instructions appended after the template and systemPrompt."),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("Flat key/value data stored with the call and sent to your webhooks."),
  functionToolIds: z.array(z.string().min(1)).max(100).optional().describe("Function tool ids to attach (see list_function_tools)."),
  extraFunctionToolIds: z
    .array(z.string().min(1))
    .max(100)
    .optional()
    .describe("More function tool ids, added to the template's tools."),
  knowledgeBaseIds: z.array(z.string().min(1)).max(50).optional().describe("Knowledge base ids, added to the template's."),
  customTools: z.array(customToolSchema).optional().describe("Inline webhook tools for this call only."),
  voiceProvider: z.enum(["google", "openai"]).optional().describe("Voice AI provider. Defaults to the template's, else google."),
  model: z.string().trim().min(1).max(120).optional().describe("Voice AI model, e.g. gemini-3.8-live or gpt-live-1."),
  voiceModel: z.string().trim().max(100).optional().describe("Voice timbre (not the AI model), e.g. alnilam or marin."),
  openingMode: z
    .enum(["speak_first", "listen_first"])
    .optional()
    .describe("speak_first greets on pickup; listen_first waits for the other side."),
  vadMode: z.enum(["manual", "automatic"]).optional().describe("Turn detection for Google voices."),
  openingDtmf: z
    .object({
      digits: z.string().min(1).describe("Phone keys 0-9, *, #, A-D; w pauses."),
      delayMs: z.number().int().min(0).max(30_000),
      postDelayMs: z.number().int().min(0).max(30_000).optional(),
    })
    .optional()
    .describe("Keys pressed after pickup, before the AI speaks, e.g. to get through a menu."),
  backendContext: z
    .string()
    .trim()
    .min(1)
    .max(32_000)
    .optional()
    .describe("Reference context for the GPT-Live backend model only."),
  webSearch: z.boolean().optional().describe("Let the GPT-Live backend model search the web."),
  dryRun: z
    .boolean()
    .optional()
    .describe("Validate and create the call record without dialing. Nothing is charged."),
};

export function createServer(config: Config, client = new VoizbotClient(config)): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "list_phone_numbers",
    {
      title: "List phone numbers",
      description:
        "List the Voizbot phone numbers this organization can call from. Use the id as phoneNumberId in create_call.",
      annotations: READ_ONLY,
    },
    () => run(() => client.request("GET", "/phone-numbers"))
  );

  server.registerTool(
    "list_call_templates",
    {
      title: "List call templates",
      description:
        "List the outbound call templates (saved prompt, voice and tools). Use the id as templateId in create_call.",
      annotations: READ_ONLY,
    },
    () => run(() => client.request("GET", "/outbound-templates"))
  );

  server.registerTool(
    "list_function_tools",
    {
      title: "List function tools",
      description:
        "List the function tools (webhooks the voice agent can call mid-call). Use the ids in functionToolIds or extraFunctionToolIds in create_call.",
      annotations: READ_ONLY,
    },
    () => run(async () => hideWebhookHeaders(await client.request("GET", "/function-tools")))
  );

  server.registerTool(
    "list_calls",
    {
      title: "List calls",
      description:
        "List the organization's calls, newest first, with status, numbers, duration and whether a transcript exists.",
      inputSchema: {
        filter: z
          .enum(["all", "active", "recent"])
          .optional()
          .describe("active: queued, ringing or in progress. recent: finished calls. Default all."),
        limit: z.number().int().min(1).max(200).optional().describe("How many calls to return (1-200). Default 100."),
      },
      annotations: READ_ONLY,
    },
    ({ filter, limit }) => run(() => client.request("GET", "/calls", { query: { filter, limit } }))
  );

  server.registerTool(
    "get_call",
    {
      title: "Get call",
      description:
        "Get one call: status, numbers, duration, transcript, recording, metadata and events. Final statuses: completed, busy, no-answer, failed, canceled, dry-run. Poll every 45-60 seconds while a call is active.",
      inputSchema: { id: callId },
      annotations: READ_ONLY,
    },
    ({ id }) => run(() => client.request("GET", `/calls/${encodeURIComponent(id)}`))
  );

  server.registerTool(
    "get_call_transcript",
    {
      title: "Get call transcript",
      description: "Get the transcript of one call, with its status and recording info.",
      inputSchema: { id: callId },
      annotations: READ_ONLY,
    },
    ({ id }) => run(() => client.request("GET", `/calls/${encodeURIComponent(id)}/transcript`))
  );

  server.registerTool(
    "create_call",
    {
      title: "Create phone call",
      description:
        "Place a REAL outbound phone call with a Voizbot voice agent. It dials the number and costs money (telephony and AI minutes). Only call when the user explicitly asked for this call and the number, the goal and the instructions are clear; otherwise ask first. Pass a templateId and/or a systemPrompt. Set dryRun to validate without dialing. Returns jobId: use it with get_call and get_call_transcript.",
      inputSchema: createCallShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ phoneNumberId, ...rest }) => {
      const fromId = phoneNumberId ?? config.defaultPhoneNumberId;
      if (!fromId) {
        return fail(
          "Missing phoneNumberId. Pass phoneNumberId (see list_phone_numbers) or set VOIZBOT_PHONE_NUMBER_ID in the MCP server config."
        );
      }
      return run(() => client.request("POST", "/calls/outbound", { body: { phoneNumberId: fromId, ...rest } }));
    }
  );

  return server;
}
