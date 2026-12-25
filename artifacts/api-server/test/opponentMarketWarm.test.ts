import test from 'node:test';import assert from 'node:assert/strict';import {opponentMarketAllowance} from '../src/lib/loadOpponentMarketAllowance.ts';
test('cold Coach call does not await source work; overlapping warm request shares it',async()=>{
 const original=globalThis.fetch;let finish!:(r:Response)=>void;let calls=0;
 globalThis.fetch=(async()=>{calls++;return new Promise<Response>(r=>{finish=r;});}) as typeof fetch;
 try{
  assert.deepEqual(await opponentMarketAllowance('nba','warm-fixture-unique',false),[]);
  const waiting=opponentMarketAllowance('nba','warm-fixture-unique',true);
  for(let i=0;i<20&&!finish;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(finish,'source work starts in background');assert.equal(calls,1);
  finish(new Response(JSON.stringify({events:[]}),{status:200}));assert.deepEqual(await waiting,[]);
  assert.deepEqual(await opponentMarketAllowance('nba','warm-fixture-unique',false),[]);assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});

test("more than eight distinct cold packs queue, coalesce and settle without a false ready state", async () => {
  const {opponentMarketAllowanceWithState} = await import("../src/lib/loadOpponentMarketAllowance.js");
  const original = globalThis.fetch;
  let active = 0, peak = 0;
  const calls = new Map<string, number>();
  let release!: () => void;
  const barrier = new Promise<void>(r => {release = r;});
  globalThis.fetch = async input => {
    const id = String(input).split("/").at(-2)!;
    calls.set(id, (calls.get(id) ?? 0) + 1);
    peak = Math.max(peak, ++active);
    await barrier;
    active--;
    return Response.json({events: []});
  };
  const ids = Array.from({length: 13}, (_, i) => String(900010 + i));
  try {
    const initial = await Promise.all(ids.map(id => opponentMarketAllowanceWithState("nba", id)));
    assert.ok(initial.every(p => p.state === "pending"));
    const wait = Promise.all([...ids, ids[12]!].map(id => opponentMarketAllowanceWithState("nba", id, true)));
    release();
    const final = await wait;
    assert.ok(final.every(p => p.state === "unavailable" && p.positionState === "unavailable"));
    assert.equal(peak, 8);
    assert.equal(calls.size, 13);
    assert.ok([...calls.values()].every(n => n === 1));
  } finally { release(); globalThis.fetch = original; }
});
