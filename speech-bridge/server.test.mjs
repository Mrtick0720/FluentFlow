import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechServer, buildSsml} from './server.mjs';

const client='iajeaielbjfhlmphkcdglgjoblnngjej';
const token='mock-bridge-token-not-real';
const headers={authorization:`Bearer ${token}`,'content-type':'application/json','x-fluentflow-client':client,origin:`chrome-extension://${client}`};
const config={key:'mock-not-real',region:'eastasia'};
async function withServer(run, overrides={}) {
 let calls=0;const seen=[];
 const server=createSpeechServer({config,allowedExtensionIds:[client],token,fetchImpl:async(url,init)=>{calls++;seen.push({url,body:init.body});return new Response(new Uint8Array([73,68,51,1]),{headers:{'content-type':'audio/mpeg'}});},...overrides});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {await run(`http://127.0.0.1:${server.address().port}`,()=>calls,seen);} finally {await new Promise(resolve=>server.close(resolve));}
}
test('escapes SSML and uses Xiaoxiao at the Zhevia rate',()=>{
 const ssml=buildSsml('<你好&>', 'zh-CN');assert.match(ssml,/zh-CN-XiaoxiaoNeural/);assert.match(ssml,/rate="-10%"/);assert.match(ssml,/&lt;你好&amp;&gt;/);
});
test('rejects arbitrary web origins and missing client before contacting Azure',()=>withServer(async(base,calls)=>{
 for(const h of [{...headers,origin:'https://evil.example'},{origin:`chrome-extension://${client}`}, {'x-fluentflow-client':'other'}]) {
  assert.equal((await fetch(base+'/speech',{method:'POST',headers:h,body:'{"text":"你好","lang":"zh-CN"}'})).status,403);
 }
 assert.equal((await fetch(base+'/speech',{method:'POST',headers:{...headers,authorization:'Bearer fake'},body:'{"text":"你好","lang":"zh-CN"}'})).status,403);
 assert.equal((await fetch(base+'/speech',{method:'POST',headers:{'content-type':'application/json','x-fluentflow-client':client},body:'{"text":"你好","lang":"zh-CN"}'})).status,403);
 assert.equal(calls(),0);
}));
test('synthesizes for own extension and caches without exposing credentials',()=>withServer(async(base,calls,seen)=>{
 for(let i=0;i<2;i++) {const res=await fetch(base+'/speech',{method:'POST',headers,body:JSON.stringify({text:'你好',lang:'zh-CN'})});assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'audio/mpeg');assert.equal((await res.arrayBuffer()).byteLength,4);}
 assert.equal(calls(),1);assert.match(seen[0].url,/eastasia\.tts\.speech\.microsoft\.com/);assert.ok(!seen[0].body.includes(config.key));
}));
test('validates lengths, languages and JSON before synthesis',()=>withServer(async(base,calls)=>{
 for(const body of ['{',JSON.stringify({text:' ',lang:'zh-CN'}),JSON.stringify({text:'字'.repeat(501),lang:'zh-CN'}),JSON.stringify({text:'你好',lang:'other'})]) assert.equal((await fetch(base+'/speech',{method:'POST',headers,body})).status,400);
 assert.equal(calls(),0);
}));
test('does not expose Azure errors or keys',()=>withServer(async(base)=>{
 const res=await fetch(base+'/speech',{method:'POST',headers,body:'{"text":"你好","lang":"zh-CN"}'});assert.equal(res.status,502);assert.ok(!(await res.text()).includes('mock-not-real'));
},{fetchImpl:async()=>{throw new Error('mock-not-real');}}));
test('rate limits trusted requests before extra Azure usage',()=>withServer(async(base,calls)=>{
 const request=()=>fetch(base+'/speech',{method:'POST',headers,body:'{"text":"你好","lang":"zh-CN"}'});
 assert.equal((await request()).status,200);assert.equal((await request()).status,429);assert.equal(calls(),1);
},{maxPerMinute:1}));
