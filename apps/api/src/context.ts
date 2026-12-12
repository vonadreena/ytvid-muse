import type { Db } from "@ytvid-muse/shared/db/client";

/** Runtime dependencies every API route receives. Secrets never live here. */
export interface ApiContext {
    db: Db;
    /** Epoch milliseconds; injectable so tests can pin expiry windows. */
    now: () => number;
    botUsername: string;
    telegramInstanceKey: string;
    telegramGatewayUrl: string;
    telegramInstanceSecret: string;
}
