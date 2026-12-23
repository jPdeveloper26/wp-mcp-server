import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readConfig } from "./config.ts";
import { Confirmations } from "./confirmations.ts";
import { createServer } from "./server.ts";
import { WordPressClient, WordPressWriter } from "./wp-client.ts";
import { fileAuditLog } from "./write-tools.ts";

// MCP clients start this file from their own working directory, so find .env next to the project.
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let server;
try {
    const config = readConfig();
    const writeOptions = config.allowWrites
        ? {
            writer: new WordPressWriter(config),
            confirmations: new Confirmations(),
            audit: fileAuditLog(fileURLToPath(new URL("../logs/changes.jsonl", import.meta.url))),
        }
        : undefined;
    server = createServer(new WordPressClient(config), fetch, writeOptions);
    if (writeOptions) console.error("Write tools are ON (WP_ALLOW_WRITES=true). Changes are logged to logs/changes.jsonl.");
} catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}
await server.connect(new StdioServerTransport());

// stdout carries the MCP protocol, so logs go to stderr.
console.error("wp-mcp-server running on stdio");
