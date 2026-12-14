import { createHmac, timingSafeEqual } from "node:crypto";

export const coachLedgerTokenLifetimeSeconds = 10 * 60;

function signature(secret: string, requestId: string, expires: number): Buffer {
  return createHmac("sha256", secret).update(JSON.stringify(["coach-candidates-v3", requestId, expires])).digest();
}

export function mintCoachLedgerToken(secret: string, requestId: string, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + coachLedgerTokenLifetimeSeconds;
  return `${expires}.${signature(secret, requestId, expires).toString("base64url")}`;
}

export function verifyCoachLedgerToken(secret: string, requestId: string, token: string, now = Date.now()): boolean {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;
  const expires = Number(match[1]);
  const seconds = Math.floor(now / 1000);
  if (expires <= seconds || expires > seconds + coachLedgerTokenLifetimeSeconds) return false;
  const supplied = Buffer.from(match[2]!, "utf8");
  const expected = Buffer.from(signature(secret, requestId, expires).toString("base64url"), "utf8");
  return timingSafeEqual(expected, supplied);
}
