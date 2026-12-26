import {db} from './db.js';
import {callProvider,cost} from './providers.js';
import {models} from './config.js';
function render(t,v){return t.replace(/{{\s*([\w.]+)\s*}}/g,(_,k)=>String(v?.[k]??''));}
async function run(row){
  const spec=JSON.parse(row.spec),dataset=db.prepare('SELECT * FROM eval_datasets WHERE id=?').get(spec.dataset_id);
  if(!dataset)throw Error('dataset_not_found');const cases=JSON.parse(dataset.cases),report=[];
  for(const version of spec.versions||[1,2])for(const provider of spec.providers||['openai','gemini']){
    const prompt=db.prepare('SELECT * FROM prompts WHERE id=? AND version=?').get(spec.prompt_id,version);if(!prompt)throw Error('prompt_not_found');let correct=0,latency=0,spend=0,errors=0;
    for(const c of cases){const start=performance.now();try{const out=(await callProvider(provider,{messages:[{role:'system',content:render(prompt.template,c.variables)},{role:'user',content:c.input}],max_completion_tokens:256,temperature:0})).data;const answer=(out.choices?.[0]?.message?.content||'').trim();if(answer.toLowerCase().includes(String(c.expected).toLowerCase()))correct++;latency+=performance.now()-start;spend+=cost(provider,out.usage?.prompt_tokens||0,out.usage?.completion_tokens||0);}catch{errors++;}}
    report.push({version,provider,model:models[provider],cases:cases.length,accuracy:cases.length?correct/cases.length:0,mean_latency_ms:Math.round(latency/Math.max(1,cases.length-errors)),cost_inr:Number(spend.toFixed(6)),errors});
  }
  return report;
}
async function poll(){const row=db.prepare("SELECT * FROM eval_runs WHERE status='queued' ORDER BY created_at LIMIT 1").get();if(!row)return;db.prepare("UPDATE eval_runs SET status='running' WHERE id=?").run(row.id);try{const report=await run(row);db.prepare("UPDATE eval_runs SET status='done',report=? WHERE id=?").run(JSON.stringify(report),row.id);}catch(e){db.prepare("UPDATE eval_runs SET status='failed',report=? WHERE id=?").run(JSON.stringify({error:e.message}),row.id);}}
setInterval(()=>poll().catch(console.error),1000);console.log('eval worker ready');
