import {db,createTeam} from './db.js';
const gateway=process.env.GATEWAY_URL||'http://localhost:8080';
const apiKey=process.env.TOMATO_API_KEY||createTeam({name:'Refund agent',policy:'cheapest'}).api_key;
const orderId=process.argv[2]||'TOM-1001';
const tools=[{type:'function',function:{name:'get_order',description:'Look up a Tomato order',parameters:{type:'object',properties:{order_id:{type:'string'}},required:['order_id']}}},{type:'function',function:{name:'refund_order',description:'Refund a delivered order that has not been refunded',parameters:{type:'object',properties:{order_id:{type:'string'}},required:['order_id']}}}];
const messages=[{role:'system',content:'You resolve Tomato order refunds. Look up the order first. Refund only delivered orders not already refunded. Explain the result briefly.'},{role:'user',content:`Please refund order ${orderId}.`}];
async function chat(){const response=await fetch(`${gateway}/v1/chat/completions`,{method:'POST',headers:{authorization:`Bearer ${apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:'auto',messages,tools,tool_choice:'auto',temperature:0,max_completion_tokens:250})});const data=await response.json();if(!response.ok)throw Error(JSON.stringify(data));return data;}
for(let step=0;step<5;step++){
  const out=await chat(),message=out.choices?.[0]?.message;if(!message)throw Error('no_message');messages.push(message);
  if(!message.tool_calls?.length){console.log(JSON.stringify({answer:message.content,trace_id:out.tomato?.trace_id,order:db.prepare('SELECT * FROM orders WHERE id=?').get(orderId)},null,2));break;}
  for(const call of message.tool_calls){let args;try{args=JSON.parse(call.function.arguments)}catch{args={}}let result;
    if(args.order_id!==orderId){messages.push({role:'tool',tool_call_id:call.id,name:call.function.name,content:JSON.stringify({error:'order_id_mismatch'})});continue;}
    if(call.function.name==='get_order')result=db.prepare('SELECT * FROM orders WHERE id=?').get(args.order_id)||{error:'not_found'};
    else if(call.function.name==='refund_order'){const row=db.prepare('SELECT * FROM orders WHERE id=?').get(args.order_id);if(!row)result={error:'not_found'};else if(row.status!=='delivered'||row.refunded)result={error:'refund_not_allowed'};else{db.prepare('UPDATE orders SET refunded=1 WHERE id=?').run(args.order_id);result={refunded:true,amount_inr:row.amount_inr};}}
    else result={error:'unknown_tool'};
    messages.push({role:'tool',tool_call_id:call.id,name:call.function.name,content:JSON.stringify(result)});
  }
}
