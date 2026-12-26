import http from 'node:http';
const gatewayPort=Number(process.env.GATEWAY_PORT||8080),controlPort=Number(process.env.CONTROL_PORT||8081);
const server=http.createServer((req,res)=>{
  const target=req.url.startsWith('/v1/')||req.url==='/metrics'||req.url==='/gateway/health'?gatewayPort:controlPort;
  if(req.url==='/gateway/health')req.url='/health';
  const upstream=http.request({host:'127.0.0.1',port:target,path:req.url,method:req.method,headers:{...req.headers,host:`127.0.0.1:${target}`}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'upstream_unavailable'}}));});
  req.pipe(upstream);
});
server.listen(Number(process.env.PORT||3000),()=>console.log(`public edge :${process.env.PORT||3000}`));
