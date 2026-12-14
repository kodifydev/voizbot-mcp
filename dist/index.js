#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
const config = loadConfig();
if (!config.apiToken) {
    // Still start, so clients and directories can list the tools; each call explains what is missing.
    console.error("voizbot-mcp: VOIZBOT_API_TOKEN is not set; tool calls will fail until it is.");
}
const server = createServer(config);
await server.connect(new StdioServerTransport());
