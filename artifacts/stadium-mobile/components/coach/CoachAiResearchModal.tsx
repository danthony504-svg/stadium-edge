import { useEffect, useState } from "react";
import { Linking, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { FONT } from "@/components/ui";
import { getCoachAiResearch } from "@/lib/api";
import { parseAiResearchContext, type AiResearchEvent, type AiResearchContext } from "@/lib/coach/aiResearchContext";

export function CoachAiResearchModal({event,onClose}: {event:AiResearchEvent;onClose:()=>void}) {
  const c=useColors(), insets=useSafeAreaInsets();
  const [state,setState]=useState<{loading:boolean;context?:AiResearchContext}>({loading:true});
  useEffect(()=>{
    const controller=new AbortController();
    let expiry:ReturnType<typeof setTimeout>|undefined;
    setState({loading:true});
    void getCoachAiResearch(event,controller.signal).then(raw=>{
      if(controller.signal.aborted)return;
      const context=parseAiResearchContext(raw,event);
      setState({loading:false,context});
      if(context)expiry=setTimeout(()=>setState({loading:false}),Math.max(0,Date.parse(context.expiresAt)-Date.now()));
    }).catch(()=>{if(!controller.signal.aborted)setState({loading:false});});
    return ()=>{controller.abort();if(expiry)clearTimeout(expiry);};
  },[event]);
  const context=state.context;
  const [linkError,setLinkError]=useState(false);
  const card={backgroundColor:c.card,borderColor:c.border,borderWidth:1,borderRadius:14,padding:14,gap:8};
  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
    <View style={{flex:1,backgroundColor:c.background,paddingTop:insets.top+12}}>
      <View style={{padding:16,flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
        <Text style={{fontFamily:FONT.bold,color:c.foreground,fontSize:20}}>AI research</Text>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={12}><Text style={{color:c.primary,fontFamily:FONT.bold,fontSize:16}}>Done</Text></Pressable>
      </View>
      <ScrollView contentContainerStyle={{padding:16,paddingBottom:insets.bottom+16,gap:12}}>
        <Text style={{fontFamily:FONT.bold,color:c.foreground,fontSize:18}}>{event.awayTeam} @ {event.homeTeam}</Text>
        <Text style={{color:c.mutedForeground,lineHeight:20}}>Source-linked AI context. When the ranking pilot is enabled, only independently corroborated risk signals can lower a qualified option’s rank. AI notes alone do not qualify picks or establish winning probabilities. Verify the linked information before relying on it.</Text>
        {state.loading?<Text style={{color:c.mutedForeground}}>Checking saved research…</Text>:!context?
          <Text style={{color:c.mutedForeground}}>No current sourced AI research available for this event. Coach's existing research is unchanged.</Text>:<>
          <Text style={{color:c.mutedForeground,fontSize:12}}>GPT-6.3 Astra · Researched {new Date(context.researchedAt).toLocaleString()} · Expires {new Date(context.expiresAt).toLocaleTimeString()}</Text>
          {context.notes.map((note,i)=><View key={i} style={card}>
            <Text style={{color:c.primary,fontFamily:FONT.semibold,textTransform:"capitalize"}}>{note.category}</Text>
            <Text style={{color:c.foreground,fontFamily:FONT.body,lineHeight:21}}>{note.text}</Text>
            {note.sources.map(source=><Pressable accessibilityRole="link" key={source.url} onPress={()=>{setLinkError(false);void Linking.openURL(source.url).catch(()=>setLinkError(true));}}>
              <Text style={{color:c.primary,textDecorationLine:"underline",fontSize:13}}>{source.title}</Text>
            </Pressable>)}
          </View>)}
          {linkError?<Text style={{color:c.mutedForeground}}>Unable to open source. Please try again.</Text>:null}
        </>}
      </ScrollView>
    </View>
  </Modal>;
}
