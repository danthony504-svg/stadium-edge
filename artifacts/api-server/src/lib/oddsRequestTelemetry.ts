import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes } from "node:crypto";
import { getAuth } from "@clerk/express";
import type { NextFunction, Request, Response } from "express";

const telemetry = new AsyncLocalStorage<ReturnType<typeof requestFields>>();
const instanceKey = randomBytes(32);
const clean = (value?: string) => value && /^[a-zA-Z0-9._:-]{1,80}$/.test(value) ? value : null;

function requestFields(req: Request) {
  let userId: string | null = null;
  try { userId = getAuth(req)?.userId ?? null; } catch { /* anonymous request */ }
  const identity = userId ?? req.ip;
  const clientScope = process.env.ODDS_TELEMETRY_HASH_KEY ? "workspace" : "instance";
  const clientDay = new Date().toISOString().slice(0, 10);
  const clientKey = identity ? createHmac("sha256", process.env.ODDS_TELEMETRY_HASH_KEY || instanceKey)
    .update(JSON.stringify([clientDay, userId ? "user" : "ip", identity])).digest("hex").slice(0, 24) : null;
  return {
    requestId: clean(req.get("x-coach-request-id")), httpRequestId: req.id,
    appVersion: clean(req.get("x-app-version")), updateId: clean(req.get("x-app-update-id")),
    attempt: clean(req.get("x-odds-attempt")),
    screen: clean(req.get("x-odds-screen")), route: req.path,
    clientKey, clientScope, clientKind: userId ? "user" : identity ? "ip" : null,
  };
}

export function withOddsRequestTelemetry(req: Request, res: Response, next: NextFunction) {
  const fields = requestFields(req);
  res.once("finish", () => {
    const propsCache = res.getHeader("x-coach-props-cache");
    req.log.info({ ...fields, status: res.statusCode, ...(propsCache ? {
      propsCache,
      sport: clean(typeof req.query.sport === "string" ? req.query.sport : undefined),
      eventId: clean(typeof req.query.eventId === "string" ? req.query.eventId : undefined),
    } : {}) }, "odds route response");
  });
  telemetry.run(fields, next);
}

export function oddsRequestTelemetry() {
  return telemetry.getStore();
}
