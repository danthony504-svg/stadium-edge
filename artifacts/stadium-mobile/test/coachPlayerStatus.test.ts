import test from "node:test";
import assert from "node:assert/strict";
import { coachPlayerStatusIdentity, coachStatusInjury, verifiedStatusHistory } from "../lib/coach/playerStatus.ts";
import { injuryTone, friendlyInjury } from "../lib/injuries.ts";
import type { ParsedPick } from "../lib/pickCardModel.ts";
import type { PlayerHistory, InjuryEntry } from "../lib/api.ts";
const pick:ParsedPick={isProp:true,player:"Fixture Player",athleteId:"123",sport:"nba",game:"A @ B",market:"Points",pick:"Fixture Player Over 1.5 Points",odds:-110,teamAbbr:"BOS"};
test("only identity-bound player cards open the research detail and mismatched history stays hidden",()=>{
 assert.equal(coachPlayerStatusIdentity(pick)?.athleteId,"123");
 assert.equal(coachPlayerStatusIdentity({...pick,athleteId:null}),null);
 assert.equal(coachPlayerStatusIdentity({...pick,isProp:false}),null);
 const history={sport:"nba",athleteId:"123"} as PlayerHistory;
 assert.equal(verifiedStatusHistory(pick,history),history);
 assert.equal(verifiedStatusHistory(pick,{...history,athleteId:"456"}),null);
 assert.equal(verifiedStatusHistory(pick,{...history,sport:"nfl"}),null);
});
test("injury identity wins over identical names and unknown availability remains unknown",()=>{
 const entry:InjuryEntry={player:pick.player!,position:"PG",status:"Inactive",description:"",athleteId:"123"};
 const reports=[{team:"Boston",teamAbbr:"BOS",entries:[{...entry,athleteId:"456",status:"Active"},entry]}];
 assert.deepEqual(coachStatusInjury(pick,reports),{status:"found",entry});
 assert.deepEqual(coachStatusInjury(pick,undefined),{status:"none"});
 assert.deepEqual(coachStatusInjury({...pick,athleteId:"789"},reports),{status:"ambiguous"});
 for(const s of ["Inactive","Unavailable","Not available"]) {assert.equal(injuryTone(s),"out");assert.equal(friendlyInjury(s).tier,"out");}
 assert.equal(injuryTone("Active"),"ok");assert.equal(injuryTone("Unknown"),"doubt");
});
