type HoldReason = "spacingMs" | "inFlightCapMs" | "cooldownMs";
export type PaceTiming = Record<HoldReason, number> & { queuedBehindMs: number };

type OddsJob = {
  run: (timing: PaceTiming) => Promise<Response>;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
  enqueuedAt: number;
  timing: PaceTiming;
  signal?: AbortSignal | null;
  onAbort?: () => void;
};

const MAX_IN_FLIGHT = 3;
const MAX_QUEUED = 80;
const START_INTERVAL_MS = 200;
const queue: OddsJob[] = [];
let inFlight = 0;
let nextStartAt = 0;
let cooldownUntil = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let head: { job: OddsJob; since: number; reason?: HoldReason } | undefined;

function recordHeadWait(now: number) {
  if (!head) return;
  if (head.reason) head.job.timing[head.reason] += now - head.since;
  head.since = now;
}

function drain() {
  const now = performance.now();
  recordHeadWait(now);
  clearTimeout(timer);
  timer = undefined;
  const job = queue[0];
  if (!job) { head = undefined; return; }
  if (head?.job !== job) {
    job.timing.queuedBehindMs = now - job.enqueuedAt;
    head = { job, since: now };
  }
  // Mutually exclusive timings for the head of the queue. Time behind
  // earlier jobs is reported separately instead of attributing it twice.
  const until = Math.max(nextStartAt, cooldownUntil);
  if (until > now) {
    head.reason = cooldownUntil >= nextStartAt ? "cooldownMs" : "spacingMs";
    timer = setTimeout(drain, until - now);
    return;
  }
  if (inFlight >= MAX_IN_FLIGHT) {
    head.reason = "inFlightCapMs";
    return;
  }

  queue.shift();
  head = undefined;
  if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
  inFlight++;
  nextStartAt = now + START_INTERVAL_MS;
  void Promise.resolve().then(() => job.run(job.timing)).then(response => {
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const delay = !raw ? 1_000 : /^\d+$/.test(raw)
        ? Number(raw) * 1000
        : Date.parse(raw) - Date.now();
      cooldownUntil = Math.max(cooldownUntil, performance.now() + (Number.isFinite(delay) ? Math.max(1_000, delay) : 1_000));
    }
    job.resolve(response);
  }, job.reject).finally(() => {
    inFlight--;
    drain();
  });
  drain();
}

/** Per-process pacing shared by metered callers. The credit ledger remains separate. */
export function paceOddsProvider(
  run: (timing: PaceTiming) => Promise<Response>,
  signal?: AbortSignal | null,
): Promise<Response> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (queue.length >= MAX_QUEUED) {
    return Promise.resolve(Response.json({ error_code: "LOCAL_ODDS_QUEUE_FULL" }, { status: 503 }));
  }
  return new Promise((resolve, reject) => {
    const job: OddsJob = {
      run, resolve, reject, signal, enqueuedAt: performance.now(),
      timing: { queuedBehindMs: 0, spacingMs: 0, inFlightCapMs: 0, cooldownMs: 0 },
    };
    if (signal) {
      job.onAbort = () => {
        const index = queue.indexOf(job);
        if (index < 0) return;
        queue.splice(index, 1);
        reject(signal.reason);
        drain();
      };
      signal.addEventListener("abort", job.onAbort, { once: true });
    }
    queue.push(job);
    drain();
  });
}
