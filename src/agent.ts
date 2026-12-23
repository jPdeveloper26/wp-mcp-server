import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runAgent } from "./agent-loop.ts";

const DEFAULT_MODEL = "claude-haiku-5-5";

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        model: { type: "string", default: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL },
        "max-steps": { type: "string", default: "8" },
    },
});

const question = positionals.join(" ").trim();
if (!question) {
    console.error('Usage: npm run agent -- "Which plugins need updates?"');
    process.exit(1);
}

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set. Add it to .env.");
    process.exit(1);
}

// The agent talks to WordPress only through the MCP server, the same way Claude Desktop does.
const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    stderr: "ignore",
});
const mcp = new Client({ name: "wp-agent", version: "1.0.0" });
await mcp.connect(transport);

try {
    const { tools } = await mcp.listTools();

    const result = await runAgent(question, {
        client: new Anthropic({ maxRetries: 3 }),
        model: values.model,
        maxSteps: Number(values["max-steps"]),
        tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
        callTool: async (name, input) => {
            // The person running the agent approves every change, not the model.
            if (typeof input.confirmation_token === "string") {
                const { confirmation_token: _token, ...args } = input;
                const rl = createInterface({ input: process.stdin, output: process.stderr });
                const answer = await rl.question(`\n  Apply ${name} ${JSON.stringify(args)}? (y/N) `);
                rl.close();
                if (answer.trim().toLowerCase() !== "y") {
                    return { text: "The user declined this change. Don't try it again.", isError: true };
                }
            }

            const response = await mcp.callTool({ name, arguments: input });
            const content = Array.isArray(response.content) ? response.content : [];
            const text = content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
            return { text, isError: response.isError === true };
        },
        onStep: ({ tool, input, isError }) => console.error(`  -> ${tool} ${JSON.stringify(input)}${isError ? " (error)" : ""}`),
    });

    console.log(`\n${result.answer}`);
    console.error(`\n${result.steps} step(s), stopped by ${result.stoppedBy}, ${result.usage.input_tokens} in / ${result.usage.output_tokens} out tokens`);
} catch (error: unknown) {
    const message = error instanceof Anthropic.APIError
        ? `Claude API error ${error.status ?? ""}: ${error.error?.error?.message ?? error.message}`
        : error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
} finally {
    await mcp.close();
}
