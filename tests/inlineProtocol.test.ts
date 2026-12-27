import {expect,it,vi} from 'vitest';
import {TranslationService} from '@/services/translation/service';
import {ProviderRegistry} from '@/services/translation/registry';
import {riskStats} from '@/services/translation/riskStats';
import {updateSettings} from '@/services/storage/settingsStore';
import {DeepLProvider} from '@/services/translation/deepl';
import {validateInline,translateRuns,escapeInline,plainInline,protectTerms} from '@/services/translation/inlineProtocol';
it('validates complete nested tags and rejects loss, duplication, reordering, attributes and injected tags',()=>{
 const source='Hi <x1>one <x2>two</x2></x1> <c3/>';
 expect(validateInline(source,'你好<x1>一<x2>二</x2></x1><c3/>')).toBe(true);
 for(const bad of ['你好','<x1>一</x1><x2>二</x2><c3/>','<x1 onclick="x">一<x2>二</x2></x1><c3/>','<script>x</script>'+source,source+'<c3/>'])expect(validateInline(source,bad)).toBe(false);
});
it('conservative provider path translates only text runs and preserves placeholders',async()=>{
 const calls:string[]=[];const result=await translateRuns('A <x1>link</x1> <c2/>',async text=>{calls.push(text);return '译'+text;});
 expect(result).toBe('译A <x1>译link</x1> <c2/>');expect(calls).toEqual(['A','link']);
});
it('escapes literal markup and shields longest whole-word glossary terms',()=>{
 expect(escapeInline('a < b & c')).toBe('a &lt; b &amp; c');expect(plainInline('Hi <x1>world</x1> &amp; all')).toBe('Hi world & all');
 const protectedText=protectTerms('OpenAI and AI, not AIR.',{OpenAI:'开放智能',AI:'人工智能'});
 expect(protectedText.text).not.toContain('OpenAI');expect(protectedText.text).toContain('AIR');expect(protectedText.restore(protectedText.text)).toBe('开放智能 and 人工智能, not AIR.');
});

it('uses valid XML for mixed DeepL batches and canonicalizes harmless placeholder whitespace',async()=>{
 const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({translations:[{text:'<lf>译<x1>文</x1><c2 /></lf>'},{text:'<lf>a &lt; b &amp; c</lf>'}]})));vi.stubGlobal('fetch',fetcher);
 try{const result=await new DeepLProvider().translate({texts:['Read <x1>this</x1><c2/>','a < b & c'],from:'en',to:'zh-CN'},{apiKey:'fake:fx'});const body=JSON.parse(fetcher.mock.calls[0]![1].body);expect(body.tag_handling).toBe('xml');expect(body.text[1]).toBe('<lf>a &lt; b &amp; c</lf>');expect(result).toEqual(['译<x1>文</x1><c2/>','a < b & c']);}finally{vi.unstubAllGlobals();}
});

it('measures rich text risk without treating safe formatting tags as source code',async()=>{
 riskStats.reset();await updateSettings({cache:{enabled:false,ttlHours:1}});
 const registry=new ProviderRegistry().register({id:'google',displayName:'mock',requiresKey:false,translate:async()=>['<x1>球队</x1>']});
 await new TranslationService(registry).translate({texts:['He never left <x1>these two teams</x1> despite their many requests.'],from:'en',to:'zh-CN',kind:'page',provider:'google'});
 expect(riskStats.summary().skipped.code).toBeUndefined();expect(riskStats.summary().byLevel.low).toBe(1);expect(riskStats.summary().invariantFailures.missing_negation).toBe(1);
});
