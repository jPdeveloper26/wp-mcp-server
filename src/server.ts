import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Confirmations } from "./confirmations.ts";
import * as tools from "./tools.ts";
import type { WordPressClient, WordPressWriter } from "./wp-client.ts";
import * as writes from "./write-tools.ts";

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

export interface WriteOptions {
    writer: WordPressWriter;
    confirmations: Confirmations;
    audit: writes.AuditLog;
}

export function createServer(wp: WordPressClient, fetchImpl: Fetch = fetch, writeOptions?: WriteOptions): McpServer {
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

    if (writeOptions) registerWriteTools(server, wp, writeOptions);

    return server;
}

const confirmationToken = z.string().optional()
    .describe("Leave out on the first call to get a preview. After the user approves the preview, call again with the same arguments and the token from the preview.");

const writeHints = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

function registerWriteTools(server: McpServer, wp: WordPressClient, options: WriteOptions): void {
    const { writer, confirmations, audit } = options;

    // Every write tool works in two steps: preview (changes nothing, returns a token),
    // then apply (needs the token for exactly the same arguments).
    function twoStep<A extends object>(
        name: string,
        preview: (args: A) => Promise<object>,
        apply: (args: A) => Promise<object>,
    ) {
        return ({ confirmation_token, ...rest }: A & { confirmation_token?: string | undefined }) => safely(async () => {
            const args = rest as unknown as A;
            if (!confirmation_token) {
                return {
                    preview: await preview(args),
                    confirmation_token: confirmations.issue(name, args),
                    next_step: "Nothing has changed yet. Show this preview to the user. Only if they approve, call this tool again with the same arguments and this confirmation_token. The token expires in 5 minutes.",
                };
            }

            confirmations.check(name, args, confirmation_token);
            const result = await apply(args);
            audit({ tool: name, args, result });
            return result;
        });
    }

    server.registerTool("update_product_stock", {
        title: "Update product stock",
        description: "Sets the stock quantity of one WooCommerce product and turns on stock management for it. Two steps: call without confirmation_token to get a preview of the current and new stock, then call again with the token only after the user approves. Use search_products first to find the product ID.",
        inputSchema: {
            product_id: z.number().int().positive().describe("The WooCommerce product ID, as returned by search_products."),
            stock_quantity: z.number().int().min(0).max(1_000_000).describe("The new stock quantity."),
            confirmation_token: confirmationToken,
        },
        annotations: { ...writeHints, title: "Update product stock", idempotentHint: true },
    }, twoStep<writes.StockArgs>("update_product_stock", (a) => writes.previewStockUpdate(wp, a), (a) => writes.applyStockUpdate(writer, a)));

    server.registerTool("create_draft_post", {
        title: "Create draft post",
        description: "Creates a new blog post as a draft. It is never published: a person reviews and publishes it in wp-admin. Two steps: call without confirmation_token to preview, then call again with the token after the user approves.",
        inputSchema: {
            title: z.string().min(1).max(200).describe("The post title."),
            content: z.string().min(1).max(50_000).describe("The post body, as plain text or HTML."),
            confirmation_token: confirmationToken,
        },
        annotations: { ...writeHints, title: "Create draft post", idempotentHint: false },
    }, twoStep<writes.DraftArgs>("create_draft_post", (a) => writes.previewDraftPost(wp, a), (a) => writes.applyDraftPost(writer, a)));

    server.registerTool("add_order_note", {
        title: "Add private order note",
        description: "Adds a private note to a WooCommerce order, visible only to store staff. The customer is never emailed. Two steps: call without confirmation_token to preview, then call again with the token after the user approves.",
        inputSchema: {
            order_id: z.number().int().positive().describe("The WooCommerce order ID, as returned by list_recent_orders."),
            note: z.string().min(1).max(2000).describe("The note text."),
            confirmation_token: confirmationToken,
        },
        annotations: { ...writeHints, title: "Add private order note", idempotentHint: false },
    }, twoStep<writes.NoteArgs>("add_order_note", (a) => writes.previewOrderNote(wp, a), (a) => writes.applyOrderNote(writer, a)));
}
