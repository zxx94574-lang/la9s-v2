// 手机推送发送（0163）：把 app.push_outbox 里没发的提醒发到各人订阅的设备。
// 谁来叫它：数据库每分钟一次 + 有新提醒时马上一次（supabase/server/0006_push.sql，用 pg_net）。
// 钥匙都在数据库 app.secret_keys：vapid_public / vapid_private / push_key（请求头 x-push-key 必须对上）。
import webpush from 'npm:web-push@3.6.7';
import postgres from 'npm:postgres@3.4.4';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 2, prepare: false });

Deno.serve(async (req) => {
  const keys = Object.fromEntries((await sql`select name, val from app.secret_keys where name in ('vapid_public','vapid_private','push_key')`).map((r) => [r.name, r.val]));
  if (!keys.push_key || req.headers.get('x-push-key') !== keys.push_key) return new Response('no', { status: 401 });
  webpush.setVapidDetails('mailto:la9s.admin@gmail.com', keys.vapid_public, keys.vapid_private);
  const rows = await sql`
    select o.id, o.title, o.body, o.url, s.id as sub_id, s.endpoint, s.p256dh, s.auth, s.lang
    from app.push_outbox o join app.push_subs s on s.user_id = o.user_id
    where o.sent_at is null and o.tries < 5 and o.created_at > now() - interval '1 day'
    order by o.id limit 300`;
  const done = new Set<number>(); const fail = new Map<number, string>(); let ok = 0;
  await Promise.all(rows.map(async (r) => {
    const title = r.title?.[r.lang] || r.title?.zh || 'LA&9S';
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } },
        JSON.stringify({ title, body: r.body || '', url: r.url || '/', tag: 'la9s-' + r.id }), { TTL: 86400, urgency: 'high' });
      done.add(Number(r.id)); ok++;
      await sql`update app.push_subs set last_ok_at = now(), fails = 0 where id = ${r.sub_id}`;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode || 0;
      if (code === 404 || code === 410) await sql`delete from app.push_subs where id = ${r.sub_id}`;   // 这台设备退订了 / 换了
      else { fail.set(Number(r.id), String((e as Error).message || code).slice(0, 200)); await sql`update app.push_subs set fails = fails + 1 where id = ${r.sub_id}`; }
    }
  }));
  // 一条提醒发到某人的任意一台设备就算发了；全失败的记次数，过 5 次不再试
  const ids = [...new Set(rows.map((r) => Number(r.id)))];
  for (const id of ids) {
    if (done.has(id)) await sql`update app.push_outbox set sent_at = now(), err = null where id = ${id}`;
    else await sql`update app.push_outbox set tries = tries + 1, err = ${fail.get(id) || 'no device'} where id = ${id}`;
  }
  // 没有设备了的提醒（订阅被删光）标成发过，免得堆着
  await sql`update app.push_outbox o set sent_at = now(), err = 'no device' where o.sent_at is null and not exists (select 1 from app.push_subs s where s.user_id = o.user_id)`;
  return new Response(JSON.stringify({ sent: ok, rows: rows.length }), { headers: { 'content-type': 'application/json' } });
});
