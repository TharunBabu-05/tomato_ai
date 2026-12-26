import path from 'node:path';
import fs from 'node:fs';
export const dataDir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dataDir, {recursive:true});
export const dbPath = path.join(dataDir, 'tomato.db');
export const queuePath = path.join(dataDir, 'trace-queue.ndjson');
export const providers = ['openai','gemini'];
export const models = {
  openai: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  gemini: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
};
export const prices = {
  openai: {input:0.0125, output:0.05},
  gemini: {input:0.008, output:0.032}
}; // INR per 1K tokens; configurable estimates, reconciled with provider usage.
export const adminToken = process.env.ADMIN_TOKEN || 'local-admin-only';
