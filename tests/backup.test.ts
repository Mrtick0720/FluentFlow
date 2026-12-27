import {beforeEach,expect,it,vi} from 'vitest';
import {parseBackup,previewBackup,importBackup} from '@/services/storage/backup';
import {__resetDbForTests,idb,STORES} from '@/services/storage/db';
import {toCsv} from '@/utils/csv';
beforeEach(async()=>{await __resetDbForTests();});
const vocab={id:'word',word:'Hello',translation:'你好',createdAt:1,tags:[],reviewStatus:'new'};
const sentence={id:'sentence',text:'A sentence',translation:'一个句子',createdAt:1,tags:[]};
const chat={id:'chat',title:'Conversation',messages:[{role:'user',content:'hello'}],createdAt:1,updatedAt:1};
const data=()=>({app:'linguaflow',version:1,vocabulary:[vocab],sentences:[sentence],conversations:[chat]});
it('imports legacy backup idempotently and restores conversations',async()=>{
 const parsed=parseBackup(data());expect((await previewBackup(parsed)).added).toBe(3);
 expect((await importBackup(parsed)).added).toBe(3);
 expect((await importBackup(parsed)).skipped).toBe(3);
 expect(await idb.count(STORES.sentences)).toBe(1);expect(await idb.count(STORES.conversations)).toBe(1);
});
it('rejects invalid later records before writing any earlier ones',async()=>{
 expect(()=>parseBackup({...data(),sentences:[sentence,{text:3}]})).toThrow();
 expect(await idb.count(STORES.vocabulary)).toBe(0);
 expect(()=>parseBackup({app:'other',version:1})).toThrow();
 expect(()=>parseBackup({version:999,vocabulary:[]})).toThrow();
});
it('preserves newer local records and handles colliding IDs without replacing a different word',async()=>{
 await idb.put(STORES.vocabulary,{...vocab,translation:'本地更新',updatedAt:10});
 await importBackup(parseBackup({...data(),vocabulary:[{...vocab,word:'hello',translation:'旧译文'},{...vocab,word:'World',translation:'世界'}]}));
 const words=await idb.getAll<any>(STORES.vocabulary);expect(words).toHaveLength(2);expect(words.find(w=>w.word==='Hello').translation).toBe('本地更新');
});
it('rolls back the complete multi-store transaction if any write fails',async()=>{
 const put=IDBObjectStore.prototype.put;
 const spy=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,...args:Parameters<typeof put>){if(this.name===STORES.sentences)throw new Error('simulated write failure');return put.apply(this,args);});
 try{await expect(importBackup(parseBackup(data()))).rejects.toThrow();}finally{spy.mockRestore();}
 expect(await idb.count(STORES.vocabulary)).toBe(0);expect(await idb.count(STORES.conversations)).toBe(0);
});
it('CSV protects formulas and escapes carriage return, quotes and line feed',()=>{
 expect(toCsv([['=SUM(A1)', '@evil', 'a\rb', 'a"b', 'line\nend']])).toBe(`'=SUM(A1),'@evil,"a\rb","a""b","line\nend"`);
});
