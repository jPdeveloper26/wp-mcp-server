import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import * as tools from "../src/tools.ts";
import { WordPressClient } from "../src/wp-client.ts";
import { config, fakeWordPress } from "./fixtures.ts";

describe("config", () => {
    it("requires all three settings", () => {
        assert.throws(() => readConfig({ WP_URL: "http://demo.test" }), /WP_USERNAME, WP_APP_PASSWORD/);
    });

    it("trims the trailing slash and the spaces WordPress puts in app passwords", () => {
        const result = readConfig({ WP_URL: "http://demo.test/", WP_USERNAME: "admin", WP_APP_PASSWORD: "abcd efgh" });
        assert.equal(result.url, "http://demo.test");
        assert.equal(result.appPassword, "abcdefgh");
    });
});

describe("WordPressClient", () => {
    it("sends Basic auth to the REST API", async () => {
        const { fetchImpl, requests } = fakeWordPress();
        await new WordPressClient(config, fetchImpl).get("/");
        assert.equal(requests[0]?.url.href, "http://demo.test/wp-json/");
        assert.equal(requests[0]?.headers.Authorization, `Basic ${Buffer.from("admin:abcdefghijkl").toString("base64")}`);
    });

    it("explains a rejected login", async () => {
        const { fetchImpl } = fakeWordPress({ "/wp-json/": () => ({ status: 401, body: { message: "Invalid password." } }) });
        await assert.rejects(new WordPressClient(config, fetchImpl).get("/"), /Check WP_USERNAME and WP_APP_PASSWORD/);
    });

    it("explains a missing WooCommerce route", async () => {
        const { fetchImpl } = fakeWordPress();
        await assert.rejects(new WordPressClient(config, fetchImpl).get("/wc/v3/coupons"), /or WooCommerce isn.t active/);
    });
});

describe("tools", () => {
    const { fetchImpl } = fakeWordPress();
    const wp = new WordPressClient(config, fetchImpl);

    it("keeps customer contact details out of order results", async () => {
        const detail = await tools.getOrder(wp, { id: 101 });
        const text = JSON.stringify(detail);
        for (const secret of ["ana@example.com", "555-0100", "1 Main St", "Rojas"]) assert.ok(!text.includes(secret), secret);
        assert.equal(detail.billing_country, "CR");
    });

    it("summarises recent orders", async () => {
        assert.deepEqual(await tools.listRecentOrders(wp, { limit: 5 }), [
            { id: 101, number: "101", status: "processing", date: "2026-12-20T10:00:00", total: "59.00 USD", items: 3 },
        ]);
    });

    it("compares version numbers numerically", () => {
        assert.equal(tools.compareVersions("5.10", "5.9"), 1);
        assert.equal(tools.compareVersions("1.7.2", "1.7.2"), 0);
        assert.equal(tools.compareVersions("2.0", "2.0.1"), -1);
    });

    it("finds outdated plugins and flags ones not on WordPress.org", async () => {
        const report = await tools.checkPluginUpdates(wp, fetchImpl);
        assert.deepEqual(report.needs_update.map((p) => [p.name, p.installed, p.latest]), [["Akismet", "5.0", "5.3.1"]]);
        assert.deepEqual(report.up_to_date, ["Hello Dolly"]);
        assert.deepEqual(report.not_on_wordpress_org, ["Premium Forms"]);
    });

    it("runs site health tests and strips HTML", async () => {
        const results = await tools.runSiteHealth(wp);
        assert.equal(results.length, tools.HEALTH_TESTS.length);
        assert.equal(results[0]?.details, "All good .");
    });
});

describe("MCP server", () => {
    async function connect(fetchImpl: typeof fetch) {
        const server = createServer(new WordPressClient(config, fetchImpl), fetchImpl);
        const client = new Client({ name: "test", version: "1.0.0" });
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        return client;
    }

    it("lists six read-only tools and four write tools", async () => {
        const client = await connect(fakeWordPress().fetchImpl);
        const { tools: listed } = await client.listTools();
        assert.equal(listed.length, 10);
        assert.equal(listed.filter((tool) => tool.annotations?.readOnlyHint === true).length, 6);
        assert.equal(listed.filter((tool) => tool.annotations?.readOnlyHint === false).length, 4);
    });

    it("tells clients how the server works", async () => {
        const client = await connect(fakeWordPress().fetchImpl);
        assert.match(client.getInstructions() ?? "", /WP_ALLOW_WRITES=true/);
    });

    it("returns tool results as JSON text", async () => {
        const client = await connect(fakeWordPress().fetchImpl);
        const result = await client.callTool({ name: "get_site_info", arguments: {} });
        const content = result.content as { type: string; text: string }[];
        assert.deepEqual(JSON.parse(content[0]!.text), { name: "Demo Store", tagline: "Just another WordPress site", url: "http://demo.test", woocommerce_active: true });
    });

    it("rejects invalid input before calling WordPress", async () => {
        const { fetchImpl, requests } = fakeWordPress();
        const client = await connect(fetchImpl);
        const result = await client.callTool({ name: "list_recent_orders", arguments: { limit: 500 } });
        assert.equal(result.isError, true);
        assert.equal(requests.length, 0);
    });

    it("turns WordPress errors into tool errors instead of crashing", async () => {
        const client = await connect(fakeWordPress({ "/wp-json/wp/v2/plugins": () => ({ status: 403, body: { message: "Sorry" } }) }).fetchImpl);
        const result = await client.callTool({ name: "check_plugin_updates", arguments: {} });
        assert.equal(result.isError, true);
        assert.match((result.content as { text: string }[])[0]!.text, /403/);
    });
});
