import fs from 'fs';
const TOKEN=fs.readFileSync('/home/claude/keys/sb','utf8').trim();
const sql=process.argv[2].startsWith('@')?fs.readFileSync(process.argv[2].slice(1),'utf8'):process.argv[2];
const r=await fetch('https://api.supabase.com/v1/projects/jqtkftmcrgfozbilvyzg/database/query',{method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({query:sql})});
console.log(r.status,(await r.text()).slice(0,+process.argv[3]||1500));
