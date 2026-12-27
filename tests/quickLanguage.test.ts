import {expect,it} from 'vitest';
import {detectQuickLanguage,defaultQuickTarget} from '../src/shared/quickLanguage';
it.each([['你好','zh-CN','en'],['Dia di tandas lagi boss','ms','zh-CN'],['Saya nak makan','ms','zh-CN'],['Hello boss','en','zh-CN']])('routes %s', (text,source,target)=>{
 expect(detectQuickLanguage(text)).toBe(source);
 expect(defaultQuickTarget(source)).toBe(target);
});
