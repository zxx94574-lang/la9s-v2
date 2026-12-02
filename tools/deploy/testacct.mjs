// 测试账号（Frank 12-02 09:01 让我自己生成一次性密码测试）：一个标明是测试的员工档案，销售岗位（不是中方），测完锁住、档案标停用，痕迹都留着
import fs from 'fs'; import crypto from 'crypto';
const T=fs.readFileSync('/home/claude/keys/sb','utf8').trim();
const q=async s=>{const j=await (await fetch('https://api.supabase.com/v1/projects/jqtkftmcrgfozbilvyzg/database/query',{method:'POST',headers:{Authorization:'Bearer '+T,'Content-Type':'application/json'},body:JSON.stringify({query:s})})).json(); if(!Array.isArray(j)) throw new Error(JSON.stringify(j).slice(0,400)); return j;};
const A="select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',true);";
const cmd=process.argv[2];
if(cmd==='up'){
  const [{id:org}]=await q('select id from app.orgs');
  let e=await q(`select id from app.employees where emp_no='T900'`);
  if(!e.length) e=await q(`insert into app.employees (org_id, short_name, full_name, sys_role, emp_no, active, department, position) values ('${org}','系统测试','系统测试账号（Claude 测试用，不是真人）','sales','T900',true,'—','测试') returning id`);
  else await q(`update app.employees set active=true where id='${e[0].id}'`);
  const id=e[0].id; const p=String(crypto.randomInt(10000000,99999999));
  await q(`${A} select app.set_staff_password('${id}','${p}'); select app.set_staff_lock('${id}', false)`);
  fs.writeFileSync('/home/claude/keys/t900.json',JSON.stringify({id,p})); fs.chmodSync('/home/claude/keys/t900.json',0o600);
  console.log('up', JSON.stringify(await q(`select s.login, s.locked, s.must_change, m.roles, m.active from app.staff_accounts s join app.members m on m.user_id=s.user_id where s.employee_id='${id}'`)));
} else if(cmd==='lock'){
  const {id}=JSON.parse(fs.readFileSync('/home/claude/keys/t900.json','utf8'));
  await q(`${A} select app.set_staff_lock('${id}', true)`); console.log('locked');
} else if(cmd==='down'){
  const {id}=JSON.parse(fs.readFileSync('/home/claude/keys/t900.json','utf8'));
  await q(`${A} select app.set_staff_lock('${id}', true)`);
  await q(`update app.employees set active=false where id='${id}'`);
  fs.unlinkSync('/home/claude/keys/t900.json');
  console.log('down', JSON.stringify(await q(`select s.login, s.locked, s.last_login_at is not null seen, e.active, m.active m_active, (select banned_until from auth.users u where u.id=s.user_id) banned from app.staff_accounts s join app.employees e on e.id=s.employee_id join app.members m on m.user_id=s.user_id where s.login='T900'`)));
}
