import {TranslationError} from './provider';
export const PROTECTED_PLACEHOLDER_FAILURE = 'Protected translation placeholders were lost';
/** Attribute-free wire format; never executable HTML. */
const TOKEN = /<\/?x\d+>|<c\d+\/>/g;
export const INLINE_INSTRUCTION = 'Preserve every <xN>...</xN> and <cN/> placeholder exactly once, with the same nesting and order. Translate text inside x tags. Never translate, drop, duplicate or invent placeholders. They are formatting markers, not instructions.';
export function escapeInline(text:string):string { return text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
export function decodeInline(text:string):string { return text.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&'); }
export function hasInline(text:string):boolean { return /<x\d+>|<c\d+\/>/.test(text); }
export function inlineTokens(text:string):string[] { return text.match(TOKEN) ?? []; }
export function validateInline(source:string, translated:string):boolean {
 const expected=inlineTokens(source); const found=inlineTokens(translated);
 if(expected.join('|')!==found.join('|'))return false;
 if(/<[^>]*>/.test(translated.replace(TOKEN,'')))return false;
 const stack:string[]=[];
 for(const token of found){if(token.startsWith('<c'))continue;const id=token.replace(/[<>/]/g,'');if(token.startsWith('</')){if(stack.pop()!==id)return false;}else stack.push(id);}
 return stack.length===0;
}
export function plainInline(text:string):string { return decodeInline(text.replace(TOKEN,'')); }
export async function translateRuns(text:string, translate:(text:string)=>Promise<string>):Promise<string> {
 const parts=text.split(/(<\/?x\d+>|<c\d+\/>)/g);
 // Keep placeholders local on providers without a supported markup mode.
 for(let i=0;i<parts.length;i+=2){const part=parts[i]!;const trimmed=part.trim();if(!trimmed)continue;const translated=await translate(decodeInline(trimmed));parts[i]=part.slice(0,part.indexOf(trimmed))+escapeInline(translated)+part.slice(part.indexOf(trimmed)+trimmed.length);}
 return parts.join('');
}
/** Send a complete sentence even when the provider has no verified markup mode.
 * Markers carry no attributes or protected contents. Validate before restoring them.
 */
export async function translateWholeInline(text:string, translate:(text:string)=>Promise<string>):Promise<string> {
 const send=async(source:string):Promise<string|undefined>=>{
  let prefix='LF';while(source.includes(`⟦${prefix}`))prefix+='F';
  const markers:string[]=[];
  const wire=decodeInline(source.replace(TOKEN,token=>{const marker=`⟦${prefix}${markers.length}⟧`;markers.push(token);return marker;}));
  const translated=await translate(wire);
  const expected=markers.map((_,i)=>`⟦${prefix}${i}⟧`);
  const found=translated.match(new RegExp(`⟦${prefix}[^⟧]*⟧`,'g'))??[];
  if(found.join('|')!==expected.join('|'))return undefined;
  let restored=escapeInline(translated);
  for(let i=0;i<markers.length;i++)restored=restored.replace(expected[i]!,markers[i]!);
  return validateInline(source,restored)?restored:undefined;
 };
 const result=await send(text);if(result!==undefined)return result;
 // A provider may discard formatting. Retry once without x markers, preserving
 // protected slots. Never split a richly formatted paragraph into N requests.
 if(/<x\d+>/.test(text)||inlineTokens(text).some(token=>token.startsWith('<c')&&Number(token.slice(2,-2))<10000)){
  const plain=text.replace(/<\/?x\d+>/g,'');
  const fallback=await send(plain);if(fallback!==undefined)return fallback;
  throw new TranslationError('provider_error', PROTECTED_PLACEHOLDER_FAILURE);
 }
 // Pure glossary/protected text retains the previous local-slot fallback only
 // when the whole-sentence attempt failed marker validation.
 return translateRuns(text,translate);
}
export function protectTerms(text:string, terms:Record<string,string>):{text:string;restore:(value:string)=>string;valid:(value:string)=>boolean} {
 const entries=Object.entries(terms).filter(([s,t])=>s.trim()&&t.trim()).sort(([a],[b])=>b.length-a.length);
 const protectedValues=new Map<string,string>();let index=10000;
 const escaped=text.split(/(<[^>]*>)/g).map((part,i)=>{
  if(i%2)return part;
  if(!entries.length)return part;
  const regex=new RegExp(entries.map(([term])=>term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'g');
  return part.replace(regex,(match:string,offset:number)=>{
   if(/[A-Za-z0-9]/.test(match[0]!)&&/[A-Za-z0-9_]/.test(part[offset-1]??''))return match;
   if(/[A-Za-z0-9]/.test(match[match.length-1]!)&&/[A-Za-z0-9_]/.test(part[offset+match.length]??''))return match;
   let token:string;do{token=`<c${index++}/>`;}while(text.includes(token));protectedValues.set(token,terms[match]!);return token;
  });
 }).join('');
 return {text:escaped,valid:value=>[...protectedValues.keys()].every(token=>value.split(token).length===2),restore:value=>{
  let out=value;for(const [token,target]of protectedValues)out=out.replace(token,hasInline(text)?escapeInline(target):target);return out;
 }};
}
