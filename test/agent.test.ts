import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type Anthropic from "@anthropic-ai/sdk";
import { runAgent } from "../src/agent-loop.ts";

function reply(content: unknown[], stopReason: Anthropic.StopReason): Anthropic.Message {
    return { content, stop_reason: stopReason, usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
}

const toolCall = (id: string, name: string, input = {}) => ({ type: "tool_use", id, name, input });

function fakeClaude(replies: Anthropic.Message[]) {
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const client = {
        messages: {
            create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
                requests.push(structuredClone(params));
                return replies.shift() ?? reply([toolCall("again", "check_plugin_updates")], "tool_use");
            },
        },
    };
    return { client: client as unknown as Pick<Anthropic, "messages">, requests };
}

const tools = [{ name: "check_plugin_updates", description: "Plugin updates", inputSchema: { type: "object", properties: {} } }];

describe("runAgent", () => {
    it("calls a tool, sends the result back and returns the final answer", async () => {
        const { client, requests } = fakeClaude([
            reply([toolCall("t1", "check_plugin_updates")], "tool_use"),
            reply([{ type: "text", text: "Akismet needs an update (5.0 to 5.3.1)." }], "end_turn"),
        ]);
        const calls: string[] = [];

        const result = await runAgent("Which plugins need updates?", {
            client, tools, model: "test",
            callTool: async (name) => {
                calls.push(name);
                return { text: '{"needs_update":["Akismet"]}', isError: false };
            },
        });

        assert.equal(result.answer, "Akismet needs an update (5.0 to 5.3.1).");
        assert.equal(result.stoppedBy, "answer");
        assert.deepEqual(calls, ["check_plugin_updates"]);
        const lastMessage = requests[1]!.messages.at(-1)!;
        assert.deepEqual((lastMessage.content as Anthropic.ToolResultBlockParam[])[0]?.tool_use_id, "t1");
    });

    it("passes tool errors back to the model so it can report them", async () => {
        const { client, requests } = fakeClaude([
            reply([toolCall("t1", "check_plugin_updates")], "tool_use"),
            reply([{ type: "text", text: "The plugin check failed: access denied." }], "end_turn"),
        ]);
        await runAgent("Check plugins", { client, tools, model: "test", callTool: async () => ({ text: "403", isError: true }) });
        const result = (requests[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0];
        assert.equal(result?.is_error, true);
    });

    it("stops at the step limit", async () => {
        const { client } = fakeClaude([]);
        const result = await runAgent("Loop forever", { client, tools, model: "test", maxSteps: 3, callTool: async () => ({ text: "{}", isError: false }) });
        assert.equal(result.stoppedBy, "max_steps");
        assert.equal(result.steps, 3);
    });

    it("stops when the token budget is used up", async () => {
        const { client } = fakeClaude([]);
        const result = await runAgent("Loop", { client, tools, model: "test", maxInputTokens: 2500, callTool: async () => ({ text: "{}", isError: false }) });
        assert.equal(result.stoppedBy, "token_budget");
        assert.equal(result.steps, 3);
    });
});
