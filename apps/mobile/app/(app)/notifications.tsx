import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StatusBar, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";
import { dispatchGet, dispatchPost } from "@/api";
import { useSaMiTheme } from "@/theme";
import { getCustomerRunnerUnreadCount } from "@/features/errands/customer-runner-messaging";

type Notice={id:string;kind:string;title:string;body:string;href?:string|null;entity_type?:string|null;entity_id?:string|null;read_at?:string|null;created_at:string};
type Result={notifications:Notice[];unread:number};
const readable=(v:string)=>(v||"").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());

export default function NotificationsScreen(){
  const { colors, common, mode } = useSaMiTheme();
  const [items,setItems]=useState<Notice[]>([]);
  const [unread,setUnread]=useState(0);
  const [busy,setBusy]=useState(true);
  const [refreshing,setRefreshing]=useState(false);
  const [error,setError]=useState("");
  const [working,setWorking]=useState("");
  const hasLoadedRef=useRef(false);
  const requestInFlightRef=useRef(false);
  const load=useCallback(async(pullToRefresh=false)=>{
    if(requestInFlightRef.current)return;
    requestInFlightRef.current=true;
    if(pullToRefresh)setRefreshing(true);
    else if(!hasLoadedRef.current)setBusy(true);
    setError("");
    try{
      const r=await dispatchGet<Result>("notifications");
      setItems(Array.isArray(r.notifications)?r.notifications:[]);
      setUnread(Math.max(0,Number(r.unread||0)));
      hasLoadedRef.current=true;
    }catch(e){
      setError(e instanceof Error?e.message:"Notifications could not be loaded.");
    }finally{
      requestInFlightRef.current=false;
      setBusy(false);
      setRefreshing(false);
    }
  },[]);
  useFocusEffect(useCallback(()=>{
    void load();
  },[load]));
  async function openNotice(item: Notice) {
    const isMessageNotice =
      item.kind === "message" || item.kind === "voice_call_missed";

    setWorking(item.id);
    setError("");

    try {
      // Check message availability before marking the notification read.
      if (isMessageNotice) {
        if (!item.entity_id) {
          setError("We couldn't open this conversation right now.");
          return;
        }

        await getCustomerRunnerUnreadCount(item.entity_id);
      }

      if (!item.read_at) {
        try {
          await dispatchPost("markNotificationRead", {
            id: item.id,
          });
          setItems((previous) =>
            previous.map((notice) =>
              notice.id === item.id
                ? {
                    ...notice,
                    read_at: new Date().toISOString(),
                  }
                : notice,
            ),
          );
          setUnread((previous) => Math.max(0, previous - 1));
        } catch {
          // Navigation should remain available if a read receipt fails.
        }
      }

      if (item.kind === "payment_due" && item.entity_id) {
        router.push({
          pathname: "/(app)/errand/[id]/completion-payment",
          params: { id: item.entity_id },
        } as never);
        return;
      }

      // Message notifications must open the actual conversation.
      if (isMessageNotice && item.entity_id) {
        router.push({
          pathname: "/(app)/errand/[id]/messages",
          params: { id: item.entity_id },
        } as never);

        return;
      }

      if (
        item.entity_type === "errand" &&
        item.entity_id
      ) {
        router.push({
          pathname: "/(app)/errand/[id]",
          params: { id: item.entity_id },
        });
      } else if (
        item.href &&
        item.href.startsWith("/(app)")
      ) {
        router.push(item.href as never);
      }
    } catch (cause) {
      const unavailable =
        cause instanceof Error &&
        cause.message ===
          "We couldn't open this conversation right now.";

      setError(
        unavailable
          ? "We couldn't open this conversation right now."
          : "We couldn't open this notification right now.",
      );
    } finally {
      setWorking("");
    }
  }
  
  async function markAll(){
    setWorking("all");setError("");
    try{await dispatchPost("markNotificationRead",{});const now=new Date().toISOString();setItems(prev=>prev.map(n=>({...n,read_at:n.read_at||now})));setUnread(0);}
    catch(e){setError(e instanceof Error?e.message:"Notifications could not be updated.");}
    finally{setWorking("");}
  }
  return <SafeAreaView style={common.screen}>
    <StatusBar barStyle={mode === "dark" ? "light-content" : "dark-content"} />
    <ScrollView contentContainerStyle={common.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={()=>void load(true)} tintColor={colors.blue}/>}>
      <View style={{flexDirection:"row",alignItems:"center",gap:12}}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={()=>router.back()} style={{width:42,height:42,borderRadius:14,backgroundColor:colors.white,alignItems:"center",justifyContent:"center",borderWidth:1,borderColor:colors.border}}><Text style={{color:colors.navy,fontSize:23}}>‹</Text></Pressable>
        <View style={{flex:1,gap:4}}><Text style={common.eyebrow}>Your account</Text><Text style={common.title}>Notifications</Text></View>
        {unread>0?<View style={common.pill}><Text style={{color:colors.blue,fontSize:12,fontWeight:"900"}}>{unread} new</Text></View>:null}
      </View>
      {unread>0?<Pressable accessibilityRole="button" accessibilityLabel="Mark all notifications as read" onPress={markAll} disabled={Boolean(working)} style={[common.secondaryButton,{alignSelf:"flex-start",paddingHorizontal:15}]}><Text style={common.secondaryButtonText}>{working==="all"?"Updating…":"Mark all as read"}</Text></Pressable>:null}
      {error?<View accessibilityRole="alert" style={[common.card,{borderColor:colors.red,gap:8}]}>
        <Text style={common.error}>{error}</Text>
        <Pressable accessibilityRole="button" onPress={()=>void load(true)} style={[common.secondaryButton,{alignSelf:"flex-start"}]}>
          <Text style={common.secondaryButtonText}>Try again</Text>
        </Pressable>
      </View>:null}
      {busy&&items.length===0?<View accessibilityRole="progressbar" accessibilityLabel="Loading notifications" style={{paddingVertical:24,alignItems:"center",gap:8}}><ActivityIndicator color={colors.blue}/><Text style={common.subtitle}>Loading notifications…</Text></View>:null}
      {!busy&&items.length===0&&!error?<View style={[common.card,{alignItems:"center",paddingVertical:28}]}><Text style={{color:colors.text,fontSize:18,fontWeight:"800"}}>You’re all caught up</Text><Text style={[common.subtitle,{textAlign:"center"}]}>New assignments, messages and errand updates will appear here.</Text></View>:null}
      {items.map(item=><Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Open notification: ${item.title}`} disabled={Boolean(working)} onPress={()=>openNotice(item)} style={[common.card,{borderColor:item.read_at?colors.border:colors.blue,backgroundColor:item.read_at?colors.white:colors.blueSoft}]}>
        <View style={{flexDirection:"row",alignItems:"flex-start",gap:10}}>
          <View style={{width:40,height:40,borderRadius:13,backgroundColor:item.read_at?colors.paper:colors.blueSoft,alignItems:"center",justifyContent:"center"}}><Text style={{color:colors.blue,fontSize:18,fontWeight:"900"}}>{item.kind==="message"?"✉":item.kind==="assignment"?"↗":"•"}</Text></View>
          <View style={{flex:1,gap:5}}>
            <Text style={{color:colors.text,fontSize:15,fontWeight:item.read_at?"700":"900"}}>{item.title}</Text>
            <Text style={{color:colors.text,fontSize:13,lineHeight:19}}>{item.body}</Text>
            <Text style={{color:colors.textMuted,fontSize:11}}>{new Date(item.created_at).toLocaleString()} · {readable(item.kind)}</Text>
          </View>
          {!item.read_at?<View style={{width:8,height:8,borderRadius:4,backgroundColor:colors.blue,marginTop:6}}/>:null}
        </View>
        {working===item.id?<ActivityIndicator accessibilityLabel="Opening notification" color={colors.blue}/>:null}
      </Pressable>)}
    </ScrollView>
  </SafeAreaView>;
}
