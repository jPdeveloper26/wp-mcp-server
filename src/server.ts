import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as tools from "./tools.ts";
import type { WordPressClient } from "./wp-client.ts";

type Fetch = typeof fetch;

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

function asResult(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

async function safely(run: () => Promise<unknown>) {
    try {
        return asResult(await run());
    } catch (error: unknown) {
        const message = error instanceof z.ZodError
            ? `WordPress returned data in an unexpected shape: ${error.issues[0]?.path.join(".")} ${error.issues[0]?.message}`
            : error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text" as const, text: message }], isError: true };
    }
}

export function createServer(wp: WordPressClient, fetchImpl: Fetch = fetch): McpServer {
    const server = new McpServer({ name: "wp-mcp-server", version: "1.0.0" });

    server.registerTool("get_site_info", {
        title: "Site info",
        description: "Site name, tagline, URL and whether WooCommerce is active.",
        annotations: readOnly,
    }, () => safely(() => tools.getSiteInfo(wp)));

    server.registerTool("list_recent_orders", {
        title: "Recent orders",
        description: "Most recent WooCommerce orders, newest first. Returns order totals and status only, no customer contact details.",
        inputSchema: {
            limit: z.number().int().min(1).max(50).default(10).describe("How many orders, 1 to 50."),
            status: z.enum(["pending", "processing", "on-hold", "completed", "cancelled", "refunded", "failed"]).optional()
                .describe("Only orders with this status."),
        },
        annotations: readOnly,
    }, (args) => safely(() => tools.listRecentOrders(wp, args)));

    server.registerTool("get_order", {
        title: "Order details",
        description: "One WooCommerce order: status, total, payment method, billing country and line items.",
        inputSchema: { id: z.number().int().positive().describe("The order ID.") },
        annotations: readOnly,
    }, (args) => safely(() => tools.getOrder(wp, args)));

    server.registerTool("search_products", {
        title: "Search products",
        description: "Search WooCommerce products by name or keyword. Returns price, SKU and stock.",
        inputSchema: {
            query: z.string().min(1).max(100).describe("Search words."),
            limit: z.number().int().min(1).max(50).default(10),
        },
        annotations: readOnly,
    }, (args) => safely(() => tools.searchProducts(wp, args)));

    server.registerTool("check_plugin_updates", {
        title: "Plugin updates",
        description: "Compares every installed plugin with its latest version on WordPress.org and lists the ones that need updating.",
        annotations: readOnly,
    }, () => safely(() => tools.checkPluginUpdates(wp, fetchImpl)));

    server.registerTool("run_site_health", {
        title: "Site health",
        description: "Runs WordPress Site Health checks (HTTPS, automatic updates, loopback requests, WordPress.org connection, authorization header).",
        annotations: readOnly,
    }, () => safely(() => tools.runSiteHealth(wp)));

    return server;
}
