import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';

const root=process.cwd(),dataDir=path.resolve('results/benchmark-data',`run-${Date.now()}`);fs.mkdirSync(dataDir,{recursive:true});
const mock=http.createServer(async(req,res)=>{for await(const _ of req){}res.writeHead(200,{'content-type':'text/event-stream'});setTimeout(()=>{res.write(`data: ${JSON.stringify({id:'bench',object:'chat.completion.chunk',choices:[{index:0,delta:{content:'ok'},finish_reason:null}]})}\n\n`);res.write(`data: ${JSON.stringify({id:'bench',object:'chat.completion.chunk',choices:[],usage:{prompt_tokens:8,completion_tokens:1,total_tokens:9}})}\n\ndata: [DONE]\n\n`);res.end();},40);}).listen(18182);
const env={...process.env,DATA_DIR:dataDir,GATEWAY_PORT:'18180',CONTROL_PORT:'18181',OPENAI_API_KEY:'mock',GEMINI_API_KEY:'mock',OPENAI_BASE_URL:'http://127.0.0.1:18182',GEMINI_BASE_URL:'http://127.0.0.1:18182',EMBEDDING_MODE:'local',ENABLE_EVAL_HOOKS:'1'};
const children=['trace-worker.js','control.js','gateway.js'].map(s=>{const child=spawn(process.execPath,[`src/${s}`],{cwd:root,env,stdio:'pipe'});child.stderr.on('data',d=>process.stderr.write(`${s}: ${d}`));return child;});
const wait=async url=>{for(let i=0;i<100;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}throw Error('service did not start');};
try{
  await wait('http://127.0.0.1:18180/health');await wait('http://127.0.0.1:18181/health');
  const team=await fetch('http://127.0.0.1:18181/api/eval/team',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rpm:1000,budget_inr:1000,token_budget:10000000})}).then(r=>r.json());
  const started=performance.now();const results=await Promise.all(Array.from({length:50},async(_,i)=>{const t=performance.now();const r=await fetch('http://127.0.0.1:18180/v1/chat/completions',{method:'POST',headers:{authorization:`Bearer ${team.api_key}`,'content-type':'application/json'},body:JSON.stringify({model:'auto',messages:[{role:'user',content:`Benchmark ${i}`}],stream:true,max_completion_tokens:16})});const text=await r.text();return {status:r.status,done:text.includes('[DONE]'),latency_ms:performance.now()-t};}));
  await new Promise(r=>setTimeout(r,700));const db=new DatabaseSync(path.join(dataDir,'tomato.db'));const rows=db.prepare('SELECT latency_ms,overhead_ms,status FROM traces ORDER BY rowid DESC LIMIT 50').all();db.close();
  const pct=(values,p)=>{const a=[...values].sort((x,y)=>x-y);return Number(a[Math.ceil(a.length*p)-1].toFixed(2));};
  const report={run_at:new Date().toISOString(),scenario:'50 concurrent SSE streams against a local mock provider with 40 ms delay',streams:50,succeeded:results.filter(x=>x.status===200&&x.done).length,wall_ms:Number((performance.now()-started).toFixed(2)),client_latency_p50_ms:pct(results.map(x=>x.latency_ms),.5),client_latency_p95_ms:pct(results.map(x=>x.latency_ms),.95),gateway_overhead_p50_ms:pct(rows.map(x=>x.overhead_ms),.5),gateway_overhead_p95_ms:pct(rows.map(x=>x.overhead_ms),.95),trace_count:rows.length,method:'overhead=server request latency minus provider call and stream time; mock provider only; local Windows machine'};
  fs.writeFileSync('results/metrics.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{for(const child of children)child.kill();mock.close();}
