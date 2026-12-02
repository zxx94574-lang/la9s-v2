import fs from 'fs';
const REF='jqtkftmcrgfozbilvyzg', TOKEN=fs.readFileSync('/home/claude/keys/sb','utf8').trim();
const dump=JSON.parse(fs.readFileSync(process.argv[2],'utf8')); const data=dump.data; const DRY=process.argv[3]==='count';
async function run(sql){
  for(let i=0;i<6;i++){
    let r,t; try{ r=await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`,{method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({query:sql})}); t=await r.text(); }catch(e){ await new Promise(s=>setTimeout(s,3000*(i+1))); continue; }
    if(r.status===429||r.status>=502){await new Promise(s=>setTimeout(s,3000*(i+1)));continue;}
    let j;try{j=JSON.parse(t)}catch{throw new Error(r.status+' '+t.slice(0,600))}
    if(!Array.isArray(j)) throw new Error(r.status+' '+(j.message||t).slice(0,1500));
    return j;
  }
  throw new Error('busy');
}
const lit=(s)=>{ let tag='$j$'; let n=0; while(s.includes(tag)) tag=`$j${++n}$`; return tag+s+tag; };
const cur=(await run(`select table_name from information_schema.tables where table_schema='app' and table_type='BASE TABLE'`)).map(r=>r.table_name);
const names=cur.filter(t=>Array.isArray(data[t])&&t!=='account_otps');
console.log('server tables',cur.length,'in dump',names.length,'dump-only',Object.keys(data).filter(k=>!cur.includes(k)),'server-only',cur.filter(k=>!(k in data)));
if(!DRY){
  await run(`begin; set local session_replication_role = replica; truncate table ${cur.map(t=>`app."${t}"`).join(', ')} cascade; commit;`);
  await run(`delete from auth.users where email like '%@demo.la9s.com' or email like '%@staff.la9s.com'`);
  console.log('wiped');
  const colsAll=await run(`select table_name, column_name, is_generated from information_schema.columns where table_schema='app'`);
  for(const t of names){
    const rows=data[t]; if(!rows.length) continue;
    const keys=new Set(); rows.forEach(r=>Object.keys(r).forEach(k=>keys.add(k)));
    const cols=colsAll.filter(c=>c.table_name===t&&c.is_generated!=='ALWAYS'&&keys.has(c.column_name)).map(c=>`"${c.column_name}"`);
    let batch=[], size=0, done=0;
    const flush=async()=>{ if(!batch.length) return; await run(`begin; set local session_replication_role = replica; insert into app."${t}" (${cols.join(',')}) overriding system value select ${cols.join(',')} from jsonb_populate_recordset(null::app."${t}", ${lit(JSON.stringify(batch))}::jsonb); commit;`); done+=batch.length; batch=[]; size=0; };
    for(const r of rows){ const l=JSON.stringify(r).length; if(size+l>400000||batch.length>=1000) await flush(); batch.push(r); size+=l; }
    await flush(); process.stdout.write(`${t}:${done} `);
  }
  const seqs=await run(`select c.table_name, c.column_name from information_schema.columns c where c.table_schema='app' and (c.is_identity='YES' or c.column_default like 'nextval%')`);
  for(const s of seqs) await run(`select setval(pg_get_serial_sequence('app."${s.table_name}"','${s.column_name}'), coalesce((select max("${s.column_name}") from app."${s.table_name}"),0)+1, false)`);
  console.log('\nseqs',seqs.length);
}
// 核对
const cnt=await run('select '+cur.map(t=>`(select count(*) from app."${t}") as "${t}"`).join(','));
const bad=cur.filter(t=>Number(cnt[0][t])!==((data[t]||[]).length)&&t!=='account_otps');
console.log('rows on server',cur.reduce((a,t)=>a+Number(cnt[0][t]),0),'in dump',names.reduce((a,t)=>a+data[t].length,0),'mismatch',bad.map(t=>[t,cnt[0][t],(data[t]||[]).length]));
