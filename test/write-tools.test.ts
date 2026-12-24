import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Confirmations } from "../src/confirmations.ts";
import { createServer } from "../src/server.ts";
import { WordPressClient, WordPressWriter } from "../src/wp-client.ts";
import { config, fakeWordPress } from "./fixtures.ts";

const product = { id: 7, name: "Mug", sku: "MUG-1", manage_stock: true, stock_quantity: 12, stock_status: "instock" };

function writableSite() {
    const { fetchImpl, requests } = fakeWordPress({
        "/wp-json/wc/v3/products/7": () => ({ body: product }),
        "/wp-json/wp/v2/posts": () => ({ body: { id: 55, status: "draft", link: "http://demo.test/?p=55" } }),
        "/wp-json/wc/v3/orders/101/notes": () => ({ body: { id: 900 } }),
        "/wp-json/wc/v3/orders/101": () => ({ body: { id: 101, number: "101", status: "on-hold" } }),
    });
    const methods: string[] = [];
    const tracking = (async (input: string | URL | Request, init?: RequestInit) => {
        methods.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
        return fetchImpl(input, init);
    }) as typeof fetch;
    return { fetchImpl: tracking, requests, methods };
}

async function connect(fetchImpl: typeof fetch, options: { writes: boolean; now?: () => number }) {
    const audit: Record<string, unknown>[] = [];
    const server = createServer(new WordPressClient(config, fetchImpl), fetchImpl, options.writes ? {
        writer: new WordPressWriter(config, fetchImpl),
        confirmations: new Confirmations({ now: options.now }),
        audit: (entry) => audit.push(entry),
    } : undefined);
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return { client, audit };
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as { text: string }[])[0]!.text;

describe("write tools", () => {
    const WRITE_TOOLS = ["update_product_stock", "create_draft_post", "add_order_note", "update_order_status"];

    it("are listed and not marked read-only", async () => {
        const { client } = await connect(writableSite().fetchImpl, { writes: true });
        const { tools } = await client.listTools();
        const writeTools = tools.filter((t) => WRITE_TOOLS.includes(t.name));
        assert.equal(writeTools.length, 4);
        assert.ok(writeTools.every((t) => t.annotations?.readOnlyHint === false));
    });

    it("refuse every call when writes are off, without any request to WordPress", async () => {
        const site = writableSite();
        const { client } = await connect(site.fetchImpl, { writes: false });
        assert.equal((await client.listTools()).tools.length, 10);
        const result = await client.callTool({ name: "update_order_status", arguments: { order_id: 101, status: "processing" } });
        assert.equal(result.isError, true);
        assert.match(text(result), /turned off/);
        assert.deepEqual(site.methods, []);
    });

    it("previews an order status change, including the customer email", async () => {
        const site = writableSite();
        const { client } = await connect(site.fetchImpl, { writes: true });
        const body = JSON.parse(text(await client.callTool({ name: "update_order_status", arguments: { order_id: 101, status: "processing" } })));
        assert.match(body.preview.change, /from on-hold to processing/);
        assert.match(body.preview.customer_email, /emails the customer/);
        assert.deepEqual(site.methods, ["GET /wp-json/wc/v3/orders/101"]);
    });

    it("does not allow refunded as a status", async () => {
        const { client } = await connect(writableSite().fetchImpl, { writes: true });
        const result = await client.callTool({ name: "update_order_status", arguments: { order_id: 101, status: "refunded" } });
        assert.equal(result.isError, true);
    });

    it("first call only previews: nothing is written", async () => {
        const site = writableSite();
        const { client } = await connect(site.fetchImpl, { writes: true });

        const result = await client.callTool({ name: "update_product_stock", arguments: { product_id: 7, stock_quantity: 3 } });
        const body = JSON.parse(text(result));

        assert.match(body.preview.change, /from 12 to 3/);
        assert.ok(body.confirmation_token);
        assert.deepEqual(site.methods, ["GET /wp-json/wc/v3/products/7"]);
    });

    it("second call with the token applies the change and logs it", async () => {
        const site = writableSite();
        const { client, audit } = await connect(site.fetchImpl, { writes: true });
        const args = { product_id: 7, stock_quantity: 3 };

        const preview = JSON.parse(text(await client.callTool({ name: "update_product_stock", arguments: args })));
        const result = await client.callTool({ name: "update_product_stock", arguments: { ...args, confirmation_token: preview.confirmation_token } });

        assert.equal(result.isError, undefined);
        assert.ok(site.methods.includes("PUT /wp-json/wc/v3/products/7"));
        assert.equal(audit.length, 1);
        assert.deepEqual(audit[0]?.args, args);
    });

    it("rejects a token used with different arguments", async () => {
        const site = writableSite();
        const { client } = await connect(site.fetchImpl, { writes: true });

        const preview = JSON.parse(text(await client.callTool({ name: "update_product_stock", arguments: { product_id: 7, stock_quantity: 3 } })));
        const result = await client.callTool({
            name: "update_product_stock",
            arguments: { product_id: 7, stock_quantity: 0, confirmation_token: preview.confirmation_token },
        });

        assert.equal(result.isError, true);
        assert.match(text(result), /doesn't match these arguments/);
        assert.ok(!site.methods.some((m) => m.startsWith("PUT")));
    });

    it("rejects a token from another tool", async () => {
        const { client } = await connect(writableSite().fetchImpl, { writes: true });
        const preview = JSON.parse(text(await client.callTool({ name: "create_draft_post", arguments: { title: "Hi", content: "Body" } })));
        const result = await client.callTool({
            name: "add_order_note",
            arguments: { order_id: 101, note: "x", confirmation_token: preview.confirmation_token },
        });
        assert.equal(result.isError, true);
    });

    it("rejects an expired token", async () => {
        let clock = 1_000_000;
        const { client } = await connect(writableSite().fetchImpl, { writes: true, now: () => clock });
        const args = { title: "Hi", content: "Body" };

        const preview = JSON.parse(text(await client.callTool({ name: "create_draft_post", arguments: args })));
        clock += 6 * 60_000;
        const result = await client.callTool({ name: "create_draft_post", arguments: { ...args, confirmation_token: preview.confirmation_token } });

        assert.equal(result.isError, true);
        assert.match(text(result), /expired/);
    });

    it("creates posts only as drafts and order notes only as private", async () => {
        const site = writableSite();
        const bodies: unknown[] = [];
        const capture = (async (input: string | URL | Request, init?: RequestInit) => {
            if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)));
            return site.fetchImpl(input, init);
        }) as typeof fetch;
        const { client } = await connect(capture, { writes: true });

        for (const [name, args] of [["create_draft_post", { title: "Hi", content: "Body" }], ["add_order_note", { order_id: 101, note: "Called the customer" }]] as const) {
            const preview = JSON.parse(text(await client.callTool({ name, arguments: args })));
            await client.callTool({ name, arguments: { ...args, confirmation_token: preview.confirmation_token } });
        }

        assert.deepEqual(bodies, [
            { title: "Hi", content: "Body", status: "draft" },
            { note: "Called the customer", customer_note: false },
        ]);
    });
});
