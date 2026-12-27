import { expect, it } from 'vitest';
import { TranslationRequests } from '@/background/translationRequests';
const sender=(tab:number,frame=0) => ({id:chrome.runtime.id, tab:{id:tab},frameId:frame,documentId:'doc'} as chrome.runtime.MessageSender);
it('only the originating document can cancel a request',async()=>{
 const requests=new TranslationRequests();let signal:AbortSignal|undefined;let finish!:()=>void;
 const pending=requests.run(sender(1),'request',async s=>{signal=s;await new Promise<void>(r=>finish=r);return 1;});
 requests.cancel(sender(2),'request');expect(signal!.aborted).toBe(false);
 requests.cancel(sender(1),'request');expect(signal!.aborted).toBe(true);finish();await expect(pending).rejects.toMatchObject({name:'AbortError'});
});
it('a cancel received before the translation starts is not lost',async()=>{
 const requests=new TranslationRequests();requests.cancel(sender(1),'early');
 await expect(requests.run(sender(1),'early',async()=>1)).rejects.toMatchObject({name:'AbortError'});
});
