import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tomato-test-'));
const calls=[];
let mock,children=[];
const gateway='http://127.0.0.1:18080',control='http://127.0.0.1:18081',edge='http://127.0.0.1:18083';
const env={...process.env,DATA_DIR:temp,GATEWAY_PORT:'18080',CONTROL_PORT:'18081',PORT:'18083',OPENAI_API_KEY:'test',GEMINI_API_KEY:'test',OPENAI_BASE_URL:'http://127.0.0.1:18082',GEMINI_BASE_URL:'http://127.0.0.1:18082',EMBEDDING_MODE:'local',ENABLE_EVAL_HOOKS:'1',ADMIN_TOKEN:'test-admin'};
async function wait(url){for(let i=0;i<80;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}throw Error(`server failed ${url}`);}
async function post(url,body,headers={}){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};}
test.before(async()=>{
  mock=http.createServer(async(req,res)=>{let data='';for await(const c of req)data+=c;const x=JSON.parse(data);calls.push({url:req.url,body:x});
    if(req.url.includes('chat/completions')&&JSON.stringify(x.messages).includes('force429')){res.writeHead(429,{'content-type':'application/json'});res.end('{"error":"rate limited"}');return;}
    res.setHeader('content-type',req.url.includes('streamGenerateContent')?'text/event-stream':'application/json');
    if(req.url.includes('gemini')){const out={candidates:[{content:{parts:[{text:'approved'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:12,candidatesTokenCount:3,totalTokenCount:15}};if(req.url.includes('streamGenerateContent'))res.end(`data: ${JSON.stringify(out)}\n\n`);else res.end(JSON.stringify(out));return;}
    const toolMessages=x.messages.filter(m=>m.role==='tool');const requestedOrder=/TOM-\d+/.exec(x.messages.find(m=>m.role==='user')?.content||'')?.[0]||'TOM-1001';
    const message=x.response_format?.json_schema?{role:'assistant',content:x.messages.some(m=>String(m.content).includes('Return only valid JSON'))?'{"ok":true}':'not json'}:x.tools?.length&&toolMessages.length<2?{role:'assistant',content:null,tool_calls:[{id:`call_${toolMessages.length+1}`,type:'function',function:{name:toolMessages.length?'refund_order':'get_order',arguments:JSON.stringify({order_id:requestedOrder})}}]}:{role:'assistant',content:'approved'};
    if(x.stream){res.end(`data: ${JSON.stringify({id:'mock',object:'chat.completion.chunk',choices:[{index:0,delta:{content:'approved'},finish_reason:null}]})}\n\ndata: ${JSON.stringify({id:'mock',object:'chat.completion.chunk',choices:[],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}})}\n\ndata: [DONE]\n\n`);return;}
    res.end(JSON.stringify({id:'mock',object:'chat.completion',choices:[{index:0,message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}}));
  }).listen(18082);
  for(const script of ['trace-worker.js','eval-worker.js','control.js','gateway.js','edge.js'])children.push(spawn(process.execPath,[`src/${script}`],{cwd:process.cwd(),env,stdio:'pipe'}));
  await wait(`${gateway}/health`);await wait(`${control}/health`);await wait(`${edge}/health`);
});
test('policies, schema repair, prompt promotion, eval comparison and refund agent',async()=>{
  const admin={authorization:'Bearer test-admin'};
  const team=await post(`${control}/api/teams`,{name:'Demo',rpm:100,budget_inr:100,policy:'quality'},admin);assert.equal(team.status,201);const auth={authorization:`Bearer ${team.body.api_key}`};
  const route=await post(`${control}/api/teams/${team.body.team_id}/routes`,{route:'support',policy:'quality'},admin);assert.equal(route.status,200);
  const blocked=await post(`${control}/api/teams`,{name:'Blocked',blocked_topics:['gambling']},admin);const denied=await post(`${gateway}/v1/chat/completions`,{model:'auto',messages:[{role:'user',content:'gambling'}]},{authorization:`Bearer ${blocked.body.api_key}`});assert.equal(denied.status,400);
  const schema={type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false};
  const repaired=await post(`${gateway}/v1/chat/completions`,{model:'auto',route:'support',messages:[{role:'user',content:'json please'}],response_format:{type:'json_schema',json_schema:{name:'reply',schema}}},auth);assert.equal(repaired.status,200);assert.equal(repaired.body.choices[0].message.content,'{"ok":true}');
  const prompt1=await post(`${control}/api/prompts`,{id:'refund',template:'Answer {{tone}}'},admin);assert.equal(prompt1.body.version,1);const prompt2=await post(`${control}/api/prompts`,{id:'refund',template:'Always answer {{tone}}'},admin);assert.equal(prompt2.body.version,2);
  assert.equal((await post(`${control}/api/prompts/refund/2/promote`,{},admin)).status,200);
  const dataset=await post(`${control}/api/datasets`,{id:'basic',cases:[{variables:{tone:'briefly'},input:'approve',expected:'approved'}]},admin);
  assert.equal(dataset.status,201);
  const evalRun=await post(`${control}/api/evals`,{dataset_id:'basic',prompt_id:'refund',versions:[1,2],providers:['openai','gemini']},admin);assert.equal(evalRun.status,202);
  let report;for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,100));report=await fetch(`${control}/api/evals/${evalRun.body.id}`,{headers:admin}).then(r=>r.json());if(report.status==='done')break;}assert.equal(report.status,'done');assert.equal(JSON.parse(report.report).length,4);
  const rateFallback=await post(`${gateway}/v1/chat/completions`,{model:'auto',messages:[{role:'user',content:'force429'}],max_completion_tokens:16},auth);assert.equal(rateFallback.status,200);assert.equal(rateFallback.body.tomato.provider,'gemini');
  const agent=spawn(process.execPath,['src/agent.js','TOM-1002'],{cwd:process.cwd(),env:{...env,TOMATO_API_KEY:team.body.api_key,GATEWAY_URL:gateway},stdio:'pipe'});const closed=new Promise(r=>agent.on('close',r));let output='';for await(const c of agent.stdout)output+=c;assert.equal(await closed,0);assert.equal(JSON.parse(output).order.refunded,1);
  const chaosOpenAI=await post(`${gateway}/v1/chat/completions`,{model:'auto',messages:[{role:'user',content:'fallback check'}],max_completion_tokens:16},{...auth,'x-tomato-chaos':'fail-provider=openai'});assert.equal(chaosOpenAI.status,200);assert.equal(chaosOpenAI.body.tomato.provider,'gemini');assert.equal(chaosOpenAI.body.tomato.fallback,true);
});
test.after(()=>{for(const child of children)child.kill();mock.close();});
test('hooks, fallback, redaction, cache, streaming, tools, limits and traces',async()=>{
  assert.equal((await fetch(`${edge}/v1/models`)).status,200);
  assert.equal((await fetch(`${edge}/api/eval/providers`)).status,200);
  const providerResponse=await fetch(`${control}/api/eval/providers`);assert.deepEqual((await providerResponse.json()).providers,['openai','gemini']);
  const created=await post(`${control}/api/eval/team`,{rpm:4,budget_inr:100,policy:'quality'});assert.equal(created.status,201);const key=created.body.api_key;const auth={authorization:`Bearer ${key}`};
  const chat={model:'auto',messages:[{role:'user',content:'Please approve this. Call +919876543210 or email a@b.com'}],temperature:0,max_completion_tokens:30};
  const first=await post(`${gateway}/v1/chat/completions`,chat,{...auth,'x-tomato-chaos':'fail-provider=gemini'});assert.equal(first.status,200);assert.equal(first.body.tomato.provider,'openai');
  assert(!JSON.stringify(calls).includes('9876543210'));assert(!JSON.stringify(calls).includes('a@b.com'));
  const second=await post(`${gateway}/v1/chat/completions`,chat,auth);assert.equal(second.status,200);assert.equal(second.body.tomato.cache_hit,true);
  const stream=await fetch(`${gateway}/v1/chat/completions`,{method:'POST',headers:{...auth,'content-type':'application/json'},body:JSON.stringify({...chat,stream:true})});assert.equal(stream.status,200);assert.match(await stream.text(),/data: \[DONE\]/);
  const tool=await post(`${gateway}/v1/chat/completions`,{...chat,tools:[{type:'function',function:{name:'get_order',parameters:{type:'object',properties:{order_id:{type:'string'}}}}}]},auth);assert.equal(tool.status,200);assert.equal(tool.body.choices[0].message.tool_calls[0].function.name,'get_order');
  const limited=await post(`${gateway}/v1/chat/completions`,chat,auth);assert.equal(limited.status,429);assert.equal(limited.body.error.code,'rate_limit_exceeded');
  await new Promise(r=>setTimeout(r,500));const traces=await fetch(`${control}/api/traces`,{headers:{authorization:'Bearer test-admin'}}).then(r=>r.json());assert(traces.traces.length>=4);
});
