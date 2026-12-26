import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const children=['gateway.js','control.js','trace-worker.js','eval-worker.js','edge.js'].map(file=>spawn(process.execPath,[fileURLToPath(new URL(file,import.meta.url))],{env:process.env,stdio:'inherit'}));
let stopping=false;function stop(){if(stopping)return;stopping=true;for(const child of children)child.kill();setTimeout(()=>process.exit(0),500);}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
for(const child of children)child.on('exit',(code)=>{if(!stopping&&code!==0){console.error('service exited',child.spawnargs[1],code);stop();}});
