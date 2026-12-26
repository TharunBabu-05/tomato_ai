import http from 'node:http';
import crypto from 'node:crypto';
import {db,authenticate,rateAndReserve,settle,id} from './db.js';
import {body,json,error,bearer,cors} from './http.js';
import {redactDeep,checkTopics,validateSchema} from './guardrails.js';
import {route,callProvider,tokenEstimate,cost,circuitSnapshot} from './providers.js';
import {cacheKey,getCached,putCache} from './cache.js';
import {trace,traceQueueStats} from './tracing.js';
import {providers,models} from './config.js';

const metrics={requests:0,cacheHits:0};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function schemaOf(req){return req.response_format?.json_schema?.schema||null;}
function contentValid(data,schema){if(!schema)return true;try{return validateSchema(JSON.parse(data.choices?.[0]?.message?.content||''),schema);}catch{return false;}}
function promptRender(template,variables){return template.replace(/{{\s*([\w.]+)\s*}}/g,(_,k)=>String(variables?.[k]??''));}
function applyPrompt(req){if(!req.prompt_id)return req;const row=db.prepare('SELECT * FROM prompts WHERE id=? AND active=1').get(req.prompt_id);if(!row)throw Object.assign(new Error('prompt_not_found'),{status:404});return {...req,messages:[{role:'system',content:promptRender(row.template,req.prompt_variables)},...(req.messages||[])]};}
async function fallback(req,names,chaos,stream){
  const errors=[];let attempts=0;
  for(const name of names){for(let n=0;n<2;n++){
    try{return {provider:name,result:await callProvider(name,req,{stream,chaos}),fallback:attempts>0};}
    catch(e){errors.push(`${name}:${e.message}`);attempts++;if(!e.retryable)throw e;if(n===0)await sleep(80+Math.floor(Math.random()*40));}
  }}
  throw Object.assign(new Error(`all_providers_failed: ${errors.join('; ')}`),{status:503,code:'providers_unavailable'});
}
async function writeStream(res,wrapped,req){
  const {response,timer,normalize}=wrapped.result;
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',usage=null,content='',started=false;
  try{
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','x-tomato-provider':wrapped.provider});started=true;
    while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const frames=buffer.split(/\r?\n\r?\n/);buffer=frames.pop();for(const frame of frames){for(const line of frame.split(/\r?\n/)){if(!line.startsWith('data:'))continue;const raw=line.slice(5).trim();if(raw==='[DONE]')continue;let item;try{item=JSON.parse(raw)}catch{continue;}const chunk=normalize(item);if(chunk.usage)usage=chunk.usage;content+=chunk.choices?.[0]?.delta?.content||'';res.write(`data: ${JSON.stringify(chunk)}\n\n`);}}}
    res.write('data: [DONE]\n\n');res.end();
    return {usage:usage||{prompt_tokens:tokenEstimate(req.messages),completion_tokens:tokenEstimate([{content}])},started};
  }finally{clearTimeout(timer);reader.releaseLock();}
}
async function handleChat(req,res){
  const started=performance.now(),traceId=id();let reservation=null,team=null,chosen=null,cacheHit=false,fall=false,status=200,usage={prompt_tokens:0,completion_tokens:0},price=0,providerMs=0,routePolicy=null,repairUsage=null,repairProvider=null;
  try{
    team=authenticate(bearer(req));if(!team)throw Object.assign(new Error('invalid_api_key'),{status:401});
    let input=await body(req);input=applyPrompt(input);
    if(!Array.isArray(input.messages)||!input.messages.length)throw Object.assign(new Error('messages_required'),{status:400});
    checkTopics(input.messages,JSON.parse(team.blocked_topics));
    input=redactDeep(input);input._streamId=crypto.randomUUID();
    const routeName=String(input.route||'default');routePolicy=db.prepare('SELECT policy FROM routes WHERE team_id=? AND route=?').get(team.id,routeName)?.policy||team.policy;
    const names=route(routePolicy,input.model),estimatedPrompt=tokenEstimate(input.messages),maxOut=Math.min(Number(input.max_completion_tokens||input.max_tokens||512),4096);
    if(!Number.isFinite(maxOut)||maxOut<1)throw Object.assign(new Error('invalid_max_tokens'),{status:400});
    const multiplier=schemaOf(input)?2:1;const reservedTokens=(estimatedPrompt+maxOut)*multiplier,reserveCost=Math.max(...providers.map(p=>cost(p,estimatedPrompt,maxOut)))*multiplier;
    reservation=rateAndReserve(team,reservedTokens,reserveCost);metrics.requests++;
    const key=cacheKey(input);const eligible=!input.stream&&!input.tools?.length&&input.temperature!==undefined&&input.temperature<=0.2;
    const cached=eligible?await getCached(team,key):null;
    if(cached){cacheHit=true;metrics.cacheHits++;usage={prompt_tokens:0,completion_tokens:0};settle(reservation,0,0);reservation=null;json(res,200,{...cached,id:`chatcmpl_${traceId}`,tomato:{cache_hit:true}});return;}
    const chaos=/^fail-provider=(openai|gemini)$/.exec(req.headers['x-tomato-chaos']||'')?.[1]||null;
    const providerStart=performance.now();let wrapped=await fallback(input,names,chaos,!!input.stream);chosen=wrapped.provider;fall=wrapped.fallback;
    if(input.stream){const out=await writeStream(res,wrapped,input);usage=out.usage;}
    else{
      let data=wrapped.result.data;
      const schema=schemaOf(input);
      if(schema&&!contentValid(data,schema)){
        repairUsage=data.usage||{prompt_tokens:estimatedPrompt,completion_tokens:tokenEstimate([data.choices?.[0]?.message||{}])};repairProvider=chosen;
        const repair={...input,messages:[...input.messages,data.choices[0].message,{role:'user',content:`Return only valid JSON matching this schema: ${JSON.stringify(schema)}`}],stream:false};
        const fixed=await fallback(repair,names,chaos,false);chosen=fixed.provider;fall=fall||fixed.fallback;data=fixed.result.data;
        if(!contentValid(data,schema))throw Object.assign(new Error('json_schema_validation_failed'),{status:502});
      }
      usage=data.usage||{prompt_tokens:estimatedPrompt,completion_tokens:tokenEstimate([data.choices?.[0]?.message||{}])};
      if(eligible)await putCache(team,key,data);
      json(res,200,{...data,tomato:{provider:chosen,fallback:fall,cache_hit:false,trace_id:traceId}});
    }
    providerMs=performance.now()-providerStart;
    price=cost(chosen,usage.prompt_tokens||0,usage.completion_tokens||0);
    if(repairUsage){price+=cost(repairProvider,repairUsage.prompt_tokens||0,repairUsage.completion_tokens||0);usage={prompt_tokens:(usage.prompt_tokens||0)+(repairUsage.prompt_tokens||0),completion_tokens:(usage.completion_tokens||0)+(repairUsage.completion_tokens||0)};}
    settle(reservation,(usage.prompt_tokens||0)+(usage.completion_tokens||0),price);reservation=null;
  }catch(e){status=e.status||500;if(res.headersSent)res.end();else error(res,e);if(reservation){settle(reservation,0,0);reservation=null;}}
  finally{const latency=performance.now()-started;trace({id:traceId,team_id:team?.id||null,route:routePolicy,provider:chosen,model:chosen?models[chosen]:null,prompt_tokens:usage.prompt_tokens||0,completion_tokens:usage.completion_tokens||0,cost_inr:price,latency_ms:Math.round(latency),overhead_ms:Math.round(Math.max(0,latency-providerMs)),cache_hit:Number(cacheHit),fallback:Number(fall),status,error:status===200?null:`HTTP ${status}`});}
}
const server=http.createServer(async(req,res)=>{cors(res);if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
  try{if(req.url==='/health'){json(res,200,{ok:true,providers:providers.filter(p=>!!process.env[p==='openai'?'OPENAI_API_KEY':'GEMINI_API_KEY']),circuits:circuitSnapshot(),queue:traceQueueStats()});return;}
    if(req.url==='/metrics'){json(res,200,{...metrics,cache_hit_rate:metrics.requests?metrics.cacheHits/metrics.requests:0});return;}
    if(req.url==='/v1/models'){json(res,200,{object:'list',data:providers.map(p=>({id:models[p],object:'model'}))});return;}
    if(req.method==='POST'&&req.url==='/v1/chat/completions'){await handleChat(req,res);return;}
    json(res,404,{error:{message:'not_found'}});
  }catch(e){error(res,e);}
});
server.listen(Number(process.env.GATEWAY_PORT||8080),()=>console.log(`gateway :${process.env.GATEWAY_PORT||8080}`));
