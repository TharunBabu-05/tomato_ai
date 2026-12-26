const patterns=[
  [/\b(?:\+91[-\s]?)?[6-9]\d{9}\b/g,'[REDACTED_PHONE]'],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,'[REDACTED_EMAIL]'],
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g,'[REDACTED_AADHAAR]'],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/gi,'[REDACTED_PAN]']
];
export function redact(s){if(typeof s!=='string')return s;for(const [re,to] of patterns)s=s.replace(re,to);return s;}
export function redactDeep(x){if(typeof x==='string')return redact(x);if(Array.isArray(x))return x.map(redactDeep);if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,redactDeep(v)]));return x;}
export function checkTopics(messages,topics){const text=JSON.stringify(messages).toLowerCase();for(const topic of topics||[])if(topic&&text.includes(String(topic).toLowerCase()))throw Object.assign(new Error(`blocked_topic:${topic}`),{status:400,code:'content_policy_violation'});}
export function validateSchema(value,schema){
  if(!schema)return true;
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))return false;
    for(const key of schema.required||[])if(!(key in value))return false;
    for(const [k,s] of Object.entries(schema.properties||{}))if(k in value&&!validateSchema(value[k],s))return false;
    if(schema.additionalProperties===false&&Object.keys(value).some(k=>!(k in (schema.properties||{}))))return false;
  }else if(schema.type==='array'){if(!Array.isArray(value)||value.some(v=>!validateSchema(v,schema.items)))return false;}
  else if(schema.type==='string'&&typeof value!=='string')return false;
  else if(schema.type==='number'&&(typeof value!=='number'||Number.isNaN(value)))return false;
  else if(schema.type==='integer'&&!Number.isInteger(value))return false;
  else if(schema.type==='boolean'&&typeof value!=='boolean')return false;
  if(schema.enum&&!schema.enum.includes(value))return false;
  return true;
}
