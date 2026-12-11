import type { Db } from "@ytvid-muse/shared/db/client";
import { bindTelegramCompletionHash, telegramBindingForOwner } from "@ytvid-muse/shared/telegram-binding";

export interface PullConsumerConfig {
    gatewayUrl: string;
    instanceKey: string;
    instanceSecret: string;
    fetchImpl?: typeof fetch;
    limit?: number;
    now?: () => Date;
}

export interface PullCompletion {
    completionId: string;
    linkHash: string;
    chatId?: string | null;
    username?: string | null;
    displayName?: string | null;
    completedAt?: number;
    expiresAt?: number;
}

export interface PullOutcome {
    pulled: number;
    bound: number;
    acknowledged: number;
    rejected: Array<{ completionId: string; code: string }>;
    ackFailures: string[];
}

const MAX_LIMIT = 50;

function gatewayUrl(base: string, path: string): string {
    return `${base.replace(/\/$/, "")}${path}`;
}

async function callGateway(config: PullConsumerConfig, path: string, body: Record<string, unknown>): Promise<{ status: number; payload: unknown }> {
    const fetchImpl = config.fetchImpl || fetch;
    const response = await fetchImpl(gatewayUrl(config.gatewayUrl, path), {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": config.instanceSecret },
        body: JSON.stringify({ instanceKey: config.instanceKey, ...body }),
        signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, payload: await response.json().catch(() => null) };
}

export async function pullLinkCompletions(config: PullConsumerConfig): Promise<PullCompletion[]> {
    const limit = Math.min(Math.max(config.limit ?? MAX_LIMIT, 1), MAX_LIMIT);
    const { status, payload } = await callGateway(config, "/link-completions/pull", { limit });
    if (status !== 200) {
        throw new Error(`Telegram completion pull was rejected with HTTP ${status}`);
    }
    if (!payload || typeof payload !== "object" || !("completions" in payload)) return [];
    const completions = payload.completions;
    return Array.isArray(completions) ? completions.filter((item): item is PullCompletion => typeof item === "object" && item !== null && "completionId" in item && "linkHash" in item) : [];
}

export async function acknowledgeLinkCompletion(config: PullConsumerConfig, completionId: string): Promise<boolean> {
    const { status } = await callGateway(config, "/link-completions/ack", { completionId });
    return status === 200 || status === 404;
}

/**
 * Retrieve pending completions, bind each to its requesting owner durably, then
 * acknowledge. Acknowledging only after a successful bind means a crash before
 * ack is retried safely: a consumed link is confirmed against the existing
 * owner binding and acknowledged again without creating a second binding.
 * Unbindable completions stay unacknowledged for the gateway's expiry window.
 */
export async function consumeTelegramCompletions(db: Db, config: PullConsumerConfig): Promise<PullOutcome> {
    const completions = await pullLinkCompletions(config);
    const outcome: PullOutcome = { pulled: completions.length, bound: 0, acknowledged: 0, rejected: [], ackFailures: [] };
    const now = config.now?.() ?? new Date();
    for (const completion of completions) {
        if (!completion.chatId) {
            outcome.rejected.push({ completionId: completion.completionId, code: "CHAT_MISSING" });
            continue;
        }
        const bound = await bindTelegramCompletionHash(db, {
            tokenHash: completion.linkHash,
            instanceKey: config.instanceKey,
            chatId: completion.chatId,
            username: completion.username ?? null,
            displayName: completion.displayName ?? null,
            now,
        });
        if (!bound.ok) {
            // A lost acknowledgement retries a link that was already consumed.
            // Confirm the owner-bound chat still matches, then acknowledge again
            // without creating or replacing a binding.
            const existing = bound.code === "LINK_USED" && bound.ownerId ? await telegramBindingForOwner(db, bound.ownerId) : null;
            if (!existing || existing.instanceKey !== config.instanceKey || existing.chatId !== completion.chatId) {
                outcome.rejected.push({ completionId: completion.completionId, code: bound.code });
                continue;
            }
            outcome.bound += 1;
            try {
                if (await acknowledgeLinkCompletion(config, completion.completionId)) outcome.acknowledged += 1;
                else outcome.ackFailures.push(completion.completionId);
            } catch {
                outcome.ackFailures.push(completion.completionId);
            }
            continue;
        }
        outcome.bound += 1;
        try {
            if (await acknowledgeLinkCompletion(config, completion.completionId)) outcome.acknowledged += 1;
            else outcome.ackFailures.push(completion.completionId);
        } catch {
            outcome.ackFailures.push(completion.completionId);
        }
    }
    return outcome;
}
