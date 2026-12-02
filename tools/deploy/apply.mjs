import fs from 'fs';
const REF='jqtkftmcrgfozbilvyzg', TOKEN=fs.readFileSync('/home/claude/keys/sb','utf8').trim();
const dir='/home/claude/la9s-v2/supabase/migrations/';
async function run(sql){
  for(let i=0;i<5;i++){
    const r=await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`,{method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({query:sql})});
    const t=await r.text();
    if(r.status===429||r.status>=502){await new Promise(s=>setTimeout(s,3000*(i+1)));continue;}
    let j;try{j=JSON.parse(t)}catch{throw new Error(r.status+' '+t.slice(0,600))}
    if(!Array.isArray(j)) throw new Error(r.status+' '+(j.message||t).slice(0,1500));
    return j;
  }
  throw new Error('busy');
}
const done=new Set((await run('select version from supabase_migrations.schema_migrations')).map(r=>r.version));
const extra=process.argv.slice(2);
for(const f of fs.readdirSync(dir).sort()){
  const v=f.slice(0,4), name=f.slice(5,-4);
  if(done.has(v)) continue;
  const sql=fs.readFileSync(dir+f,'utf8');
  const t0=Date.now();
  try{
    await run(`begin;\n${sql}\n;insert into supabase_migrations.schema_migrations(version,name) values ('${v}','${name}');\ncommit;`);
    console.log('ok',f,Date.now()-t0,'ms');
  }catch(e){ console.log('FAIL',f,'\n',e.message); try{await run('rollback')}catch{}; process.exit(1); }
}
for(const f of extra){ try{ await run(fs.readFileSync(f,'utf8')); console.log('ok',f);}catch(e){console.log('FAIL',f,e.message);process.exit(1);} }
console.log('done');
