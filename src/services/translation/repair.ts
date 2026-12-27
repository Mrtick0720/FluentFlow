import {checkInvariants} from './invariants';
import {plainInline,hasInline,validateInline} from './inlineProtocol';
import type {EntityMap} from './entityMemory';
export type RepairOutcome='attempted'|'improved'|'failed'|'skipped';
export interface RepairInput {text:string;translation:string;from:string;to:string;enabled:boolean;available:boolean;known?:EntityMap;signal?:AbortSignal;run:()=>Promise<string>}
export class QualityRepairBudget {
 private counts={attempted:0,improved:0,failed:0,skipped:0};
 constructor(private max:number,private record?:(outcome:RepairOutcome)=>void){}
 summary(){return {...this.counts};}
 private bump(outcome:RepairOutcome){this.counts[outcome]++;this.record?.(outcome);}
 async repair(input:RepairInput):Promise<string>{
  input.signal?.throwIfAborted();
  const language=(input.from==='auto'||/^en(?:-|$)/i.test(input.from))&&/^zh(?:-|$)/i.test(input.to);
  if(!input.enabled||!language||!input.translation.trim())return input.translation;
  const valid=(value:string)=>!!value.trim()&&checkInvariants(plainInline(input.text),plainInline(value),input.known).passed&&(!hasInline(input.text)||validateInline(input.text,value));
  if(valid(input.translation))return input.translation;
  if(!input.available||this.counts.attempted>=this.max){this.bump('skipped');return input.translation;}
  this.bump('attempted'); // Reserved synchronously: concurrent batches share one budget.
  try{const candidate=await input.run();input.signal?.throwIfAborted();if(valid(candidate)){this.bump('improved');return candidate;}this.bump('failed');return input.translation;}
  catch(error){if(input.signal?.aborted)throw input.signal.reason;this.bump('failed');return input.translation;}
 }
}
