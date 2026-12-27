import type {BlockRules} from '@/shared/readingSettings';
import {escapeInline,decodeInline,validateInline,inlineTokens,plainInline} from '@/services/translation/inlineProtocol';
interface Binding {tag:string;href?:string;target?:string;text?:string;tree?:HTMLElement}
export interface InlineSnapshot {text:string;bindings:Map<string,Binding>}
const ALLOWED=new Set(['A','STRONG','B','EM','I','S','DEL','SUB','SUP','MARK','ABBR']);
function linkBinding(node:HTMLElement):Binding{
 const binding:Binding={tag:node.tagName.toLowerCase()};
 if(node.tagName==='A'){
  const href=node.getAttribute('href');if(href){try{const url=new URL(href,/^https?:/.test(document.baseURI)?document.baseURI:'https://fluentflow.invalid/');if(['http:','https:','mailto:','tel:'].includes(url.protocol))binding.href=href;}catch{/* unsafe protocol not copied */}}
  binding.target=node.getAttribute('target')==='_blank'?'_blank':undefined;
 }
 return binding;
}
function safeClone(node:HTMLElement):HTMLElement{
 const tag=ALLOWED.has(node.tagName)||['CODE','KBD','SAMP','BR'].includes(node.tagName)?node.tagName.toLowerCase():'span';
 const element=safeElement({...linkBinding(node),tag});
 for(const child of node.childNodes){if(child.nodeType===Node.TEXT_NODE)element.append(document.createTextNode(child.textContent??''));else if(child instanceof HTMLElement&&!['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','INPUT','TEXTAREA'].includes(child.tagName))element.append(safeClone(child));}
 return element;
}
export function captureInline(root:HTMLElement,rules?:BlockRules):InlineSnapshot {
 const bindings=new Map<string,Binding>();let next=1;
 const visit=(node:Node):string=>{
  if(node.nodeType===Node.TEXT_NODE)return escapeInline(node.textContent??'');
  if(!(node instanceof HTMLElement))return '';
  if(node.matches('.lf-trans,.lf-loading,.lf-error'))return '';
  const protectedByRule=[...(rules?.exclude??[]),...(rules?.stayOriginal??[])].some(selector=>{try{return node.matches(selector);}catch{return false;}});
  if(protectedByRule||node.matches('code,kbd,samp,[translate="no"],.notranslate,br')){
   const id=`c${next++}`;bindings.set(id,{tag:'span',tree:safeClone(node)});return `<${id}/>`;
  }
  const children=()=>[...node.childNodes].map(visit).join('');
  if(!ALLOWED.has(node.tagName))return children();
  const id=`x${next++}`;const binding=linkBinding(node);
  bindings.set(id,binding);return `<${id}>${children()}</${id}>`;
 };
 return {text:[...root.childNodes].map(visit).join('').replace(/\s+/g,' ').trim(),bindings};
}
function safeElement(binding:Binding):HTMLElement{
 if(binding.tree)return binding.tree.cloneNode(true) as HTMLElement;
 const element=document.createElement(binding.tag);
 if(binding.href)element.setAttribute('href',binding.href);
 if(binding.target){element.setAttribute('target',binding.target);element.setAttribute('rel','noopener noreferrer');}
 if(binding.text!==undefined)element.textContent=binding.text;return element;
}
export function renderInline(snapshot:InlineSnapshot,translation:string,target:HTMLElement):boolean {
 if(!snapshot.bindings.size){target.textContent=translation;return true;}
 if(!validateInline(snapshot.text,translation)){
  if(inlineTokens(snapshot.text).some(token=>token.startsWith('<c')))return false;
  target.textContent=plainInline(translation);return true;
 }
 const stack:Node[]=[target];const parts=translation.split(/(<\/?x\d+>|<c\d+\/>)/g);
 for(let i=0;i<parts.length;i++){
  const part=parts[i]!;if(i%2===0){stack[stack.length-1]!.appendChild(document.createTextNode(decodeInline(part)));continue;}
  if(part.startsWith('</')){stack.pop();continue;}
  const id=part.replace(/[<>/]/g,'');const binding=snapshot.bindings.get(id);if(!binding)return false;
  const element=safeElement(binding);stack[stack.length-1]!.appendChild(element);if(part.startsWith('<x'))stack.push(element);
 }
 return true;
}
