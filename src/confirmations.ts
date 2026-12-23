import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// A write tool first returns a preview and a token. Applying the change needs that token,
// and the token is an HMAC of the exact tool name and arguments, so the arguments can't be
// changed between the preview the user approved and the change that runs.
export class Confirmations {
    private readonly secret: Buffer;
    private readonly ttlMs: number;
    private readonly now: () => number;

    constructor(options: { secret?: Buffer; ttlMs?: number; now?: () => number } = {}) {
        this.secret = options.secret ?? randomBytes(32);
        this.ttlMs = options.ttlMs ?? 5 * 60_000;
        this.now = options.now ?? Date.now;
    }

    private signature(tool: string, args: unknown, expires: number): string {
        return createHmac("sha256", this.secret).update(`${tool}\n${expires}\n${stableJson(args)}`).digest("base64url");
    }

    issue(tool: string, args: unknown): string {
        const expires = this.now() + this.ttlMs;
        return `${expires}.${this.signature(tool, args, expires)}`;
    }

    check(tool: string, args: unknown, token: string): void {
        const [expiresText, signature] = token.split(".");
        const expires = Number(expiresText);
        if (!signature || !Number.isFinite(expires)) throw new Error("Invalid confirmation token. Call the tool again without one to get a new preview.");
        if (this.now() > expires) throw new Error("The confirmation token has expired. Call the tool again without one to get a new preview.");

        const expected = Buffer.from(this.signature(tool, args, expires));
        const given = Buffer.from(signature);
        if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
            throw new Error("The confirmation token doesn't match these arguments. Get a new preview for the exact change you want to make.");
        }
    }
}

function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
