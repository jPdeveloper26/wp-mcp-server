export interface WpConfig {
    url: string;
    username: string;
    appPassword: string;
    allowWrites: boolean;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): WpConfig {
    const missing = ["WP_URL", "WP_USERNAME", "WP_APP_PASSWORD"].filter((name) => !env[name]);
    if (missing.length > 0) {
        throw new Error(`Missing ${missing.join(", ")}. Copy .env.example to .env and fill it in.`);
    }

    let url: URL;
    try {
        url = new URL(env.WP_URL!);
    } catch {
        throw new Error(`WP_URL is not a valid address: ${env.WP_URL}`);
    }

    return {
        url: url.origin + url.pathname.replace(/\/+$/, ""),
        username: env.WP_USERNAME!,
        appPassword: env.WP_APP_PASSWORD!.replace(/\s+/g, ""),
        allowWrites: env.WP_ALLOW_WRITES === "true",
    };
}
