/** Read-only runtime observation. Hosts own rendering, drafts and event listeners. */
export interface ConnectionStatus {
    phase: "recovering" | "ready";
    lastVerifiedAt: number | null;
    failure: "unavailable" | "timeout" | null;
}

export interface ConnectionState<T> extends ConnectionStatus {
    /** Retained across failures; null until a ready response is verified. */
    data: T | null;
}

export interface ConnectionClock {
    now(): number;
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
}

const systemClock: ConnectionClock = {
    now: () => Date.now(),
    setTimeout: (callback, delay) => setTimeout(callback, delay),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const BACKOFF = [5_000, 10_000, 20_000, 30_000];

/**
 * load must only read owner-bound status/data and should honor AbortSignal.
 * If it ignores abort, retries wait for settlement: a permanently stuck loader
 * stays recovering rather than allowing overlapping work. Late data is ignored.
 * start is idempotent; stop is terminal and emits nothing. Hosts may call refresh
 * on focus/visibility, and must remove their own listeners on unmount. Preserve
 * draft controls in place when updating connection status; do not resubmit forms
 * or replace a mounted form with renderMuseUi's initial HTML on every poll.
 */
export function createConnectionMonitor<T>(options: {
    load(signal: AbortSignal): Promise<T>;
    isReady(data: T): boolean;
    onState(state: Readonly<ConnectionState<T>>): void;
    clock?: ConnectionClock;
    timeoutMs?: number;
}) {
    const clock = options.clock ?? systemClock;
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000) {
        throw new RangeError("timeoutMs must be greater than zero and at most 30000");
    }
    let state: Readonly<ConnectionState<T>> = {
        phase: "recovering", lastVerifiedAt: null, failure: null, data: null,
    };
    let started = false;
    let stopped = false;
    let failures = 0;
    let retryAt = 0;
    let retryTimer: unknown;
    let active: { controller: AbortController; stale: boolean; timer: unknown } | null = null;

    function publish(next: ConnectionState<T>) {
        state = Object.freeze(next);
        options.onState(state);
    }

    function fail(failure: "unavailable" | "timeout") {
        retryAt = clock.now() + BACKOFF[Math.min(failures++, BACKOFF.length - 1)];
        publish({ ...state, phase: "recovering", failure });
    }

    function refresh() {
        if (!started || stopped || active) return;
        clock.clearTimeout(retryTimer);
        const attempt = { controller: new AbortController(), stale: false, timer: undefined as unknown };
        active = attempt;
        attempt.timer = clock.setTimeout(() => {
            if (stopped || active !== attempt) return;
            attempt.stale = true;
            // Publish once even if abort causes the loader to reject immediately.
            fail("timeout");
            attempt.controller.abort();
        }, timeoutMs);

        // Catch synchronous loader errors as well as rejected promises.
        void (async () => {
            try {
                const data = await options.load(attempt.controller.signal);
                if (stopped || attempt.stale || active !== attempt) return;
                if (!options.isReady(data)) {
                    fail("unavailable");
                    return;
                }
                failures = 0;
                retryAt = clock.now() + 30_000;
                publish({ phase: "ready", lastVerifiedAt: clock.now(), failure: null, data });
            } catch {
                if (!stopped && !attempt.stale && active === attempt) fail("unavailable");
            } finally {
                clock.clearTimeout(attempt.timer);
                active = null;
                if (!stopped) retryTimer = clock.setTimeout(refresh, Math.max(0, retryAt - clock.now()));
            }
        })();
    }

    return {
        start() {
            if (started || stopped) return;
            started = true;
            publish({ ...state });
            refresh();
        },
        refresh,
        stop() {
            if (stopped) return;
            stopped = true;
            clock.clearTimeout(retryTimer);
            if (active) {
                active.stale = true;
                clock.clearTimeout(active.timer);
                active.controller.abort();
            }
        },
        getState: () => state,
    };
}
