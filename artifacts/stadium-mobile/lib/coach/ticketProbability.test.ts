import assert from "node:assert/strict";
import { test } from "node:test";
import type { ParsedPick } from "../../components/PickCard.tsx";
import { coachTicketCardSummary } from "../coachTicketCardSummary.ts";

test("ticket summary labels the independence product and shows only same-event intervals", () => {
  const leg = (espnEventId: string, simHit: number) => ({
    sport: "nhl", espnEventId, finalAiScore: { simHit, grade: "B" },
  } as ParsedPick);
  const result = coachTicketCardSummary([leg("1", 0.8), leg("1", 0.6), leg("2", 0.5)]);
  assert.match(result, /24\.00% \(Approximate, assumes independence\)/);
  assert.match(result, /legs 1 and 2 · joint range 40\.00%–60\.00%/);
  assert.doesNotMatch(result, /legs 1 and 3/);
});
