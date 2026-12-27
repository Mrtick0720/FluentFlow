export interface HoverOptions {modifier:'Shift'|'Control'|'Alt';resolve:(target:HTMLElement)=>HTMLElement|undefined;translate:(element:HTMLElement)=>void}
/** A modifier is an explicit gesture; merely moving over a page sends nothing. */
export class HoverTranslator {
 private target:HTMLElement|null=null;private candidate:HTMLElement|undefined;private held=false;private timer:ReturnType<typeof setTimeout>|undefined;
 constructor(private options:HoverOptions){}
 private clear=()=>{clearTimeout(this.timer);this.timer=undefined;};
 private editing=()=>!!document.activeElement?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
 private schedule=()=>{
  this.clear();if(this.editing()||!this.held||!this.target||this.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),#lf-host'))return;
  const candidate=this.options.resolve(this.target);this.candidate=candidate;if(!candidate)return;
  this.timer=setTimeout(()=>{if(!this.editing()&&this.held&&candidate.isConnected)this.options.translate(candidate);},300);
 };
 private move=(event:PointerEvent)=>{
  const target=event.target instanceof HTMLElement?event.target:null;
  const held=this.options.modifier==='Shift'?event.shiftKey:this.options.modifier==='Control'?event.ctrlKey:event.altKey;
  if(target===this.target&&held===this.held)return;
  if(target&&this.candidate?.contains(target)&&held===this.held){this.target=target;return;}
  this.target=target;this.held=held;this.schedule();
 };
 private down=(event:KeyboardEvent)=>{if(event.key===this.options.modifier&&!event.repeat){if(this.editing()){this.clear();return;}this.held=true;this.schedule();}};
 private up=(event:KeyboardEvent)=>{if(event.key===this.options.modifier){this.held=false;this.clear();}};
 private blur=()=>{this.held=false;this.target=null;this.candidate=undefined;this.clear();};
 start():void {document.addEventListener('pointermove',this.move,{passive:true});document.addEventListener('keydown',this.down);document.addEventListener('keyup',this.up);window.addEventListener('blur',this.blur);}
 stop():void {document.removeEventListener('pointermove',this.move);document.removeEventListener('keydown',this.down);document.removeEventListener('keyup',this.up);window.removeEventListener('blur',this.blur);this.blur();}
}
