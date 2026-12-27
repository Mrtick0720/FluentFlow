import {afterEach,expect,it,vi} from 'vitest';
import {GoogleProvider} from '@/services/translation/google';
import {AzureProvider} from '@/services/translation/azure';
import {protectTerms} from '@/services/translation/inlineProtocol';
afterEach(()=>vi.unstubAllGlobals());
for(const engine of ['google','azure'] as const){
 const provider=()=>engine==='google'?new GoogleProvider():new AzureProvider();
 function mock(transform:(text:string)=>string){
  const sent:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:URL,init:RequestInit)=>{
   const texts=engine==='google'?[url.searchParams.get('q')!]:JSON.parse(init.body as string).map((v:{Text:string})=>v.Text);
   sent.push(...texts);
   return new Response(JSON.stringify(engine==='google'?[[[transform(texts[0])]]]:texts.map((text:string)=>({translations:[{text:transform(text)}]}))));
  }));return sent;
 }
 it(`${engine} sends glossary sentences whole in one request and enforces the target term`,async()=>{
  const sent=mock(text=>text.replace('The new ','新的 ').replace(' model is very good at reasoning.',' 模型非常善于推理。'));
  const shield=protectTerms('The new AI model is very good at reasoning.',{AI:'人工智能'});
  const [value]=await provider().translate({texts:[shield.text],from:'en',to:'zh-CN'},{apiKey:'mock-key'});
  expect(sent).toHaveLength(1);expect(sent[0]).toMatch(/^The new .+ model is very good at reasoning\.$/);
  expect(sent[0]).not.toMatch(/<c\d+\/>/);expect(shield.valid(value!)).toBe(true);
  expect(shield.restore(value!)).toBe('新的 人工智能 模型非常善于推理。');
 });
 it(`${engine} translates five links with one whole-paragraph request`,async()=>{
  const sent=mock(text=>text.replace('Read ','阅读 '));
  const text='Read <x1>one</x1>, <x2>two</x2>, <x3>three</x3>, <x4>four</x4> and <x5>five</x5> today.';
  const [value]=await provider().translate({texts:[text],from:'en',to:'zh-CN'},{apiKey:'mock-key'});
  expect(sent).toHaveLength(1);expect(sent[0]).toContain('today.');expect(value).toBe(text.replace('Read ','阅读 '));
 });
 it(`${engine} falls back to one plain paragraph if formatting markers are lost`,async()=>{
  const sent=mock(text=>text.replace(/⟦[^⟧]*⟧/g,''));
  const [value]=await provider().translate({texts:['Read <x1>one</x1> and <x2>two</x2> today.'],from:'en',to:'zh-CN'},{apiKey:'mock-key'});
  expect(sent.length).toBeLessThanOrEqual(2);expect(value).toBe('Read one and two today.');
 });
 it(`${engine} retains glossary enforcement when opaque tokens are discarded`,async()=>{
  const sent=mock(text=>text.replace(/⟦[^⟧]*⟧/g,''));
  const shield=protectTerms('The new AI model is very good at reasoning.',{AI:'人工智能'});
  const [value]=await provider().translate({texts:[shield.text],from:'en',to:'zh-CN'},{apiKey:'mock-key'});
  expect(sent[0]).toMatch(/^The new .+ model is very good at reasoning\.$/);
  expect(shield.valid(value!)).toBe(true);expect(shield.restore(value!)).toContain('人工智能');
 });
 it(`${engine} never drops protected code slots when both whole-paragraph attempts fail`,async()=>{
  const sent=mock(text=>text.replace(/⟦[^⟧]*⟧/g,''));
  await expect(provider().translate({texts:['Read <x1>the guide</x1> <c2/> today.'],from:'en',to:'zh-CN'},{apiKey:'mock-key'})).rejects.toThrow('placeholders');
  expect(sent).toHaveLength(2);
 });
 it(`${engine} avoids collisions with literal opaque-looking text`,async()=>{
  mock(text=>text);
  const text='Keep ⟦LF0⟧ literal and <x1>this link</x1>.';
  expect(await provider().translate({texts:[text],from:'en',to:'zh-CN'},{apiKey:'mock-key'})).toEqual([text]);
 });

 it(`${engine} bounds lost code-only markers without splitting the paragraph`,async()=>{
  const sent=mock(text=>text.replace(/⟦[^⟧]*⟧/g,''));
  await expect(provider().translate({texts:['Use <c1/> then <c2/> then <c3/> today.'],from:'en',to:'zh-CN'},{apiKey:'mock-key'})).rejects.toThrow('placeholders');
  expect(sent.length).toBeLessThanOrEqual(2);
 });

}
