# tools：部署和检查脚本（12-02 从容器搬进仓库，新对话直接用）

**12-03 起发网页不用钥匙**：推到 main → Cloudflare 自动构建发布 la9s.com。数据库走 Supabase 连接器。下面的钥匙只在连接器 / 自动发布都坏了时备用。

脚本里的路径还是原来的：`/home/claude/deploy2`、`/home/claude/e2e`、`/home/claude/keys`。新容器里先：

    mkdir -p /home/claude/deploy2 /home/claude/e2e /home/claude/keys
    cp tools/deploy/* /home/claude/deploy2/ && cp tools/e2e/* /home/claude/e2e/ && cp tools/devbuild.sh /home/claude/

钥匙不在仓库：`/home/claude/keys/sb`（Supabase 管理令牌）、`/home/claude/keys/cf`（Cloudflare 令牌）。没有就要 Frank 用 la9s.admin@gmail.com 登录后重新生成；没钥匙时数据库可以走 Supabase 连接器（apply_migration / execute_sql），但发不了网页。

- deploy/apply.mjs 补迁移；q.mjs 跑一句 SQL；import.mjs 整库导入（会清库，别乱跑）；testacct.mjs up|lock|down 测试账号 T900
- e2e/ sweep 宽度扫、strict 十个岗位、crawl 点按钮、qcount 每页查询数、realsrv 真服务器走一遍、loginflow 登录页
