import {expect,it,vi} from 'vitest';
import {QualityRepairBudget} from '@/services/translation/repair';
it('reserves a shared budget before awaiting and accepts only invariant-safe candidates',async()=>{
 const budget=new QualityRepairBudget(1);const run=vi.fn().mockResolvedValue('他从未离开这两支球队。');
 const first=await budget.repair({text:'He never left these two teams.',translation:'他离开了球队。',from:'en',to:'zh-CN',enabled:true,available:true,run});
 expect(first).toBe('他从未离开这两支球队。');expect(budget.summary().improved).toBe(1);
 const second=await budget.repair({text:'He never left these two teams.',translation:'他离开了球队。',from:'en',to:'zh-CN',enabled:true,available:true,run});expect(second).toBe('他离开了球队。');expect(run).toHaveBeenCalledTimes(1);
});
it('does not call an unconfigured model, unsupported language or already valid text',async()=>{
 const budget=new QualityRepairBudget(5);const run=vi.fn();
 for(const opts of [{available:false,to:'zh-CN',translation:'球队'}, {available:true,to:'ja',translation:'チーム'}, {available:true,to:'zh-CN',translation:'他从未离开这两支球队。'}])await budget.repair({text:'He never left these two teams.',from:'en',enabled:true,run,...opts});
 expect(run).not.toHaveBeenCalled();
});
it('retains original result on failed checks, network errors and cancelled work',async()=>{
 const budget=new QualityRepairBudget(5);const base={text:'He never left these two teams.',translation:'旧译文',from:'en',to:'zh-CN',enabled:true,available:true};
 expect(await budget.repair({...base,run:async()=> '错误的候选'})).toBe('旧译文');
 expect(await budget.repair({...base,run:async()=> {throw new Error('network');}})).toBe('旧译文');
 const controller=new AbortController();controller.abort();await expect(budget.repair({...base,signal:controller.signal,run:async()=> '候选'})).rejects.toMatchObject({name:'AbortError'});
});
it('concurrent requests cannot overspend the page budget',async()=>{
 const budget=new QualityRepairBudget(2);const run=vi.fn().mockResolvedValue('他从未离开这两支球队。');
 await Promise.all(Array.from({length:8},()=>budget.repair({text:'He never left these two teams.',translation:'球队',from:'en',to:'zh-CN',enabled:true,available:true,run})));
 expect(run).toHaveBeenCalledTimes(2);
});
