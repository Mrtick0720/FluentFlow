import {expect,it} from 'vitest';
import {validateReadingSettings,termsFor} from '@/shared/readingSettings';
import {migrateSettings,DEFAULT_SETTINGS} from '@/shared/settings';
it('migrates old settings with opt-in hover, bounded repair and empty rules/terms',()=>{
 const settings=migrateSettings({targetLanguage:'ja'});expect(settings.hoverTranslation.enabled).toBe(false);expect(settings.siteRules).toEqual([]);expect(settings.userGlossary).toEqual([]);expect(settings.qualityRepair.maxPerPage).toBe(5);expect(settings.targetLanguage).toBe('ja');
});
it('validates rule shapes and editor-provided selector syntax',()=>{
 expect(()=>validateReadingSettings({siteRules:[{host:'https://bad.test',include:[],exclude:[],stayOriginal:[]}]})).toThrow();
 expect(()=>validateReadingSettings({siteRules:[{host:'good.test',include:['['],exclude:[],stayOriginal:[]}]},()=>false)).toThrow();
 expect(()=>validateReadingSettings({qualityRepair:{enabled:true,maxPerPage:999}})).toThrow();
});
it('applies domain-specific user terms only to matching target languages',()=>{
 const settings={...DEFAULT_SETTINGS,userGlossary:[{source:'alignment',target:'对齐',targetLanguage:'zh-CN'},{source:'alignment',target:'校准',targetLanguage:'zh-CN',domain:'finance'},{source:'alignment',target:'整列',targetLanguage:'ja'}]};
 expect(termsFor(settings,'finance','zh-CN')).toEqual({alignment:'校准'});expect(termsFor(settings,'general','zh-CN')).toEqual({alignment:'对齐'});expect(termsFor(settings,'general','ja')).toEqual({alignment:'整列'});
});
