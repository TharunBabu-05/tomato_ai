import fs from 'node:fs';
import {queuePath} from './config.js';
import {redactDeep} from './guardrails.js';
let pending=0,dropped=0;
export function trace(event){
  if(pending>10000){dropped++;return;}
  pending++;
  fs.appendFile(queuePath,JSON.stringify(redactDeep(event))+'\n',()=>{pending--;});
}
export function traceQueueStats(){return {pending,dropped};}
