import {timingSafeEqual} from 'node:crypto';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {pathToFileURL} from 'node:url';

const voices={
 'zh-CN':'zh-CN-XiaoxiaoNeural','en-US':'en-US-JennyNeural',
 'en-GB':'en-GB-SoniaNeural','en-AU':'en-AU-NatashaNeural','ms-MY':'ms-MY-YasminNeural',
};
export function buildSsml(text,lang) {
 if(!voices[lang]) throw new Error('Unsupported language');
 const safe=text.replace(/[<>&"']/g,char=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[char]));
 return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${voices[lang]}"><prosody rate="-10%">${safe}</prosody></voice></speak>`;
}
export function readAzureConfig(file) {
 const env=parseEnv(readFileSync(file,'utf8'));
 return {key:env.AZURE_SPEECH_KEY?.trim(),region:env.AZURE_SPEECH_REGION?.trim()};
}
export function createSpeechServer({config,allowedExtensionIds,token,fetchImpl=fetch,maxPerMinute=60}) {
 if(!config.key || !/^[a-z][a-z0-9-]{0,50}$/.test(config.region??'')) throw new Error('Azure Speech key or region missing');
 if(typeof token!=='string'||token.length<16)throw new Error('Bridge authentication missing');
 const expectedAuth=Buffer.from(`Bearer ${token}`);
 const allowed=new Set(allowedExtensionIds);
 const cache=new Map();let cacheBytes=0;const inflight=new Map();let active=0,windowStart=Date.now(),requests=0;
 async function synthesize(text,lang) {
  const key=JSON.stringify([lang,text]);
  const hit=cache.get(key);if(hit){cache.delete(key);cache.set(key,hit);return hit;}
  if(inflight.has(key))return inflight.get(key);
  if(active>=2)throw Object.assign(new Error('Busy'),{status:429});
  active++;
  const pending=(async()=>{
   const response=await fetchImpl(`https://${config.region}.tts.speech.microsoft.com/cognitiveservices/v1`,{
    method:'POST',headers:{'Ocp-Apim-Subscription-Key':config.key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':'audio-24khz-96kbitrate-mono-mp3','User-Agent':'FluentFlow-Speech'},
    body:buildSsml(text,lang),signal:AbortSignal.timeout(12000),
   });
   if(!response.ok)throw new Error('Azure synthesis failed');
   const audio=Buffer.from(await response.arrayBuffer());
   if(!audio.length || audio.length>2*1024*1024)throw new Error('Invalid audio');
   cache.set(key,audio);cacheBytes+=audio.length;while(cache.size>50||cacheBytes>10*1024*1024){const oldest=cache.keys().next().value;cacheBytes-=cache.get(oldest).length;cache.delete(oldest);}
   return audio;
  })().finally(()=>{active--;inflight.delete(key);});
  inflight.set(key,pending);return pending;
 }
 const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin;
  const client=req.headers['x-fluentflow-client'];
  const originId=typeof origin==='string'&&origin.startsWith('chrome-extension://')?origin.slice('chrome-extension://'.length):null;
  const preflight=req.method==='OPTIONS';
  const providedAuth=Buffer.from(typeof req.headers.authorization==='string'?req.headers.authorization:'');
  const validToken=providedAuth.length===expectedAuth.length&&timingSafeEqual(providedAuth,expectedAuth);
  const authorized=(preflight||validToken)&&(!origin||allowed.has(originId)) && (preflight?!!originId:typeof client==='string'&&allowed.has(client)&&(!origin||client===originId));
  const reply=(status,message)=>{if(!res.headersSent){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:message}));}};
  if(!authorized){reply(403,'仅允许 FluentFlow 插件访问');req.resume();return;}
  res.setHeader('Vary','Origin');
  if(origin)res.setHeader('Access-Control-Allow-Origin',origin);
  if(preflight){res.writeHead(204,{'Access-Control-Allow-Methods':'POST, GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-FluentFlow-Client, Authorization'});res.end();return;}
  if(req.method==='GET'&&req.url==='/health'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({ok:true,voice:'zh-CN-XiaoxiaoNeural'}));return;}
  if(req.method!=='POST'||req.url!=='/speech'){reply(404,'接口不存在');req.resume();return;}
  if(!req.headers['content-type']?.startsWith('application/json')){reply(400,'请求格式不正确');req.resume();return;}
  try {
   let size=0;const chunks=[];
   for await(const chunk of req){size+=chunk.length;if(size>8192)throw Object.assign(new Error('Too long'),{status:400});chunks.push(chunk);}
   let payload;try{payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{reply(400,'请求格式不正确');return;}
   const text=typeof payload?.text==='string'?payload.text.trim():'';
   const lang=payload?.lang;
   if(!text||Array.from(text).length>500||!Object.hasOwn(voices,lang)||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)){reply(400,'请输入500字以内的朗读内容并选择支持的语言');return;}
   if(Date.now()-windowStart>=60000){windowStart=Date.now();requests=0;}
   if(++requests>maxPerMinute){reply(429,'朗读请求较多，请稍后再试');return;}
   const audio=await synthesize(text,lang);
   if(res.destroyed)return;
   res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Length':audio.length,'Cache-Control':'no-store'});res.end(audio);
  }catch(error){reply(error?.status===429?429:error?.status===400?400:502,'微软语音暂时不可用，请稍后重试');}
 });
 server.requestTimeout=15000;server.headersTimeout=10000;
 return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const config=readAzureConfig(process.env.FLUENTFLOW_AZURE_ENV_FILE);
  const allowedExtensionIds=(process.env.FLUENTFLOW_EXTENSION_IDS??'').split(',').filter(id=>/^[a-p]{32}$/.test(id));
  if(!allowedExtensionIds.length)throw new Error('Extension identity missing');
  const port=Number(process.env.FLUENTFLOW_SPEECH_PORT??19189);
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid port');
  const token=JSON.parse(readFileSync(process.env.FLUENTFLOW_AUTH_FILE,'utf8')).token;
  createSpeechServer({config,allowedExtensionIds,token}).listen(port,'127.0.0.1',()=>console.log(`FluentFlow Microsoft Speech ready on 127.0.0.1:${port}`));
 }catch{console.error('FluentFlow 语音服务未启动：请检查凭据文件、区域和插件身份配置。');process.exitCode=1;}
}
