import type { WpConfig } from "./config.ts";

type Fetch = typeof fetch;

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

    // Read-only by design: this client has no way to send POST, PUT or DELETE.
    async get(route: string, query: Record<string, string | number | undefined> = {}): Promise<unknown> {
        const url = new URL(`${this.config.url}/wp-json${route}`);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined) url.searchParams.set(key, String(value));
        }

        const auth = Buffer.from(`${this.config.username}:${this.config.appPassword}`).toString("base64");

        let response: Response;
        try {
            response = await this.fetchImpl(url, {
                headers: { Authorization: `Basic ${auth}`, Accept: "application/json" },
                signal: AbortSignal.timeout(15_000),
            });
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Could not reach ${url.host}: ${detail}`);
        }

        let body: unknown;
        try {
            body = await response.json();
        } catch {
            throw new Error(`${route} did not return JSON (HTTP ${response.status}). Check WP_URL and that permalinks are enabled.`);
        }

        if (!response.ok) {
            const message = typeof body === "object" && body !== null && "message" in body ? String(body.message) : "";
            throw new Error(explainStatus(response.status, route, message));
        }

        return body;
    }
}

function explainStatus(status: number, route: string, message: string): string {
    if (status === 401) return `WordPress rejected the login (401). Check WP_USERNAME and WP_APP_PASSWORD. ${message}`.trim();
    if (status === 403) return `This user isn't allowed to read ${route} (403). Use an administrator account. ${message}`.trim();
    if (status === 404 && route.startsWith("/wc/")) return `WooCommerce endpoint not found (404). Is WooCommerce active? ${message}`.trim();
    return `${route} failed with HTTP ${status}. ${message}`.trim();
}
