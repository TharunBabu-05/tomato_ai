import {db,hash,id} from './db.js';
function terms(s){return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]);}
export function embedding(s){const v=new Array(256).fill(0);for(const t of terms(s)){let n=0;for(const c of t)n=(n*31+c.codePointAt(0))>>>0;v[n%256]++;}const mag=Math.hypot(...v)||1;return v.map(x=>x/mag);}
async function embed(s){
  const mode=process.env.EMBEDDING_MODE||'auto';
  if(mode==='local')return {model:'local-token-256',vector:embedding(s)};
  try{
    if((mode==='auto'||mode==='openai')&&process.env.OPENAI_API_KEY){const r=await fetch(`${process.env.OPENAI_BASE_URL||'https://api.openai.com'}/v1/embeddings`,{method:'POST',headers:{authorization:`Bearer ${process.env.OPENAI_API_KEY}`,'content-type':'application/json'},body:JSON.stringify({model:'text-embedding-3-small',input:s})});if(r.ok)return {model:'openai-text-embedding-3-small',vector:(await r.json()).data[0].embedding};}
    if((mode==='auto'||mode==='gemini')&&process.env.GEMINI_API_KEY){const r=await fetch(`${process.env.GEMINI_BASE_URL||'https://generativelanguage.googleapis.com'}/v1beta/models/gemini-embedding-001:embedContent`,{method:'POST',headers:{'x-goog-api-key':process.env.GEMINI_API_KEY,'content-type':'application/json'},body:JSON.stringify({model:'models/gemini-embedding-001',content:{parts:[{text:s}]}})});if(r.ok)return {model:'gemini-embedding-001',vector:(await r.json()).embedding.values};}
  }catch{}
  return {model:'local-token-256',vector:embedding(s)};
}
function cosine(a,b){let n=0;for(let i=0;i<a.length;i++)n+=a[i]*b[i];return n;}
function fingerprint(s){return [...s.matchAll(/\b(?:\d+|[A-Z]{2,}\d+[A-Z\d]*)\b/g)].map(x=>x[0]).sort().join('|');}
export function cacheKey(req){return JSON.stringify({messages:req.messages,tools:req.tools||[],response_format:req.response_format||null,temperature:req.temperature??0.2});}
export async function getCached(team,key){
  const now=Date.now(),{model,vector:vec}=await embed(key),fp=fingerprint(key);
  const rows=db.prepare('SELECT * FROM cache WHERE team_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 200').all(team.id,now);
  for(const row of rows){const stored=JSON.parse(row.embedding);if(stored.fingerprint!==fp)continue;if(row.key_hash===hash(key)||(stored.model===model&&cosine(vec,stored.vector)>=team.cache_threshold))return JSON.parse(row.response);}
  return null;
}
export async function putCache(team,key,response){
  const {model,vector}=await embed(key);
  db.prepare('INSERT INTO cache VALUES(?,?,?,?,?,?,?)').run(id(),team.id,hash(key),JSON.stringify({model,vector,fingerprint:fingerprint(key)}),JSON.stringify(response),Date.now()+team.cache_ttl*1000,Date.now());
}
