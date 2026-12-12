/** How a cached source is doing, for the screen's list of what the plugin asks Docker. */
export interface SourceStatus {
  name: string;
  /** when the last successful load ended; null before the first */
  at: number | null;
  /** how long the last load took, successful or not */
  durationMs: number | null;
  /** the wait between loads, stretched when loads are slow */
  maxAgeMs: number;
  running: boolean;
  /** the last load's error; cleared by the next successful one */
  error: string | null;
  /** when the next load may start */
  nextAt: number;
}

export interface CachedSourceOptions {
  maxAgeMs: number;
  /** a load that takes longer than maxAgeMs / slowFactor stretches the wait to slowFactor times its duration */
  slowFactor?: number;
  /** the longest wait after repeated failures */
  maxBackoffMs?: number;
  now?: () => number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Waits for a load, but at most maxWaitMs; its errors are reported elsewhere. */
async function within(promise: Promise<unknown>, maxWaitMs: number): Promise<void> {
  if (maxWaitMs === Infinity) return void (await promise.catch(() => {}));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    promise.catch(() => {}),
    new Promise((resolve) => (timer = setTimeout(resolve, maxWaitMs))),
  ]);
  clearTimeout(timer);
}

/**
 * Serves the last value at once and refreshes it in the background once it's due
 * (stale-while-revalidate). One load runs at a time, and the next one starts no sooner than
 * maxAgeMs after the last one ended, so loads never run back to back, and:
 * - a slow load stretches that wait to slowFactor times its duration: when Docker needs 30 s to
 *   answer, the plugin keeps it busy at most a sixth of the time;
 * - a failed or timed-out load doubles it, and each failure after that doubles it again, up to
 *   maxBackoffMs, instead of trying again on the next poll.
 */
export function cachedSource<T>(name: string, load: () => Promise<T>, options: CachedSourceOptions) {
  const { maxAgeMs, slowFactor = 5, maxBackoffMs = 5 * 60_000, now = Date.now } = options;
  let value: T | undefined;
  let at: number | null = null;
  let durationMs: number | null = null;
  let error: unknown = null;
  let failures = 0;
  let nextAt = 0;
  let running: Promise<T> | undefined;

  const age = () => Math.max(maxAgeMs, slowFactor * (durationMs ?? 0));

  function refresh(): Promise<T> {
    if (running) return running;
    const started = now();
    const ended = (failed: boolean) => {
      durationMs = now() - started;
      failures = failed ? failures + 1 : 0;
      const wait = failed ? Math.max(2 * age(), Math.min(maxBackoffMs, age() * 2 ** failures)) : age();
      nextAt = now() + wait;
    };
    running = Promise.resolve()
      .then(load)
      .then(
        (next) => {
          ended(false);
          value = next;
          at = now();
          error = null;
          return next;
        },
        (reason: unknown) => {
          ended(true);
          error = reason;
          throw reason;
        },
      )
      .finally(() => (running = undefined));
    return running;
  }

  /** Starts a load when none is running and the wait since the last one is over. */
  function due(): Promise<T> | undefined {
    if (!running && now() >= nextAt) refresh().catch((reason) => console.error(`${name} failed:`, reason));
    return running;
  }

  return {
    /** The cached value, without loading anything. */
    peek: (): T | undefined => value,

    /**
     * The cached value, refreshed in the background when due. Before the first value it waits up
     * to maxWaitMs for a load, and resolves to undefined when none finished in time or it failed.
     */
    async get(maxWaitMs = Infinity): Promise<T | undefined> {
      const pending = due();
      if (value === undefined && pending) await within(pending, maxWaitMs);
      return value;
    },

    /** For values loaded only on request: a load if one is due, waiting up to maxWaitMs for it. */
    async request(maxWaitMs: number): Promise<T | undefined> {
      const pending = due();
      if (pending) await within(pending, maxWaitMs);
      return value;
    },

    /**
     * A load that starts after now, due or not: one already running may have read the state
     * before an action changed it. Waits at most maxWaitMs; the next poll picks up a slower load.
     */
    async reload(maxWaitMs: number): Promise<void> {
      const fresh = (running ?? Promise.resolve())
        .catch(() => {})
        .then(refresh)
        .catch((reason) => console.error(`${name} reload failed:`, reason));
      await within(fresh, maxWaitMs);
    },

    status: (): SourceStatus => ({
      name,
      at,
      durationMs,
      maxAgeMs: age(),
      running: running !== undefined,
      error: error === null ? null : message(error),
      nextAt,
    }),
  };
}

export type CachedSource<T> = ReturnType<typeof cachedSource<T>>;
