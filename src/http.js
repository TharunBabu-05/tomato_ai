export async function body(req, max=1_000_000){
  let chunks=[],size=0;
  for await(const c of req){size+=c.length;if(size>max)throw Object.assign(new Error('request_too_large'),{status:413});chunks.push(c);}
  try{return JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{throw Object.assign(new Error('invalid_json'),{status:400});}
}
export function json(res,status,data,headers={}){res.writeHead(status,{'content-type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(data));}
export function error(res,e){if(res.headersSent){res.end();return;}json(res,e.status||500,{error:{message:e.message||'internal_error',type:e.status===429?'rate_limit_error':'api_error',code:e.code||e.message||'internal_error'}});}
export function bearer(req){const m=/^Bearer\s+(.+)$/i.exec(req.headers.authorization||'');return m?.[1];}
export function cors(res){res.setHeader('access-control-allow-origin','*');res.setHeader('access-control-allow-headers','authorization,content-type,x-tomato-chaos');res.setHeader('access-control-allow-methods','GET,POST,PATCH,DELETE,OPTIONS');}
