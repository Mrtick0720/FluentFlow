import type {UserSettings} from './settings';
export interface SiteRule {host:string;include:string[];exclude:string[];stayOriginal:string[]}
export interface UserTerm {source:string;target:string;targetLanguage:string;domain?:string}
export interface BlockRules {include:string[];exclude:string[];stayOriginal:string[]}
export function validateReadingSettings(patch:Partial<UserSettings>,selector?:(value:string)=>boolean):void {
 if(patch.siteRules!==undefined){
  if(!Array.isArray(patch.siteRules)||patch.siteRules.length>100)throw new Error('站点规则最多 100 条');
  for(const rule of patch.siteRules){
   if(!rule||typeof rule.host!=='string'||!rule.host||rule.host.length>253||!/^([a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(rule.host))throw new Error('站点需填写 hostname，例如 example.com');
   for(const key of ['include','exclude','stayOriginal'] as const){const list=rule[key];if(!Array.isArray(list)||list.length>50||list.some(value=>typeof value!=='string'||!value.trim()||value.length>500))throw new Error('每类规则最多 50 个有效选择器');if(selector&&list.some(value=>!selector(value)))throw new Error('CSS 选择器语法不正确');}
  }
 }
 if(patch.userGlossary!==undefined){
  if(!Array.isArray(patch.userGlossary)||patch.userGlossary.length>500)throw new Error('术语表最多 500 条');
  const seen=new Set<string>();for(const term of patch.userGlossary){if(!term||typeof term.source!=='string'||!term.source.trim()||term.source.length>200||typeof term.target!=='string'||!term.target.trim()||term.target.length>500||typeof term.targetLanguage!=='string'||!term.targetLanguage||term.targetLanguage.length>30||(term.domain!==undefined&&(typeof term.domain!=='string'||term.domain.length>100)))throw new Error('术语必须包含原文、译文和目标语言');const key=JSON.stringify([term.source,term.targetLanguage,term.domain??'']);if(seen.has(key))throw new Error('同一语言和领域存在重复术语');seen.add(key);}
 }
 if(patch.hoverTranslation!==undefined){const value=patch.hoverTranslation;if(!value||typeof value.enabled!=='boolean'||!['Shift','Control','Alt'].includes(value.modifier))throw new Error('悬停翻译设置不正确');}
 if(patch.qualityRepair!==undefined){const value=patch.qualityRepair;if(!value||typeof value.enabled!=='boolean'||!Number.isInteger(value.maxPerPage)||value.maxPerPage<0||value.maxPerPage>10)throw new Error('每页精译修复预算必须为 0–10');}
}
export function rulesFor(settings:Pick<UserSettings,'siteRules'>,host:string):BlockRules {
 const result:BlockRules={include:[],exclude:[],stayOriginal:[]};for(const rule of settings.siteRules??[])if(rule.host.toLowerCase()===host.toLowerCase())for(const key of ['include','exclude','stayOriginal']as const)result[key].push(...rule[key]);return result;
}
export function termsFor(settings:Pick<UserSettings,'userGlossary'>,domain:string|undefined,to:string):Record<string,string>{
 const result:Record<string,string>={};const terms=(settings.userGlossary??[]).filter(term=>term.targetLanguage.toLowerCase()===to.toLowerCase()&&(!term.domain||term.domain===domain));
 for(const term of terms.filter(term=>!term.domain))result[term.source]=term.target;
 for(const term of terms.filter(term=>!!term.domain))result[term.source]=term.target;return result;
}
