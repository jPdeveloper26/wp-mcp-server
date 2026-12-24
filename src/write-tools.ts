import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { WordPressClient, WordPressWriter } from "./wp-client.ts";

export type AuditLog = (entry: Record<string, unknown>) => void;

export function fileAuditLog(path: string): AuditLog {
    return (entry) => {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
    };
}

const ProductStock = z.object({
    id: z.number(),
    name: z.string(),
    sku: z.string(),
    manage_stock: z.boolean(),
    stock_quantity: z.number().nullable(),
    stock_status: z.string(),
});

const OrderBasics = z.object({ id: z.number(), number: z.string(), status: z.string() });

export interface StockArgs { product_id: number; stock_quantity: number }
export interface DraftArgs { title: string; content: string }
export interface NoteArgs { order_id: number; note: string }

export const ORDER_STATUSES = ["pending", "processing", "on-hold", "completed", "cancelled"] as const;
export interface StatusArgs { order_id: number; status: (typeof ORDER_STATUSES)[number] }

// WooCommerce's default emails for these status changes go to the customer.
const CUSTOMER_EMAIL: Record<string, string> = {
    processing: "WooCommerce normally emails the customer an order-processing message.",
    completed: "WooCommerce normally emails the customer an order-completed message.",
    "on-hold": "WooCommerce normally emails the customer an order-on-hold message.",
};

export async function previewStockUpdate(wp: WordPressClient, args: StockArgs) {
    const product = ProductStock.parse(await wp.get(`/wc/v3/products/${args.product_id}`));
    return {
        change: `Set stock for "${product.name}" (SKU ${product.sku || "none"}) from ${product.stock_quantity ?? "not tracked"} to ${args.stock_quantity}.`,
        current: { stock_quantity: product.stock_quantity, manage_stock: product.manage_stock, stock_status: product.stock_status },
        proposed: { stock_quantity: args.stock_quantity, manage_stock: true },
    };
}

export async function applyStockUpdate(wp: WordPressWriter, args: StockArgs) {
    const product = ProductStock.parse(await wp.put(`/wc/v3/products/${args.product_id}`, { manage_stock: true, stock_quantity: args.stock_quantity }));
    return { done: `Stock for "${product.name}" is now ${product.stock_quantity} (${product.stock_status}).`, product_id: product.id };
}

export async function previewDraftPost(_wp: WordPressClient, args: DraftArgs) {
    return {
        change: `Create a new draft post titled "${args.title}". It will not be published.`,
        proposed: { title: args.title, status: "draft", content_preview: args.content.slice(0, 300) },
    };
}

export async function applyDraftPost(wp: WordPressWriter, args: DraftArgs) {
    const post = z.object({ id: z.number(), status: z.string(), link: z.string() })
        .parse(await wp.post("/wp/v2/posts", { title: args.title, content: args.content, status: "draft" }));
    return { done: `Draft post ${post.id} created. Review and publish it in wp-admin.`, post_id: post.id, status: post.status };
}

export async function previewOrderNote(wp: WordPressClient, args: NoteArgs) {
    const order = OrderBasics.parse(await wp.get(`/wc/v3/orders/${args.order_id}`));
    return {
        change: `Add a private note to order #${order.number} (${order.status}). The customer won't see it or be emailed.`,
        proposed: { note: args.note, customer_note: false },
    };
}

export async function applyOrderNote(wp: WordPressWriter, args: NoteArgs) {
    const note = z.object({ id: z.number() })
        .parse(await wp.post(`/wc/v3/orders/${args.order_id}/notes`, { note: args.note, customer_note: false }));
    return { done: `Private note ${note.id} added to order ${args.order_id}.`, note_id: note.id };
}

export async function previewOrderStatus(wp: WordPressClient, args: StatusArgs) {
    const order = OrderBasics.parse(await wp.get(`/wc/v3/orders/${args.order_id}`));
    if (order.status === args.status) {
        return { change: `Order #${order.number} is already ${order.status}. Applying would change nothing.`, current: { status: order.status } };
    }
    return {
        change: `Change order #${order.number} from ${order.status} to ${args.status}.`,
        current: { status: order.status },
        proposed: { status: args.status },
        customer_email: CUSTOMER_EMAIL[args.status] ?? "No customer email is expected for this status.",
    };
}

export async function applyOrderStatus(wp: WordPressWriter, args: StatusArgs) {
    const order = OrderBasics.parse(await wp.put(`/wc/v3/orders/${args.order_id}`, { status: args.status }));
    return { done: `Order #${order.number} is now ${order.status}.`, order_id: order.id };
}
