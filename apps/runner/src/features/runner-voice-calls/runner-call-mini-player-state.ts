import { useSyncExternalStore } from "react";
export type RunnerCallMiniPlayerSnapshot = { jobId:string; callId:string; customerName:string; status:string; duration:string; minimized:boolean };
let snapshot:RunnerCallMiniPlayerSnapshot|null=null;
const listeners=new Set<()=>void>();
function subscribe(listener:()=>void){listeners.add(listener);return()=>listeners.delete(listener);}
function notify(){for(const listener of listeners)listener();}
export function getRunnerCallMiniPlayer(){return snapshot;}
export function setRunnerCallMiniPlayer(next:RunnerCallMiniPlayerSnapshot){
 if(snapshot&&snapshot.jobId===next.jobId&&snapshot.callId===next.callId&&snapshot.customerName===next.customerName&&snapshot.status===next.status&&snapshot.duration===next.duration&&snapshot.minimized===next.minimized)return;
 snapshot=next;notify();
}
export function clearRunnerCallMiniPlayer(jobId?:string){if(jobId&&snapshot?.jobId!==jobId)return;if(!snapshot)return;snapshot=null;notify();}
export function useRunnerCallMiniPlayer(){return useSyncExternalStore(subscribe,getRunnerCallMiniPlayer,getRunnerCallMiniPlayer);}
