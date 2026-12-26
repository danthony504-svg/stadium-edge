import { useQuery } from "@tanstack/react-query";
import { Image, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { FONT } from "@/components/ui";
import { getInjuries, getPlayerHistory, searchPlayer } from "@/lib/api";
import type { ParsedPick } from "@/lib/pickCardModel";
import { coachPlayerStatusIdentity, coachStatusInjury, verifiedStatusHistory } from "@/lib/coach/playerStatus";

export function CoachPlayerStatus({pick, onClose}: {pick: ParsedPick; onClose: () => void}) {
  const c = useColors(), insets = useSafeAreaInsets();
  const identity = coachPlayerStatusIdentity(pick);
  const historyQ = useQuery({
    queryKey: ["coach-player-status-history",identity?.sport,identity?.athleteId],
    enabled: !!identity && identity.sport !== "soccer",
    queryFn: ({signal}) => getPlayerHistory({sport:identity!.sport,athleteId:identity!.athleteId},signal),
    staleTime: 5*60_000,
  });
  const injuryQ = useQuery({
    queryKey:["injuries",identity?.sport], enabled:!!identity,
    queryFn:({signal})=>getInjuries(identity!.sport,signal), staleTime: 5*60_000,
  });
  const profileQ = useQuery({
    queryKey:["coach-player-profile",identity?.sport,identity?.athleteId],
    enabled:!!identity,
    queryFn:async({signal})=>{
      const results=await searchPlayer(identity!.player,signal);
      const matches=results.results.filter(p=>p.sport===identity!.sport&&p.athleteId===identity!.athleteId);
      return matches.length===1?matches[0]!:null;
    },staleTime:5*60_000,
  });
  const history=verifiedStatusHistory(pick,historyQ.data);
  const injury=coachStatusInjury(pick,injuryQ.data);
  const profile=profileQ.data;
  const title=(value:string)=><Text style={{color:c.foreground,fontFamily:FONT.bold,fontSize:18}}>{value}</Text>;
  const body=(value:string)=><Text style={{color:c.foreground,fontFamily:FONT.body,fontSize:14,lineHeight:21}}>{value}</Text>;
  const muted=(value:string)=><Text style={{color:c.mutedForeground,fontFamily:FONT.body,fontSize:13,lineHeight:20}}>{value}</Text>;
  const card={backgroundColor:c.card,borderColor:c.border,borderWidth:1,borderRadius:14,padding:14,gap:8};
  const stats=(values:Record<string,number|string>)=>Object.entries(values).map(([key,value])=>
    <View key={key} style={{flexDirection:"row",justifyContent:"space-between",gap:10}}>
      <Text style={{color:c.mutedForeground,fontFamily:FONT.body,flex:1,fontSize:13}}>{key}</Text>
      {body(typeof value==="number"?Number(value.toFixed(2)).toString():String(value))}
    </View>);
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
    <View style={{flex:1,backgroundColor:c.background,paddingTop:insets.top+12}}>
      <View style={{paddingHorizontal:16,paddingBottom:12,flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
        {title("Player status")}
        <Pressable accessibilityRole="button" accessibilityLabel="Close player status" onPress={onClose} hitSlop={12}>
          <Text style={{color:c.primary,fontFamily:FONT.bold,fontSize:16}}>Done</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{padding:16,paddingBottom:insets.bottom+24,gap:14}}>
        <View style={card}>
          <View style={{flexDirection:"row",alignItems:"center",gap:12}}>
            {pick.headshot || profile?.headshot ? <Image source={{uri:pick.headshot??profile?.headshot??undefined}} style={{width:70,height:70,borderRadius:35}}/> : null}
            <View style={{flex:1,gap:3}}>
              {title(pick.player??pick.pick)}
              {body([identity?.sport.toUpperCase(),profile?.team??pick.teamAbbr,profile?.position??pick.rosterPosition].filter(Boolean).join(" · "))}
              {muted(pick.game)}
            </View>
          </View>
          {muted("Research only · recorded statistics and sourced status, no simulation")}
        </View>
        <View style={card}>
          {title("Availability")}
          {injuryQ.isFetching && !injuryQ.data ? muted("Checking ESPN injury report…") : injury.status==="found" && injury.entry.status.trim() && !/^unknown$/i.test(injury.entry.status.trim()) ? <>
            {body(injury.entry.status)}
            {injury.entry.description ? muted(injury.entry.description):null}
            {injury.entry.reportedAt ? muted("Reported "+new Date(injury.entry.reportedAt).toLocaleDateString()):null}
          </> : muted(injury.status==="ambiguous"?"Individual injury report is ambiguous.": "No verified individual injury designation. Availability is not confirmed.")}
          {profileQ.isError ? muted("Player profile could not be refreshed.") : null}
          {muted("Source: ESPN injury report. A roster listing is not a starting-lineup or availability confirmation.")}
        </View>
        <View style={card}>
          {title("Matchup & research evidence")}
          {body(pick.pick)}
          {pick.researchEvidence?.used.map((value,i)=><View key={i}>{body(value)}</View>)}
          {pick.researchEvidence?.thin.map((value,i)=><View key={i}>{muted(value)}</View>)}
        </View>
        <View style={card}>
          {title("Season averages")}
          {historyQ.isLoading && identity?.sport!=="soccer" ? muted("Loading verified player history…") : history && history.seasonSummary.games>0 ? <>
            {muted([history.season,history.seasonSummary.games+" games"].filter(Boolean).join(" · "))}
            {stats(history.seasonSummary.averages)}
          </> : muted(identity?.sport==="soccer"?"Identity-bound soccer game logs unavailable.": "Verified season history unavailable.")}
        </View>
        {history?.minutesTrend ? <View style={card}>
          {title("Recent playing time")}
          {stats(Object.fromEntries(Object.entries({ "Last 5":history.minutesTrend.l5,"Last 10":history.minutesTrend.l10,"Season":history.minutesTrend.season }).filter(([,v])=>v!==null)) as Record<string,number>)}
        </View>:null}
        <View style={card}>
          {title("Recent game logs")}
          {history?.recent.length ? history.recent.slice(0,10).map((game,i)=><View key={game.eventId+"-"+i} style={{borderTopWidth:1,borderColor:c.border,paddingTop:10,gap:5}}>
            {body([game.date?.slice(0,10),game.opponentName].filter(Boolean).join(" · "))}
            {stats(game.stats)}
          </View>) : muted(historyQ.isLoading&&identity?.sport!=="soccer"?"Loading…":"No verified recent game logs available.")}
        </View>
      </ScrollView>
    </View>
  </Modal>;
}
