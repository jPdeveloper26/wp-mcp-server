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
        description: "Returns the site's name, tagline and URL, and whether WooCommerce is active. Call this first to confirm the connection works and to check that the order and product tools are available: they need woocommerce_active to be true. Takes no input and changes nothing.",
        annotations: readOnly,
    }, () => safely(() => tools.getSiteInfo(wp)));

    server.registerTool("list_recent_orders", {
        title: "Recent orders",
        description: "Lists the most recent WooCommerce orders, newest first, with each order's ID, number, status, date, total and item count. Use it to review recent sales or find failed, pending or on-hold orders, then pass an ID to get_order for details. Customer names, emails, phones and addresses are never returned.",
        inputSchema: {
            limit: z.number().int().min(1).max(50).default(10).describe("Number of orders to return, newest first, 1 to 50."),
            status: z.enum(["pending", "processing", "on-hold", "completed", "cancelled", "refunded", "failed"]).optional()
                .describe("Only return orders with this WooCommerce status. Leave out to include all statuses."),
        },
        annotations: readOnly,
    }, (args) => safely(() => tools.listRecentOrders(wp, args)));

    server.registerTool("get_order", {
        title: "Order details",
        description: "Returns one WooCommerce order by its ID: status, date, total, payment method, billing country and each line item with its quantity and total. Use it after list_recent_orders to look into a specific order, such as a failed payment. Customer contact details are never returned. Fails with a clear message if the order doesn't exist or WooCommerce isn't active.",
        inputSchema: { id: z.number().int().positive().describe("The WooCommerce order ID, as returned by list_recent_orders.") },
        annotations: readOnly,
    }, (args) => safely(() => tools.getOrder(wp, args)));

    server.registerTool("search_products", {
        title: "Search products",
        description: "Searches WooCommerce products by name or keyword and returns each match's ID, name, SKU, status, price, stock status and stock quantity. Use it to check whether a product exists, what it costs or whether it's in stock. Returns an empty list when nothing matches.",
        inputSchema: {
            query: z.string().min(1).max(100).describe("Words to search for in product names and descriptions, such as \"mug\" or \"gift card\"."),
            limit: z.number().int().min(1).max(50).default(10).describe("Maximum number of products to return, 1 to 50."),
        },
        annotations: readOnly,
    }, (args) => safely(() => tools.searchProducts(wp, args)));

    server.registerTool("check_plugin_updates", {
        title: "Plugin updates",
        description: "Compares every installed plugin, active or not, with its latest version on WordPress.org. Returns three lists: plugins that need an update (with installed and latest versions), plugins that are up to date, and plugins not found on WordPress.org, which are usually premium plugins to check on their own update screen. Needs an administrator account. Reports only; it never installs updates.",
        annotations: readOnly,
    }, () => safely(() => tools.checkPluginUpdates(wp, fetchImpl)));

    server.registerTool("run_site_health", {
        title: "Site health",
        description: "Runs five WordPress Site Health checks: HTTPS, automatic background updates, loopback requests, connection to WordPress.org, and the authorization header. Each result has a status of good, recommended or critical, plus a short explanation. A check that can't run is reported as unavailable instead of failing the whole call. Needs an administrator account.",
        annotations: readOnly,
    }, () => safely(() => tools.runSiteHealth(wp)));

    return server;
}
