type OddsJob = {
  run: () => Promise<Response>;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
};

const MAX_IN_FLIGHT = 3;
const MAX_QUEUED = 80;
const START_INTERVAL_MS = 200;
const queue: OddsJob[] = [];
let inFlight = 0;
let nextStartAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function drain() {
  if (!queue.length || inFlight >= MAX_IN_FLIGHT || timer) return;
  const wait = nextStartAt - Date.now();
  if (wait > 0) {
    timer = setTimeout(() => {
      timer = undefined;
      drain();
    }, wait);
    return;
  }

  const job = queue.shift()!;
  inFlight++;
  nextStartAt = Date.now() + START_INTERVAL_MS;
  void Promise.resolve().then(job.run).then(response => {
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const delay = !raw ? 1_000 : /^\d+$/.test(raw)
        ? Number(raw) * 1000
        : Date.parse(raw) - Date.now();
      nextStartAt = Math.max(nextStartAt, Date.now() + (Number.isFinite(delay) ? Math.max(1_000, delay) : 1_000));
    }
    job.resolve(response);
  }, job.reject).finally(() => {
    inFlight--;
    drain();
  });
  drain();
}

/** Per-process pacing shared by metered callers. The credit ledger remains separate. */
export function paceOddsProvider(run: () => Promise<Response>): Promise<Response> {
  if (queue.length >= MAX_QUEUED) {
    return Promise.resolve(Response.json({ error_code: "LOCAL_ODDS_QUEUE_FULL" }, { status: 503 }));
  }
  return new Promise((resolve, reject) => {
    queue.push({ run, resolve, reject });
    drain();
  });
}
