import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { WordPressClient } from "./wp-client.ts";

// MCP clients start this file from their own working directory, so find .env next to the project.
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let server;
try {
    server = createServer(new WordPressClient(readConfig()));
} catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}
await server.connect(new StdioServerTransport());

// stdout carries the MCP protocol, so logs go to stderr.
console.error("wp-mcp-server running on stdio");
