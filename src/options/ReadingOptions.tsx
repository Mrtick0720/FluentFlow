import {useState} from 'react';
import {Button,Field,Section,Select,Switch,TextInput} from '@/components/ui';
import type {UserSettings} from '@/shared/settings';
import {validateReadingSettings,type SiteRule,type UserTerm} from '@/shared/readingSettings';
import {COMMON_LANGUAGES} from '@/shared/constants';
const emptyRule=():SiteRule=>({host:'',include:[],exclude:[],stayOriginal:[]});
export function ReadingOptions({settings,onSave}:{settings:UserSettings;onSave:(patch:Partial<UserSettings>)=>Promise<unknown>}){
 const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);
 const [rule,setRule]=useState<SiteRule>(emptyRule);const [oldHost,setOldHost]=useState('');
 const [term,setTerm]=useState<UserTerm>({source:'',target:'',targetLanguage:settings.targetLanguage,domain:''});const [oldTerm,setOldTerm]=useState<number|null>(null);
 const save=async(patch:Partial<UserSettings>)=>{setBusy(true);try{validateReadingSettings(patch,value=>{try{document.querySelector(value);return true;}catch{return false;}});await onSave(patch);setNotice('已保存');return true;}catch(error){setNotice(error instanceof Error?error.message:'保存失败');return false;}finally{setBusy(false);}};
 return <>
  {notice&&<p role="status" className="my-3 text-sm">{notice}</p>}
  <Section title="悬停段落翻译">
   <Switch label="启用修饰键悬停翻译" checked={settings.hoverTranslation.enabled} onChange={enabled=>void save({hoverTranslation:{...settings.hoverTranslation,enabled}})}/>
   <Field label="悬停修饰键" hint="开启后按住此键停留在段落上；输入框和代码区不会触发。">
    <Select value={settings.hoverTranslation.modifier} onChange={e=>void save({hoverTranslation:{...settings.hoverTranslation,modifier:e.target.value as 'Shift'|'Control'|'Alt'}})}>{['Shift','Control','Alt'].map(key=><option key={key}>{key}</option>)}</Select>
   </Field>
  </Section>
  <Section title="站点翻译规则">
   <p className="mb-3 text-sm text-slate-500">按精确域名生效。排除和保持原文优先；额外包含不会绕过输入区等保护。</p>
   {settings.siteRules.map(item=><div key={item.host} className="mb-2 flex gap-2 items-center"><span>{item.host}</span><Button onClick={()=>{setRule(item);setOldHost(item.host);}}>编辑规则</Button><Button disabled={busy} onClick={()=>void save({siteRules:settings.siteRules.filter(value=>value.host!==item.host)})}>删除规则</Button></div>)}
   <Field label="规则域名"><TextInput value={rule.host} placeholder="example.com" onChange={e=>setRule({...rule,host:e.target.value.trim().toLowerCase()})}/></Field>
   {(['include','exclude','stayOriginal']as const).map(key=><Field key={key} label={{include:'额外包含选择器',exclude:'排除选择器',stayOriginal:'保持原文选择器'}[key]} hint="每行一个 CSS 选择器，留空表示不设置。"><textarea className="w-full rounded border p-2 bg-transparent" rows={2} value={rule[key].join('\n')} onChange={e=>setRule({...rule,[key]:e.target.value.split('\n')})}/></Field>)}
   <Button disabled={busy} onClick={()=>{const clean={...rule,include:rule.include.map(v=>v.trim()).filter(Boolean),exclude:rule.exclude.map(v=>v.trim()).filter(Boolean),stayOriginal:rule.stayOriginal.map(v=>v.trim()).filter(Boolean)};void save({siteRules:[...settings.siteRules.filter(item=>item.host!==oldHost&&item.host!==clean.host),clean]}).then(ok=>{if(ok){setRule(emptyRule());setOldHost('');}});}}>保存站点规则</Button>
  </Section>
  <Section title="用户术语表">
   <p className="mb-3 text-sm text-slate-500">你的词条优先于内置和模型译法；指定领域优先于通用词条。</p>
   <div className="max-h-60 overflow-auto">{settings.userGlossary.map((item,index)=><div key={JSON.stringify([item.source,item.targetLanguage,item.domain])} className="mb-2 flex flex-wrap gap-2 items-center"><span>{item.source} → {item.target} · {item.targetLanguage} · {item.domain||'通用'}</span><Button onClick={()=>{setTerm(item);setOldTerm(index);}}>编辑词条</Button><Button disabled={busy} onClick={()=>void save({userGlossary:settings.userGlossary.filter((_,i)=>i!==index)})}>删除词条</Button></div>)}</div>
   <div className="grid grid-cols-2 gap-3"><Field label="术语原文"><TextInput value={term.source} onChange={e=>setTerm({...term,source:e.target.value})}/></Field><Field label="固定译文"><TextInput value={term.target} onChange={e=>setTerm({...term,target:e.target.value})}/></Field>
   <Field label="术语目标语言"><Select value={term.targetLanguage} onChange={e=>setTerm({...term,targetLanguage:e.target.value})}>{COMMON_LANGUAGES.filter(item=>item.code!=='auto').map(item=><option key={item.code} value={item.code}>{item.label}</option>)}</Select></Field>
   <Field label="术语领域"><Select value={term.domain??''} onChange={e=>setTerm({...term,domain:e.target.value})}>{[['','所有领域'],['general','一般文章'],['sports','体育'],['sports.nba','NBA'],['technology','科技'],['programming','编程'],['finance','财经'],['medicine','医学'],['ai_research','AI 研究']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</Select></Field></div>
   <Button disabled={busy} onClick={()=>void save({userGlossary:[...settings.userGlossary.filter((_,index)=>index!==oldTerm),{...term,source:term.source.trim(),target:term.target.trim(),domain:term.domain||undefined}]}).then(ok=>{if(ok){setOldTerm(null);setTerm({source:'',target:'',targetLanguage:settings.targetLanguage,domain:''});}})}>保存术语</Button>
  </Section>
  <Section title="翻译质量修复">
   <Switch label="不变量校验失败时精译修复一次" checked={settings.qualityRepair.enabled} onChange={enabled=>void save({qualityRepair:{...settings.qualityRepair,enabled}})}/>
   <p className="my-2 text-sm text-slate-500">仅对英文到中文检查否定、数字、实体和格式。需配置大模型；每次页面会话有额外调用上限，失败则保留首次译文。</p>
   <Field label="每页最多额外修复段数（0–10）"><input type="number" min={0} max={10} value={settings.qualityRepair.maxPerPage} onChange={e=>void save({qualityRepair:{...settings.qualityRepair,maxPerPage:Number(e.target.value)}})} className="rounded border p-2 bg-transparent"/></Field>
   <Field label="Claude 精译与修复模型"><Select value={settings.repairModel} onChange={e=>void save({repairModel:e.target.value})}><option value="claude-sonnet-5-5">Sonnet 5.5（精译）</option><option value="claude-haiku-5-5">Haiku 5.5（快速）</option>{!['claude-sonnet-5-5','claude-haiku-5-5'].includes(settings.repairModel)&&<option value={settings.repairModel}>{settings.repairModel}</option>}</Select></Field>
  </Section>
 </>;
}
