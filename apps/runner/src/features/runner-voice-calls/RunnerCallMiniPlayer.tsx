import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useRunnerTheme } from "@/theme";
import { setRunnerCallMiniPlayer, useRunnerCallMiniPlayer } from "@/features/runner-voice-calls/runner-call-mini-player-state";
export default function RunnerCallMiniPlayer(){
 const player=useRunnerCallMiniPlayer();const{colors}=useRunnerTheme();if(!player?.minimized)return null;
 const openCall=()=>{setRunnerCallMiniPlayer({...player,minimized:false});router.navigate({pathname:"/(app)/errand/[id]/voice-call",params:{id:player.jobId,...(player.callId?{callId:player.callId}:{}),customerName:player.customerName}} as never);};
 return <View pointerEvents="box-none" style={{position:"absolute",left:0,right:0,top:0,bottom:0,zIndex:1000,elevation:30,justifyContent:"flex-end",paddingHorizontal:12,paddingBottom:12}}>
  <Pressable accessibilityRole="button" accessibilityLabel="Return to voice call" onPress={openCall} style={{height:"10%",minHeight:72,maxHeight:88,borderRadius:18,borderWidth:1,borderColor:colors.border,backgroundColor:colors.surfaceRaised,paddingHorizontal:16,flexDirection:"row",alignItems:"center",gap:12,shadowColor:"#000000",shadowOpacity:0.16,shadowRadius:12,shadowOffset:{width:0,height:5}}}>
   <View style={{width:42,height:42,borderRadius:21,backgroundColor:colors.blueSoft,alignItems:"center",justifyContent:"center"}}><Ionicons name="call" size={19} color={colors.blueAction}/></View>
   <View style={{flex:1,gap:3}}><Text style={{color:colors.text,fontSize:14,fontWeight:"800"}} numberOfLines={1}>{player.customerName||"SaMi voice call"}</Text><Text style={{color:colors.textMuted,fontSize:12,fontWeight:"700"}} numberOfLines={1}>{player.duration?`${player.status} · ${player.duration}`:player.status}</Text></View>
   <Ionicons name="expand-outline" size={21} color={colors.icon}/>
  </Pressable>
 </View>;
}
