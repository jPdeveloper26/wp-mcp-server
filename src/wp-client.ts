import type { WpConfig } from "./config.ts";

type Fetch = typeof fetch;
type Query = Record<string, string | number | undefined>;

export class WordPressClient {
    private readonly config: WpConfig;
    private readonly fetchImpl: Fetch;

    constructor(config: WpConfig, fetchImpl: Fetch = fetch) {
        this.config = config;
        this.fetchImpl = fetchImpl;
    }

    get siteUrl(): string {
        return this.config.url;
    }

    // The read tools only ever receive this class, and its only public method is get().
    async get(route: string, query: Query = {}): Promise<unknown> {
        return this.send("GET", route, query);
    }

    protected async send(method: "GET" | "POST" | "PUT", route: string, query: Query = {}, body?: unknown): Promise<unknown> {
        const url = new URL(`${this.config.url}/wp-json${route}`);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined) url.searchParams.set(key, String(value));
        }

        const auth = Buffer.from(`${this.config.username}:${this.config.appPassword}`).toString("base64");
        const headers: Record<string, string> = { Authorization: `Basic ${auth}`, Accept: "application/json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";

        let response: Response;
        try {
            response = await this.fetchImpl(url, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(15_000),
            });
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Could not reach ${url.host}: ${detail}`);
        }

        let data: unknown;
        try {
            data = await response.json();
        } catch {
            throw new Error(`${route} did not return JSON (HTTP ${response.status}). Check WP_URL and that permalinks are enabled.`);
        }

        if (!response.ok) {
            const message = typeof data === "object" && data !== null && "message" in data ? String(data.message) : "";
            throw new Error(explainStatus(response.status, route, message));
        }

        return data;
    }
}

// Only created when WP_ALLOW_WRITES=true, and only handed to the write tools.
export class WordPressWriter extends WordPressClient {
    async post(route: string, body: unknown): Promise<unknown> {
        return this.send("POST", route, {}, body);
    }

    async put(route: string, body: unknown): Promise<unknown> {
        return this.send("PUT", route, {}, body);
    }
}

function explainStatus(status: number, route: string, message: string): string {
    if (status === 401) return `WordPress rejected the login (401). Check WP_USERNAME and WP_APP_PASSWORD. ${message}`.trim();
    if (status === 403) return `This user isn't allowed to use ${route} (403). Use an administrator account. ${message}`.trim();
    if (status === 404 && route.startsWith("/wc/")) return `Not found (404): the item doesn't exist, or WooCommerce isn't active. ${message}`.trim();
    return `${route} failed with HTTP ${status}. ${message}`.trim();
}
