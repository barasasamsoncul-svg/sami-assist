import { useSyncExternalStore } from "react";
export type CustomerCallMiniPlayerSnapshot = { errandId:string; callId:string; runnerName:string; status:string; duration:string; minimized:boolean };
let snapshot:CustomerCallMiniPlayerSnapshot|null=null;
const listeners=new Set<()=>void>();
function subscribe(listener:()=>void){listeners.add(listener);return()=>listeners.delete(listener);}
function notify(){for(const listener of listeners)listener();}
export function getCustomerCallMiniPlayer(){return snapshot;}
export function setCustomerCallMiniPlayer(next:CustomerCallMiniPlayerSnapshot){
 if(snapshot&&snapshot.errandId===next.errandId&&snapshot.callId===next.callId&&snapshot.runnerName===next.runnerName&&snapshot.status===next.status&&snapshot.duration===next.duration&&snapshot.minimized===next.minimized)return;
 snapshot=next;notify();
}
export function clearCustomerCallMiniPlayer(errandId?:string){if(errandId&&snapshot?.errandId!==errandId)return;if(!snapshot)return;snapshot=null;notify();}
export function useCustomerCallMiniPlayer(){return useSyncExternalStore(subscribe,getCustomerCallMiniPlayer,getCustomerCallMiniPlayer);}
