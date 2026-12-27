import type { Vocabulary, Sentence, AIConversation } from '@/types/models';
import {getDb,STORES} from './db';
export interface BackupData { vocabulary: Vocabulary[]; sentences: Sentence[]; conversations: AIConversation[] }
export interface BackupSummary { added: number; updated: number; skipped: number }
const MAX_BYTES=20*1024*1024;
function object(value: unknown): Record<string,unknown> {
 if(!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('备份记录必须是对象');
 return value as Record<string,unknown>;
}
function text(value:unknown,required=false):string|undefined {
 if(value===undefined&&!required)return undefined;
 if(typeof value!=='string'||value.length>1000000||(required&&!value.trim()))throw new Error('备份包含无效文本');
 return value as string;
}
function timestamp(value:unknown):number {
 if(value===undefined)return 0;
 if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw new Error('备份包含无效时间');
 return value;
}
function base(value:unknown) {
 const v=object(value);
 if(v.tags!==undefined&&(!Array.isArray(v.tags)||v.tags.length>100||!v.tags.every(t=>typeof t==='string'&&t.length<=200)))throw new Error('备份包含无效标签');
 return {id:text(v.id)||crypto.randomUUID(),createdAt:timestamp(v.createdAt),updatedAt:v.updatedAt===undefined?undefined:timestamp(v.updatedAt),tags:(v.tags??[]) as string[]};
}
export function parseBackup(raw:unknown):BackupData {
 if(typeof raw==='string') { if(raw.length>MAX_BYTES)throw new Error('备份超过 20 MB');raw=JSON.parse(raw); }
 const root=object(raw);
 if(JSON.stringify(root).length>MAX_BYTES)throw new Error('备份超过 20 MB');
 if(root.app!==undefined&&!['linguaflow','fluentflow'].includes(String(root.app)))throw new Error('不是 FluentFlow 备份');
 if(root.version!==undefined&&root.version!==1)throw new Error('不支持此备份版本');
 if(!['vocabulary','sentences','conversations'].some(key=>Array.isArray(root[key])))throw new Error('备份没有可导入的数据');
 const array=(key:string):unknown[]=>{const v=root[key]??[];if(!Array.isArray(v)||v.length>20000)throw new Error('备份记录过多或格式不正确');return v;};
 return {
  vocabulary:array('vocabulary').map(raw=>{
   const v=object(raw);const status=v.reviewStatus??'new';
   if(!['new','learning','reviewing','mastered'].includes(String(status)))throw new Error('复习状态无效');
   if(v.cefr!==undefined&&!['A1','A2','B1','B2','C1','C2'].includes(String(v.cefr)))throw new Error('CEFR 无效');
   return {...base(v),word:text(v.word,true)!,translation:text(v.translation,true)!,reviewStatus:status as Vocabulary['reviewStatus'],cefr:v.cefr as Vocabulary['cefr'],
    ipa:text(v.ipa),partOfSpeech:text(v.partOfSpeech),example:text(v.example),exampleTranslation:text(v.exampleTranslation),sourceUrl:text(v.sourceUrl),sourceTitle:text(v.sourceTitle)};
  }),
  sentences:array('sentences').map(raw=>{const v=object(raw);return {...base(v),text:text(v.text,true)!,translation:text(v.translation)??'',notes:text(v.notes),grammar:text(v.grammar),sourceUrl:text(v.sourceUrl),sourceTitle:text(v.sourceTitle)};}),
  conversations:array('conversations').map(raw=>{
   const v=object(raw);if(!Array.isArray(v.messages)||v.messages.length>20000)throw new Error('对话消息无效');
   return {id:text(v.id)||crypto.randomUUID(),title:text(v.title)??'导入的对话',createdAt:timestamp(v.createdAt),updatedAt:timestamp(v.updatedAt),pageUrl:text(v.pageUrl),pageTitle:text(v.pageTitle),
    messages:v.messages.map(raw=>{const m=object(raw);if(!['system','user','assistant'].includes(String(m.role)))throw new Error('对话角色无效');return {role:m.role as 'system'|'user'|'assistant',content:text(m.content)??''};})};
  }),
 };
}
type RecordWithTime={id:string;createdAt:number;updatedAt?:number};
function merge<T extends RecordWithTime>(existing:T[],incoming:T[],key:(v:T)=>string,summary:BackupSummary):T[] {
 const byNatural=new Map(existing.map(v=>[key(v),v]));const ids=new Set(existing.map(v=>v.id));const writes:T[]=[];
 for(const item of incoming){
  const natural=key(item);const old=byNatural.get(natural);
  if(old){
   if((item.updatedAt??item.createdAt)>(old.updatedAt??old.createdAt)){
    const updated={...item,id:old.id};byNatural.set(natural,updated);writes.push(updated);summary.updated++;
   }else summary.skipped++;
  }else{
   const added={...item,id:ids.has(item.id)?crypto.randomUUID():item.id};ids.add(added.id);byNatural.set(natural,added);writes.push(added);summary.added++;
  }
 }
 return writes;
}
function processBackup(data:BackupData,write:boolean):Promise<BackupSummary>{
 return getDb().then(db=>new Promise((resolve,reject)=>{
  const stores=[STORES.vocabulary,STORES.sentences,STORES.conversations];
  const tx=db.transaction(stores,write?'readwrite':'readonly');
  const summary:BackupSummary={added:0,updated:0,skipped:0};
  let failed:unknown;let loaded=0;const current:unknown[][]=[];
  tx.oncomplete=()=>resolve(summary);tx.onerror=()=>reject(failed??tx.error??new Error('备份事务失败'));tx.onabort=()=>reject(failed??tx.error??new Error('备份事务已回滚'));
  stores.forEach((store,index)=>{
   const req=tx.objectStore(store).getAll();
   req.onsuccess=()=>{
    current[index]=req.result;if(++loaded!==stores.length)return;
    try{
     const writes=[
      merge(current[0] as Vocabulary[],data.vocabulary,v=>v.word.trim().toLowerCase(),summary),
      merge(current[1] as Sentence[],data.sentences,v=>v.text.trim().replace(/\s+/g,' '),summary),
      merge(current[2] as AIConversation[],data.conversations,v=>v.id,summary),
     ];
     if(write)writes.forEach((items,i)=>items.forEach(item=>tx.objectStore(stores[i]!).put(item)));
    }catch(err){failed=err;tx.abort();}
   };
  });
 }));
}
export function previewBackup(data:BackupData):Promise<BackupSummary>{return processBackup(data,false);}
export function importBackup(data:BackupData):Promise<BackupSummary>{return processBackup(data,true);}
// Server-side preview tokens bind the validated data, never arbitrary later input.
const previews=new Map<string,{data:BackupData;expires:number}>();
export async function prepareBackup(raw:unknown):Promise<BackupSummary & {token:string}>{
 const data=parseBackup(raw);const summary=await previewBackup(data);const token=crypto.randomUUID();
 for(const [key,v] of previews)if(v.expires<Date.now())previews.delete(key);
 if(previews.size>=5)previews.delete(previews.keys().next().value!);
 previews.set(token,{data,expires:Date.now()+10*60_000});return {...summary,token};
}
export async function commitBackup(token:string):Promise<BackupSummary>{
 const preview=previews.get(token);if(!preview||preview.expires<Date.now())throw new Error('导入预览已过期，请重新选择备份');
 const result=await importBackup(preview.data);previews.delete(token);return result;
}
