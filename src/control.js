import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {db,createTeam,createKey,updateTeam,id} from './db.js';
import {body,json,error,bearer,cors} from './http.js';
import {providers,adminToken} from './config.js';
const ui=path.resolve('web/index.html');
function admin(req){if(bearer(req)!==adminToken)throw Object.assign(new Error('admin_unauthorized'),{status:401});}
function metrics(){
  const rows=db.prepare('SELECT * FROM traces ORDER BY created_at DESC LIMIT 10000').all();
  const byTeam={};for(const t of rows){const b=byTeam[t.team_id||'anonymous']??={requests:0,errors:0,spend_inr:0,latencies:[],cache_hits:0,fallbacks:0};b.requests++;b.errors+=t.status>=400?1:0;b.spend_inr+=t.cost_inr||0;b.latencies.push(t.latency_ms||0);b.cache_hits+=t.cache_hit||0;b.fallbacks+=t.fallback||0;}
  const percentile=(a,p)=>a.length?a.sort((x,y)=>x-y)[Math.ceil(a.length*p)-1]:0;
  return Object.fromEntries(Object.entries(byTeam).map(([k,v])=>[k,{requests:v.requests,error_rate:v.errors/v.requests,spend_inr:Number(v.spend_inr.toFixed(6)),p50_ms:percentile(v.latencies,0.5),p95_ms:percentile(v.latencies,0.95),cache_hit_rate:v.cache_hits/v.requests,fallbacks:v.fallbacks}]));
}
const server=http.createServer(async(req,res)=>{cors(res);if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}const url=new URL(req.url,'http://localhost');
  try{
    if(url.pathname==='/health'){json(res,200,{ok:true});return;}
    if(url.pathname==='/api/eval/providers'&&req.method==='GET'&&process.env.ENABLE_EVAL_HOOKS==='1'){json(res,200,{providers});return;}
    if(url.pathname==='/api/eval/team'&&req.method==='POST'&&process.env.ENABLE_EVAL_HOOKS==='1'){const x=await body(req);json(res,201,{api_key:createTeam(x).api_key});return;}
    if(url.pathname==='/'&&req.method==='GET'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end(fs.readFileSync(ui));return;}
    admin(req);
    if(url.pathname==='/api/teams'&&req.method==='POST'){json(res,201,createTeam(await body(req)));return;}
    if(url.pathname==='/api/teams'&&req.method==='GET'){json(res,200,{teams:db.prepare('SELECT * FROM teams ORDER BY name').all()});return;}
    let m=/^\/api\/teams\/([^/]+)\/keys$/.exec(url.pathname);if(m&&req.method==='POST'){if(!db.prepare('SELECT id FROM teams WHERE id=?').get(m[1]))throw Object.assign(new Error('team_not_found'),{status:404});json(res,201,createKey(m[1]));return;}
    m=/^\/api\/teams\/([^/]+)\/routes$/.exec(url.pathname);if(m&&req.method==='GET'){json(res,200,{routes:db.prepare('SELECT * FROM routes WHERE team_id=?').all(m[1])});return;}
    if(m&&req.method==='POST'){const x=await body(req);if(!['cheapest','fastest','quality'].includes(x.policy))throw Object.assign(new Error('invalid_policy'),{status:400});db.prepare('INSERT INTO routes(team_id,route,policy) VALUES(?,?,?) ON CONFLICT(team_id,route) DO UPDATE SET policy=excluded.policy').run(m[1],x.route,x.policy);json(res,200,{ok:true});return;}
    m=/^\/api\/teams\/([^/]+)$/.exec(url.pathname);
    if(m&&req.method==='PATCH'){updateTeam(m[1],await body(req));json(res,200,db.prepare('SELECT * FROM teams WHERE id=?').get(m[1])||{});return;}
    m=/^\/api\/keys\/([^/]+)$/.exec(url.pathname);if(m&&req.method==='DELETE'){db.prepare('UPDATE api_keys SET revoked=1 WHERE id=?').run(m[1]);json(res,200,{ok:true});return;}
    if(url.pathname==='/api/prompts'&&req.method==='POST'){const x=await body(req);const next=(db.prepare('SELECT MAX(version) AS n FROM prompts WHERE id=?').get(x.id).n||0)+1;db.prepare('INSERT INTO prompts(id,version,template,active) VALUES(?,?,?,?)').run(x.id,next,x.template,next===1?1:0);json(res,201,{id:x.id,version:next});return;}
    if(url.pathname==='/api/prompts'&&req.method==='GET'){json(res,200,{prompts:db.prepare('SELECT * FROM prompts ORDER BY id,version').all()});return;}
    m=/^\/api\/prompts\/([^/]+)\/([^/]+)\/promote$/.exec(url.pathname);if(m&&req.method==='POST'){db.exec('BEGIN IMMEDIATE');try{db.prepare('UPDATE prompts SET active=0 WHERE id=?').run(m[1]);const r=db.prepare('UPDATE prompts SET active=1 WHERE id=? AND version=?').run(m[1],Number(m[2]));if(!r.changes)throw new Error('prompt_version_not_found');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}json(res,200,{ok:true});return;}
    if(url.pathname==='/api/datasets'&&req.method==='POST'){const x=await body(req),datasetId=x.id||id();db.prepare('INSERT OR REPLACE INTO eval_datasets VALUES(?,?)').run(datasetId,JSON.stringify(x.cases||[]));json(res,201,{id:datasetId});return;}
    if(url.pathname==='/api/evals'&&req.method==='POST'){const x=await body(req),runId=id();db.prepare('INSERT INTO eval_runs(id,status,spec) VALUES(?,?,?)').run(runId,'queued',JSON.stringify(x));json(res,202,{id:runId,status:'queued'});return;}
    m=/^\/api\/evals\/([^/]+)$/.exec(url.pathname);if(m&&req.method==='GET'){json(res,200,db.prepare('SELECT * FROM eval_runs WHERE id=?').get(m[1])||{});return;}
    if(url.pathname==='/api/traces'&&req.method==='GET'){const team=url.searchParams.get('team_id');json(res,200,{traces:team?db.prepare('SELECT * FROM traces WHERE team_id=? ORDER BY created_at DESC LIMIT 200').all(team):db.prepare('SELECT * FROM traces ORDER BY created_at DESC LIMIT 200').all()});return;}
    if(url.pathname==='/api/metrics'&&req.method==='GET'){json(res,200,{teams:metrics()});return;}
    if(url.pathname==='/api/orders'&&req.method==='GET'){json(res,200,{orders:db.prepare('SELECT * FROM orders').all()});return;}
    m=/^\/api\/orders\/([^/]+)\/refund$/.exec(url.pathname);if(m&&req.method==='POST'){const order=db.prepare('SELECT * FROM orders WHERE id=?').get(m[1]);if(!order)throw Object.assign(new Error('order_not_found'),{status:404});if(order.status!=='delivered'||order.refunded)throw Object.assign(new Error('refund_not_allowed'),{status:409});db.prepare('UPDATE orders SET refunded=1 WHERE id=?').run(m[1]);json(res,200,{order_id:m[1],refunded:true,amount_inr:order.amount_inr});return;}
    json(res,404,{error:{message:'not_found'}});
  }catch(e){error(res,e);}
});
server.listen(Number(process.env.CONTROL_PORT||8081),()=>console.log(`control :${process.env.CONTROL_PORT||8081}`));
