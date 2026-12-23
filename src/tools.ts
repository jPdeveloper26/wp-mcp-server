import { z } from "zod";
import type { WordPressClient } from "./wp-client.ts";

type Fetch = typeof fetch;

const stripHtml = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// Zod drops every field not listed here, so customer emails, addresses and
// phone numbers never reach the model.
const OrderSummary = z.object({
    id: z.number(),
    number: z.string(),
    status: z.string(),
    date_created: z.string(),
    total: z.string(),
    currency: z.string(),
    payment_method_title: z.string(),
    line_items: z.array(z.object({ name: z.string(), quantity: z.number(), total: z.string() })),
    billing: z.object({ country: z.string() }),
});

const Product = z.object({
    id: z.number(),
    name: z.string(),
    sku: z.string(),
    status: z.string(),
    price: z.string(),
    stock_status: z.string(),
    stock_quantity: z.number().nullable(),
});

const Plugin = z.object({
    plugin: z.string(),
    name: z.string(),
    version: z.string(),
    status: z.string(),
});

const HealthResult = z.object({
    label: z.string(),
    status: z.enum(["good", "recommended", "critical"]),
    description: z.string(),
});

export async function getSiteInfo(wp: WordPressClient) {
    const root = z.object({
        name: z.string(),
        description: z.string(),
        url: z.string(),
        namespaces: z.array(z.string()),
    }).parse(await wp.get("/"));

    return {
        name: root.name,
        tagline: root.description,
        url: root.url,
        woocommerce_active: root.namespaces.includes("wc/v3"),
    };
}

export async function listRecentOrders(wp: WordPressClient, args: { limit: number; status?: string }) {
    const orders = z.array(OrderSummary).parse(
        await wp.get("/wc/v3/orders", { per_page: args.limit, status: args.status, orderby: "date", order: "desc" }),
    );

    return orders.map((order) => ({
        id: order.id,
        number: order.number,
        status: order.status,
        date: order.date_created,
        total: `${order.total} ${order.currency}`,
        items: order.line_items.reduce((sum, item) => sum + item.quantity, 0),
    }));
}

export async function getOrder(wp: WordPressClient, args: { id: number }) {
    const order = OrderSummary.parse(await wp.get(`/wc/v3/orders/${args.id}`));
    return {
        id: order.id,
        number: order.number,
        status: order.status,
        date: order.date_created,
        total: `${order.total} ${order.currency}`,
        payment_method: order.payment_method_title,
        billing_country: order.billing.country,
        items: order.line_items,
    };
}

export async function searchProducts(wp: WordPressClient, args: { query: string; limit: number }) {
    return z.array(Product).parse(await wp.get("/wc/v3/products", { search: args.query, per_page: args.limit }));
}

export function compareVersions(a: string, b: string): number {
    const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
    const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return Math.sign(diff);
    }
    return 0;
}

async function latestOnWordPressOrg(slug: string, fetchImpl: Fetch): Promise<string | null> {
    const url = new URL("https://api.wordpress.org/plugins/info/1.2/");
    url.searchParams.set("action", "plugin_information");
    url.searchParams.set("slug", slug);

    try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
        const body: unknown = await response.json();
        const parsed = z.object({ version: z.string() }).safeParse(body);
        return parsed.success ? parsed.data.version : null;
    } catch {
        return null;
    }
}

export async function checkPluginUpdates(wp: WordPressClient, fetchImpl: Fetch = fetch) {
    const plugins = z.array(Plugin).parse(await wp.get("/wp/v2/plugins"));

    const checked = await Promise.all(plugins.map(async (plugin) => {
        const slug = plugin.plugin.split("/")[0]!;
        const latest = await latestOnWordPressOrg(slug, fetchImpl);
        return { name: plugin.name, slug, active: plugin.status === "active", installed: plugin.version, latest };
    }));

    return {
        needs_update: checked.filter((p) => p.latest !== null && compareVersions(p.latest, p.installed) > 0),
        up_to_date: checked.filter((p) => p.latest !== null && compareVersions(p.latest, p.installed) <= 0).map((p) => p.name),
        not_on_wordpress_org: checked.filter((p) => p.latest === null).map((p) => p.name),
        note: "Plugins not on WordPress.org are usually premium plugins; check their own update screen.",
    };
}

export const HEALTH_TESTS = ["https-status", "background-updates", "loopback-requests", "dotorg-communication", "authorization-header"];

export async function runSiteHealth(wp: WordPressClient) {
    return Promise.all(HEALTH_TESTS.map(async (test) => {
        try {
            const result = HealthResult.parse(await wp.get(`/wp-site-health/v1/tests/${test}`));
            return { test, status: result.status, label: result.label, details: stripHtml(result.description).slice(0, 400) };
        } catch (error: unknown) {
            return { test, status: "unavailable", label: error instanceof Error ? error.message : "Test failed", details: "" };
        }
    }));
}
