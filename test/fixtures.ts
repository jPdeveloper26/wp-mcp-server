export const siteRoot = {
    name: "Demo Store",
    description: "Just another WordPress site",
    url: "http://demo.test",
    namespaces: ["wp/v2", "wc/v3", "wp-site-health/v1"],
};

export const order = {
    id: 101,
    number: "101",
    status: "processing",
    date_created: "2026-12-20T10:00:00",
    total: "59.00",
    currency: "USD",
    payment_method_title: "Credit card",
    billing: { first_name: "Ana", last_name: "Rojas", email: "ana@example.com", phone: "555-0100", address_1: "1 Main St", country: "CR" },
    line_items: [{ name: "Mug", quantity: 2, total: "30.00" }, { name: "Tea", quantity: 1, total: "29.00" }],
};

export const plugins = [
    { plugin: "akismet/akismet", name: "Akismet", version: "5.0", status: "active" },
    { plugin: "hello-dolly/hello", name: "Hello Dolly", version: "1.7.2", status: "inactive" },
    { plugin: "premium-forms/premium-forms", name: "Premium Forms", version: "2.1", status: "active" },
];

export const wordpressOrg: Record<string, string> = { akismet: "5.3.1", "hello-dolly": "1.7.2" };

type Route = (url: URL) => { status?: number; body: unknown };

// A fake fetch that answers like WordPress, WooCommerce and WordPress.org.
export function fakeWordPress(overrides: Record<string, Route> = {}) {
    const requests: { url: URL; headers: Record<string, string> }[] = [];

    const routes: Record<string, Route> = {
        "/wp-json/": () => ({ body: siteRoot }),
        "/wp-json/wc/v3/orders": () => ({ body: [order] }),
        "/wp-json/wc/v3/orders/101": () => ({ body: order }),
        "/wp-json/wc/v3/products": () => ({
            body: [{ id: 7, name: "Mug", sku: "MUG-1", status: "publish", price: "15.00", stock_status: "instock", stock_quantity: 12, description: "<p>Big mug</p>" }],
        }),
        "/wp-json/wp/v2/plugins": () => ({ body: plugins }),
        "/plugins/info/1.2/": (url) => {
            const version = wordpressOrg[url.searchParams.get("slug") ?? ""];
            return version ? { body: { version } } : { body: { error: "Plugin not found." }, status: 404 };
        },
        ...overrides,
    };

    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        requests.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
        const healthTest = url.pathname.match(/\/wp-site-health\/v1\/tests\/(.+)$/);
        const route: Route | undefined = healthTest && !routes[url.pathname]
            ? () => ({ body: { label: `${healthTest[1]} looks fine`, status: "good", description: "<p>All <b>good</b>.</p>" } })
            : routes[url.pathname];
        if (!route) return new Response(JSON.stringify({ code: "rest_no_route", message: "No route" }), { status: 404 });
        const { status = 200, body } = route(url);
        return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;

    return { fetchImpl, requests };
}

export const config = { url: "http://demo.test", username: "admin", appPassword: "abcd efgh ijkl".replace(/\s+/g, ""), allowWrites: false };
