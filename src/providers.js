import {models,prices,providers} from './config.js';
const circuits=new Map();
const timeout=Number(process.env.PROVIDER_TIMEOUT_MS||15000);
function state(name){let s=circuits.get(name);if(!s){s={failures:0,openUntil:0,halfOpen:false};circuits.set(name,s);}return s;}
export function isAvailable(name){const s=state(name);if(s.openUntil>Date.now()||s.halfOpen)return false;if(s.openUntil){s.halfOpen=true;}return true;}
export function circuitSnapshot(){return Object.fromEntries(providers.map(p=>[p,{...state(p)}]));}
function success(name){const s=state(name);s.failures=0;s.openUntil=0;s.halfOpen=false;}
function failure(name){const s=state(name);const wasProbe=s.halfOpen;s.failures++;s.halfOpen=false;if(wasProbe||s.failures>=3){s.openUntil=Date.now()+30000;s.failures=0;}}
export function route(policy,model){const explicit=providers.find(p=>model===models[p]||model===p);if(explicit)return [explicit,...providers.filter(p=>p!==explicit)];if(policy==='fastest')return ['gemini','openai'];if(policy==='quality')return ['openai','gemini'];return [...providers].sort((a,b)=>prices[a].input-prices[b].input);}
export function tokenEstimate(messages){return Math.max(1,Math.ceil(JSON.stringify(messages).length/4));}
export function cost(name,prompt,completion){return Number(((prompt*prices[name].input+completion*prices[name].output)/1000).toFixed(6));}
function normalizeOpenAI(x,name){x.model=models[name];return x;}
function geminiRequest(req){
  const system=req.messages.filter(m=>m.role==='system').map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
  const contents=req.messages.filter(m=>m.role!=='system').map(m=>{
    if(m.role==='tool')return {role:'function',parts:[{functionResponse:{name:m.name||'tool',response:{result:m.content}}}]};
    const parts=[];if(m.content)parts.push({text:typeof m.content==='string'?m.content:JSON.stringify(m.content)});
    for(const t of m.tool_calls||[])parts.push({functionCall:{name:t.function.name,args:JSON.parse(t.function.arguments||'{}')}});
    return {role:m.role==='assistant'?'model':'user',parts};
  });
  const tools=req.tools?.length?[{functionDeclarations:req.tools.map(t=>({name:t.function.name,description:t.function.description,parameters:t.function.parameters||{type:'object',properties:{}}}))}]:undefined;
  return {contents,systemInstruction:system?{parts:[{text:system}]}:undefined,tools,generationConfig:{maxOutputTokens:req.max_completion_tokens||req.max_tokens||512,temperature:req.temperature??0.2,responseMimeType:req.response_format?.type==='json_object'?'application/json':undefined}};
}
function geminiResponse(data,req){
  const parts=data.candidates?.[0]?.content?.parts||[];
  const calls=parts.filter(p=>p.functionCall).map((p,i)=>({id:`call_${i}`,type:'function',function:{name:p.functionCall.name,arguments:JSON.stringify(p.functionCall.args||{})}}));
  const content=parts.filter(p=>p.text).map(p=>p.text).join('');
  const promptTokens=data.usageMetadata?.promptTokenCount??tokenEstimate(req.messages),completionTokens=data.usageMetadata?.candidatesTokenCount??tokenEstimate([{content}]);
  return {id:`chatcmpl_${crypto.randomUUID()}`,object:'chat.completion',created:Math.floor(Date.now()/1000),model:models.gemini,choices:[{index:0,message:{role:'assistant',content:content||null,...(calls.length?{tool_calls:calls}:{})},finish_reason:calls.length?'tool_calls':'stop'}],usage:{prompt_tokens:promptTokens,completion_tokens:completionTokens,total_tokens:data.usageMetadata?.totalTokenCount??promptTokens+completionTokens}};
}
export async function callProvider(name,req,{stream=false,chaos=null}={}){
  if(chaos===name){failure(name);throw Object.assign(new Error('chaos_provider_failure'),{status:503,retryable:true});}
  if(!isAvailable(name))throw Object.assign(new Error('circuit_open'),{status:503,retryable:true});
  const key=process.env[name==='openai'?'OPENAI_API_KEY':'GEMINI_API_KEY'];
  if(!key)throw Object.assign(new Error(`${name}_not_configured`),{status:503,retryable:true});
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  let url,headers,payload;
  if(name==='openai'){
    url=(process.env.OPENAI_BASE_URL||'https://api.openai.com')+'/v1/chat/completions';headers={'authorization':`Bearer ${key}`,'content-type':'application/json'};
    payload={...req,model:models.openai,stream};if(stream)payload.stream_options={include_usage:true};
  }else{
    url=`${process.env.GEMINI_BASE_URL||'https://generativelanguage.googleapis.com'}/v1beta/models/${models.gemini}:${stream?'streamGenerateContent?alt=sse':'generateContent'}`;
    headers={'x-goog-api-key':key,'content-type':'application/json'};payload=geminiRequest(req);
  }
  try{
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(payload),signal:controller.signal});
    if(!response.ok){const detail=(await response.text()).slice(0,300);const err=Object.assign(new Error(`${name}_http_${response.status}: ${detail}`),{status:response.status,retryable:response.status===429||response.status>=500});if(err.retryable)failure(name);throw err;}
    success(name);
    if(stream)return {response,timer,normalize:name==='openai'?x=>normalizeOpenAI(x,name):x=>geminiStreamChunk(x,req)};
    const data=await response.json();return {data:name==='openai'?normalizeOpenAI(data,name):geminiResponse(data,req),timer};
  }catch(e){if(e.name==='AbortError'){failure(name);throw Object.assign(new Error(`${name}_timeout`),{status:504,retryable:true});}if(e instanceof TypeError||e instanceof SyntaxError){failure(name);throw Object.assign(new Error(`${name}_transport_or_parse_error`),{status:503,retryable:true});}throw e;}finally{if(!stream)clearTimeout(timer);}
}
function geminiStreamChunk(x,req){const parts=x.candidates?.[0]?.content?.parts||[];const content=parts.filter(p=>p.text).map(p=>p.text).join('');const calls=parts.filter(p=>p.functionCall).map((p,i)=>({index:i,id:`call_${i}`,type:'function',function:{name:p.functionCall.name,arguments:JSON.stringify(p.functionCall.args||{})}}));return {id:`chatcmpl_${req._streamId}`,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:models.gemini,choices:[{index:0,delta:{...(content?{content}:{}),...(calls.length?{tool_calls:calls}:{})},finish_reason:x.candidates?.[0]?.finishReason?'stop':null}],...(x.usageMetadata?{usage:{prompt_tokens:x.usageMetadata.promptTokenCount||0,completion_tokens:x.usageMetadata.candidatesTokenCount||0,total_tokens:x.usageMetadata.totalTokenCount||0}}:{})};}
