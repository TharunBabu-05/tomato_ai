import fs from 'node:fs';
import {db} from './db.js';
import {queuePath,dataDir} from './config.js';
import path from 'node:path';
const offsetPath=path.join(dataDir,'trace-offset');let offset=Number(fs.existsSync(offsetPath)?fs.readFileSync(offsetPath,'utf8'):0);
const insert=db.prepare('INSERT OR IGNORE INTO traces(id,team_id,route,provider,model,prompt_tokens,completion_tokens,cost_inr,latency_ms,overhead_ms,cache_hit,fallback,status,error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
function poll(){
  if(!fs.existsSync(queuePath))return;
  const size=fs.statSync(queuePath).size;if(size<offset)offset=0;if(size===offset)return;
  const fd=fs.openSync(queuePath,'r');const buf=Buffer.alloc(size-offset);fs.readSync(fd,buf,0,buf.length,offset);fs.closeSync(fd);
  const text=buf.toString(),end=text.lastIndexOf('\n');if(end<0)return;
  for(const line of text.slice(0,end).split('\n')){try{const t=JSON.parse(line);insert.run(t.id,t.team_id,t.route,t.provider,t.model,t.prompt_tokens,t.completion_tokens,t.cost_inr,t.latency_ms,t.overhead_ms,t.cache_hit,t.fallback,t.status,t.error);}catch(e){console.error('trace error',e.message);}}
  offset+=Buffer.byteLength(text.slice(0,end+1));fs.writeFileSync(offsetPath,String(offset));
}
setInterval(poll,300);poll();console.log('trace worker ready');
