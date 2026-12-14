import type { CandidateReport } from "./coachCandidateTracking.ts";
import { buildCoachCandidateChunks } from "./coachCandidateUploadBatch.ts";
import { getAuthTokenGetter } from "./authToken.ts";
import { shouldSendCrashReports } from "./crashReportingGate.ts";

const endpoint = () => {
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  return domain ? `https://${domain}/api/reliability/coach-candidates` : null;
};

async function post(url: string, token: string, body: object): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    return await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      signal: controller.signal, body: JSON.stringify(body),
    });
  } finally { clearTimeout(timer); }
}

/** Begin alongside the build. The Coach foreground never waits for telemetry. */
export async function beginCoachCandidateUpload(requestId: string): Promise<string | null> {
  if (!shouldSendCrashReports()) return null;
  const url = endpoint();
  if (!url) return null;
  try {
    const session = await getAuthTokenGetter()?.();
    if (!session) return null;
    const response = await post(`${url}/start`, session, { requestId });
    if (!response.ok) return null;
    const { token } = await response.json() as { token?: unknown };
    return typeof token === "string" ? token : null;
  } catch { return null; }
}

export function reportCoachCandidates(report: CandidateReport, uploadToken: Promise<string | null>): void {
  if (!shouldSendCrashReports()) return;
  setTimeout(() => { void send(report, uploadToken); }, 0);
}

async function send(report: CandidateReport, uploadToken: Promise<string | null>) {
  const url = endpoint();
  if (!url) return;
  try {
    const token = await uploadToken;
    if (!token) return;
    for (const chunk of buildCoachCandidateChunks(report)) {
      const response = await post(url, token, chunk);
      if (!response.ok) return; // Previously committed chunks remain visible.
    }
  } catch { /* Diagnostics never affect the ticket. */ }
}
