import {DatabaseSync} from 'node:sqlite';
import crypto from 'node:crypto';
import {dbPath} from './config.js';

export const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY, name TEXT NOT NULL, budget_inr REAL NOT NULL DEFAULT 1000, token_budget INTEGER NOT NULL DEFAULT 1000000, spent_inr REAL NOT NULL DEFAULT 0, used_tokens INTEGER NOT NULL DEFAULT 0, rpm INTEGER NOT NULL DEFAULT 60, blocked_topics TEXT NOT NULL DEFAULT '[]', policy TEXT NOT NULL DEFAULT 'cheapest', cache_threshold REAL NOT NULL DEFAULT 0.93, cache_ttl INTEGER NOT NULL DEFAULT 3600);
CREATE TABLE IF NOT EXISTS api_keys(id TEXT PRIMARY KEY, team_id TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS routes(team_id TEXT NOT NULL, route TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(team_id,route));
CREATE TABLE IF NOT EXISTS reservations(id TEXT PRIMARY KEY, team_id TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, reserved_inr REAL NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rate_events(key_id TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rate_idx ON rate_events(key_id,ts);
CREATE TABLE IF NOT EXISTS cache(id TEXT PRIMARY KEY, team_id TEXT NOT NULL, key_hash TEXT NOT NULL, embedding TEXT NOT NULL, response TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS cache_team_idx ON cache(team_id,expires_at);
CREATE TABLE IF NOT EXISTS prompts(id TEXT NOT NULL, version INTEGER NOT NULL, template TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id,version));
CREATE TABLE IF NOT EXISTS eval_datasets(id TEXT PRIMARY KEY, cases TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS eval_runs(id TEXT PRIMARY KEY, status TEXT NOT NULL, spec TEXT NOT NULL, report TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS traces(id TEXT PRIMARY KEY, team_id TEXT, route TEXT, provider TEXT, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, cost_inr REAL, latency_ms INTEGER, overhead_ms INTEGER, cache_hit INTEGER, fallback INTEGER, status INTEGER, error TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS traces_team_idx ON traces(team_id,created_at);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, customer TEXT NOT NULL, amount_inr REAL NOT NULL, status TEXT NOT NULL, refunded INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO orders VALUES('TOM-1001','Asha',799,'delivered',0),('TOM-1002','Ravi',349,'delivered',0),('TOM-1003','Neha',1299,'pending',0);`);

export function id(){return crypto.randomUUID();}
export function hash(v){return crypto.createHash('sha256').update(v).digest('hex');}
export function createTeam(input={}) {
  const teamId=id(), keyId=id(), key='tom_'+crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO teams(id,name,budget_inr,token_budget,rpm,blocked_topics,policy,cache_threshold,cache_ttl) VALUES(?,?,?,?,?,?,?,?,?)').run(teamId,input.name||`Team ${teamId.slice(0,8)}`,Number(input.budget_inr??1000),Number(input.token_budget??1000000),Number(input.rpm??60),JSON.stringify(input.blocked_topics||[]),input.policy||'cheapest',Number(input.cache_threshold??0.93),Number(input.cache_ttl??3600));
  db.prepare('INSERT INTO api_keys(id,team_id,digest) VALUES(?,?,?)').run(keyId,teamId,hash(key));
  return {team_id:teamId,key_id:keyId,api_key:key};
}
export function createKey(teamId){const keyId=id(),key='tom_'+crypto.randomBytes(24).toString('base64url');db.prepare('INSERT INTO api_keys(id,team_id,digest) VALUES(?,?,?)').run(keyId,teamId,hash(key));return {key_id:keyId,api_key:key};}
export function authenticate(raw){
  if(!raw) return null;
  const row=db.prepare('SELECT k.id AS key_id,t.* FROM api_keys k JOIN teams t ON t.id=k.team_id WHERE k.digest=? AND k.revoked=0').get(hash(raw));
  return row||null;
}
export function updateTeam(id, patch){
  const allowed=['name','budget_inr','token_budget','rpm','blocked_topics','policy','cache_threshold','cache_ttl'];
  const entries=Object.entries(patch).filter(([k])=>allowed.includes(k));
  if(!entries.length)return;
  const args=entries.map(([k,v])=>k==='blocked_topics'?JSON.stringify(v):v);
  db.prepare(`UPDATE teams SET ${entries.map(([k])=>`${k}=?`).join(',')} WHERE id=?`).run(...args,id);
}
export function rateAndReserve(team, requestedTokens, reserveCost){
  const now=Date.now(), reservation=id();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM rate_events WHERE ts<?').run(now-60000);
    const n=db.prepare('SELECT COUNT(*) AS n FROM rate_events WHERE key_id=?').get(team.key_id).n;
    const fresh=db.prepare('SELECT * FROM teams WHERE id=?').get(team.id);
    if(n>=fresh.rpm) throw Object.assign(new Error('requests_per_minute_exceeded'),{status:429,code:'rate_limit_exceeded'});
    if(fresh.used_tokens+requestedTokens>fresh.token_budget || fresh.spent_inr+reserveCost>fresh.budget_inr) throw Object.assign(new Error('team_budget_exceeded'),{status:429,code:'budget_exceeded'});
    db.prepare('INSERT INTO rate_events VALUES(?,?)').run(team.key_id,now);
    db.prepare('UPDATE teams SET used_tokens=used_tokens+?,spent_inr=spent_inr+? WHERE id=?').run(requestedTokens,reserveCost,team.id);
    db.prepare('INSERT INTO reservations(id,team_id,reserved_tokens,reserved_inr) VALUES(?,?,?,?)').run(reservation,team.id,requestedTokens,reserveCost);
    db.exec('COMMIT'); return reservation;
  } catch(e){db.exec('ROLLBACK');throw e;}
}
export function settle(reservation, tokens, cost){
  db.exec('BEGIN IMMEDIATE');
  try {const row=db.prepare('SELECT * FROM reservations WHERE id=?').get(reservation);
    if(row){db.prepare('UPDATE teams SET used_tokens=used_tokens+?,spent_inr=spent_inr+? WHERE id=?').run(tokens-row.reserved_tokens,cost-row.reserved_inr,row.team_id);db.prepare('DELETE FROM reservations WHERE id=?').run(reservation);}
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}
