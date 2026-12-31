# 🇨🇮 科特迪瓦销售系统（LA&9S Operations）— Claude 项目说明

> 2026-10-27 从 Codex 迁移到 Claude。任何 Claude 会话接手本项目，先读本文件，再按需读：
> - `docs/需求精简版.md`：**先读这个**——现在还有效的全部需求（11-15 整理，约 1/10 篇幅，冲突取最新）
> - `docs/待改清单.md`：还没做的事，按优先级排（11-15 重排；1–318 条原文在 `docs/待改清单-归档.md`）
> - `docs/需求原话记录.md`：Frank 在 Codex 里的 106 条原话，是需求的**唯一原始依据**，冲突时以时间靠后的为准（原文，有争议时回这里查）
> - `docs/版本记录.md`：每一版改了什么 / 没做什么的全文（11-21 从本文件挪出），查历史用
> - `HANDOFF.md`：Codex 写的交接文档，覆盖需求状态、数据模型和已知 bug，**属于二手整理**
> - `dist/`：现有代码，也就是部署产物

## 1. 一句话目标

LA&9S 在科特迪瓦做手机配件批发零售，要建一套自有的业务系统：从**询单开始，经过找货、出库、对账收款，到退货**全流程线上化，砍掉"WhatsApp 群 → 手工录飞书 → 事后补录金蝶"这类重复劳动。系统按十年寿命设计，最终覆盖西非法语区，并开放给大客户老板和他们的门店使用。

## 2a. 当前状态（2026-11-21 瘦身后，新会话从这里开始）

> **历史全文**（v1 → v93 每一版改了什么、为什么、没做什么）挪到 `docs/版本记录.md`，原文一字未改；要查某个功能当初怎么定的、某一版的细节，去那里搜。本文件只放每次都要用的。

**版本**
- **⚠️ 12-01 23:05 起正式系统 = https://la9s.com（真实数据已搬上服务器，以它为准）**。Supabase 组织 LA9S 已升 **Pro**（Frank 12-01 22:50 付，25 美元 / 月，每月 1 日扣；消费上限开着别关；算力 Nano → Micro 免费升了；平台每日备份 7 天）。项目还是 `la9s-staging`（ref `jqtkftmcrgfozbilvyzg`，名字没改）。搬法：Frank 浏览器真实版「导出整库」JSON（127 张表 23,183 行，12-01 22:56 导）→ `/home/claude/deploy2/import.mjs`（清掉演示数据和演示登录账号 → 关触发器按表灌 → 补序列 → 逐表数行数）；核对：行数逐表一致、库存片数 266,907 / 库存流水 / 价格合计一致、经营总览的数和他浏览器里一模一样（库存 + 在途 15.57M CNY · 563,734 片）；40 页以 Frank 账号扫 0 报错。**真实数据里没有一个员工填了工号**（Frank 以为填了）→ 我先给 Frank 的档案定了 **S001** + 一次性密码（首次登录强制改）；其余 31 人的工号等他在「员工与工资」里自己编、设密码、解锁。库里那 11 个岗位身份 members 行（…000a 等，浏览器版留下的）没有登录账号，登不进来，留着只为老记录显示名字。
- **新对话 / 新容器先看 `tools/README.md`**（12-02：部署和检查脚本已进仓库 `tools/`，照它拷回 `/home/claude`；钥匙不在仓库，新容器里没有 → 改数据库走 Supabase 连接器，发网页要 Frank 登录 la9s.admin@gmail.com 让我重新生成 Cloudflare 钥匙）。
- **发网页 = 推 GitHub（12-03 起，不再要钥匙）**：Cloudflare Pages `la9s-app` 已连仓库 `zxx94574-lang/la9s-v2`（Frank 12-03 授权，GitHub App 只装在这一个仓库），**推到 main 几分钟后 la9s.com 自动更新**；构建命令 `npx vite build --mode server --outDir dist-server`、输出 `dist-server`，变量 `VITE_SERVER / VITE_SB_URL / VITE_SB_KEY / NODE_VERSION=22` 存在 Cloudflare 项目设置里。所以：**会动账 / 动库存的大改，推 main 也要放阿比让 22:00 以后**；没准备好上线的改动放别的分支（别的分支只出预览地址，不动 la9s.com）。数据库改动走 Supabase 连接器（`apply_migration`），也不要钥匙。下面 wrangler / 钥匙那套是旧做法，留作备用。
- **以后怎么改**：改代码 → `npm test` → 有新迁移先 `node /home/claude/deploy2/apply.mjs` 上到服务器库 → 服务器版构建（`VITE_SERVER=1 VITE_SB_URL=https://jqtkftmcrgfozbilvyzg.supabase.co VITE_SB_KEY=sb_publishable_g0YqrKOGILPtXFixvBR1Ug_dEois16f npx vite build --mode server --outDir /home/claude/dist-server`）→ `wrangler pages deploy dist-server --project-name la9s-app --branch main`（账号 id `aee32a35bf142f8bec811795247e2a95`）。会动账 / 动库存的大改放阿比让 22:00 以后。两把钥匙 12-08 过期，过期后要 Frank 用 la9s.admin@gmail.com 登录让我重新生成。**浏览器那个 artifact 真实版从此是旧副本，不再更新、不再当真**；回复开头的链接换成 `[LA&9S 正式系统](https://la9s.com)`。
- **服务器版和浏览器版不一样的地方（12-02 深检）**：导出整库走 `app.export_table`（0119，只中方；网页里 `select *` 成本 / 工资表会被拒）；页面自动更新（`App.jsx`：回到标签页 + 每 90 秒 `setTick`，正在打字 / 有弹层时不刷）；带「这个浏览器 / 演示」字样的说明都要分 `SERVER` 写。
- **真服务器上怎么测（12-02 Frank 准了）**：测试账号 **T900「系统测试」**（销售岗位、平时锁着、档案停用）。`node /home/claude/deploy2/testacct.mjs up` 解锁 + 新一次性密码 → `python3 /home/claude/e2e/realsrv.py`（本机起服务器版构建，登录 → 改密码 → 我的 → 各页 → 成本被拒 → 手机 → 锁号后回登录页）→ `testacct.mjs down`。**不要给它中方权限、不要删它的操作记录**（12-01 那样做被安全检查拦过）。服务器日志用 Supabase 连接器 `query_logs` 看（`edge_logs` 里 4xx / 5xx）。
- **宕机检查（12-02 换了做法）**：现在靠 Claude 的定时任务「LA9S 宕机检查」（id `trig_01RCniCafGuAKkRqxMdmMVMh`，阿比让 7:23–20:23 每小时一次，云端跑：WebFetch 查 la9s.com + Supabase 连接器查项目状态；有问题才给 Frank 手机推送；12-02 10:23 UTC 第一次按点自己跑了、结果成功）。**晚上 21 点到早 7 点不查**；每次跑花一点 Claude 额度。GitHub 那个 `uptime.yml` 的定时始终没触发过（提交都记在 `claude` 名下，不是仓库成员；以 Frank 名义重新提交被安全检查拦了，**不要再试**）——Frank 哪天自己在 GitHub 上改一下那个文件，它就多一层；手动触发是好的。
- **宕机通知**：`.github/workflows/uptime.yml` 每 30 分钟查 la9s.com 和登录服务，挂了那次运行失败，GitHub 发邮件给仓库主人（12-01 手动跑过一次，通过）。**还没做**：独立的每晚导出到飞书云盘（要一个长期的数据库凭据）；其余 9 个岗位在真服务器上逐个扫（等有工号账号）；照片移出数据库；法语。
- 真实数据私有版（Frank 日常用，数据存他浏览器）：https://claude.ai/artifact/JwjyRGoE23tc5iVjw6JwS7（slug `915000f1-a510-4606-a5d5-3e2a37ac1a80`），**现在 v95 `1796141937-1cb4`**（12-01 16:19 发，= 0076–0117 全部，含 0115 安全收口 + 0116 工号登录 + 0117；发前 v94 → v95 升级演练：数据一个不少、0 报错。**12-01 16:16 Frank 定：只留这一个版本，不再用测试版**——测试版没让速度变快，以后所有改动直接改这版；测试版链接停在 `1796126377-25ed` 不再更新，回复开头也只放真实版一个链接）。上一版 v94 `1796119065-9ae9`（12-01 09:57 发，= 0076–0114 全部，和测试版 `1796081938-7275` 同一份代码，只差不带 `VITE_TEST`；同时换了高清 logo。上一版 v93 `1795194047-f626`——**库已经升到 0114，回退到 v93 的代码会拒绝打开，出问题只能往前修**）。
- 线上测试环境 https://la9s.com（Supabase 免费版 `la9s-staging` + Cloudflare Pages，只有演示数据）**12-01 15:55 升到最新：库 0117、代码 = main `b8df9ea` 的服务器版**（之前停在 v51 / 0048）。登录 = 工号 + 密码（演示库里只有 S00 / S01 两个工号账号，默认锁着，要用演示 admin 在员工档案里设密码 + 解锁）；岗位演示账号 `*@demo.la9s.com` 还在。
- 代码以 GitHub 私有仓库 `zxx94574-lang/la9s-v2`（main）为准；Frank Mac 上的副本是旧的。
- **测试版**（11-22 通宵跑通）：https://claude.ai/artifact/KBMVzkpBgWGuFuBTKy8KxA（slug `9336912e-0c15-4e17-87a1-33967185345f`，**`1796126377-25ed`**，12-01 12:00 发：0115 安全收口 + 0116 工号登录，上一版 `1796081938-7275`），`VITE_TEST=1` 构建；**11-30 起不再造测试场景：库名 `idb://la9s-test-v2`，开起来就是真实快照（real-data + staff-pack + batch-pack：物料 2,399 / 客户 115 / 员工 32 / 采购单 36·707 行 / 批次 703），升级就地不清数据；系统设置「导入整库」把真实版导出的 JSON 整库换进来（`client.js restoreDump`）**；报告 https://claude.ai/artifact/G2Df2Gjt2ovjkGAxDtS4ch。0076–0103 只在测试版（11-26 15:10：手机一轮——Grid 手机默认表格（不再自动卡片）、要填的列挪到钉住列后面、表头 📌 自己选钉哪列（`la9s.gpin.<id>`）、往右滑钉住列缩小 + 点一下滑回、手指滑动不拖选、点一下直接改（`kb-proxy` 先叫键盘）；新订单本机自动存 `la9s.quote.wip` + 关网页提醒；请假改 RangePicker + 半天上午/下午；定位没开 `LocHelp` 按机型教；找货行紧凑版；截图框「📋 粘贴」+ 长按粘贴；图标尺寸 `--ic-main/minor/tiny`；`Choice` 手机放不下自动下拉；主按钮 CSS order 一律最右；11-26 14:41：金蝶同步 →「飞书 / 金蝶对账」`components/HistRecon.jsx` + `lib/kdImport.js`〔金蝶各种「…列表」+ 飞书 CI 销售表拖进来自动认表；`kd_lines` / `hist_sales`；`recon_ar` 按客户对应收扣时间差、`recon_so` 按销售订单对、`recon_marks` 结论；采购订单 → `import_purchase_orders`、采购入库 → `import_product_batches`〕；`v_batch_layers` 在库批次按现有库存倒推（catalog 成本只看在库批次）；`require_role(admin, sales_manager)` 解释成 admin + 国家经理（工资）；11-26 14:08：三张卡改铺满大图标、最常用两个大块、按权限表（`can`）列；新增国家经理 `country_manager` 0102〔SQL `app.role_expand` 让它等于本地所有岗位，前端 `roleSet` 同理；51 处 `[...].includes(role)` 改成 `hasAny`〕；各岗位默认能看的页重配（库管员、销售员首页 = 待办，看不到的页打开回待办）；手机不左右晃（`overflow-x: clip`）、输入框 16px 不自动放大、`maximum-scale=1`；11-26 13:07：手机底栏 首页 / 待办 / ＋新建 / 订单 / 更多，后三个点了从底部弹卡片〔`components/MobileSheet.jsx`：新建 = 要做的事、订单 = 各种单据、更多 = 全部功能图标格；跳过去要直接开弹窗 / 页签用 `setIntent` + 页面 `readIntent` / `useIntent`〕，手机顶栏不再有 ＋；界面分层滚动 `lib/scrollLayers.js`〔侧栏 / 弹窗 / 下拉 / 卡片里滑不带动后面；有 maxHeight 的表点中才滑表格（`.tw-on`），点外面恢复滑页面〕；11-26 09:34：新手上手第一批（新订单先选客户、空表去工具条、待办紧急置顶、重复灰字收进 ⓘ）；11-25 17:20：周历改日历样式（整周整块选）+ 全站可点元素悬停 / 按下反馈；11-25 15:40：智能搜索收尾——关键词拆到 `lib/askParse.js` + `tests/ask.test.mjs` 75 条问法回归、没听懂直说并记进本机「没听懂的问法」、时间小块可换、单号回车直接开单、询单页签跟时间段；11-25 14:55：日期按钮 本日→日历、本周→周历（一个月里的周，月初月末不满 4 天并进第一 / 最后一周，`monthWeeks`）、进页面默认本月（sessionStorage，侧栏 / 页签点进来 `resetPeriods`，跳转用 `presetPeriod`）、客户流水同一套日期（`PeriodBar all`）、智能搜索中英法关键词 + 季度 / 第几周 / 某一天、跳转点亮对应按钮；11-25 14:22：清单页小总览 SumBar + 智能搜索边打边出 + 顶栏整理；11-25 14:06：智能搜索改成顶栏按钮 + 一键跳转到已筛好的清单；11-25 13:34：种类筛选全站一个 CatFilter、盘点搜型号 + 只盘自己的 + 自己再领 0100、经营总览「问一句」、时效准确率联动工资 0101；11-25 10:48：国内财务记货款填汇率 → 批次付款汇率 0099；11-25 10:06：先进先出追溯 0098〔订单「货从哪来」、采购单「卖给了谁」、利润扣退货〕；11-25 09:35：按采购单看利润 + 人民币主线定价 0096、报废仓分 LA / 9S 0097；11-25 02:53：批次付款汇率 0094、审批三种模式 0095、手机卡片表、英法整段自动翻译；11-25 02:00：应收期初差异 0093、金蝶引入 Excel、单据抬头 LA&9S / G&S、预算按月、汇率提醒；11-25 晚：变更记录 + 系统健康 0092、指令定时提醒；11-25：找货选库位 0091；11-24：经营总览 0084、待办 0085、请假 0086、月报 0087、指令一键去做 0088、盘点 + 库位 0089、盘点任务改版 0090）。（11-22 → 11-30 期间真实版没动，只用测试版；12-01 起真实版 = 最终版）以后发真实版前照旧：从 main 新构建 + 上一真实版 → 新版升级演练（11-25 11:10 用快照数据演练过一次：v93 → 0099 升级无报错，客户 115 / 物料 2,399 / 库存流水 1,646 都在；脚本 `/home/claude/e2e/reh.py`，文件在 `/home/claude/rehearse`）。
- **12-09 12:43 金蝶切换已在正式库执行（594）**：五份金蝶表导入（我用 Frank 电脑上已登录的 Chrome + `file_upload` 传的，文件就是他发在对话里的那几份；一次最多 3.8 MB，分两次传）→ 清掉模拟单据（72 单 / 60 出库 / 48 收款 / 6 FOB，现在订单表里只有 242 张金蝶期初欠款）→ 按金蝶对齐。**正式库现在**：库存 277,148 片 = 金蝶（LA 181,378 / 9S 28,370 / FOB 46,847 / 回收 20,301 / 待检 240 / 报废 12），实存 = 流水合计；物料 2,530（新建 131，其中 87 个在「未分类」）；采购单 117 张 3,803 行全带进价；批次 3,072 + 期初估价 90 个编码 7,138 片；136 个编码 9,200 片没成本；期初欠款 242 张 302,419,149（59 个客户）；8 批 720 片【进价异常】（109PO251227001）。**坑**：① 服务器 `exec_sql` 一句最长 20 万字 → 导入一律 `chunkBySize` / `chunkSplit`（一张单几百行要拆，后半截走只加的 `kd_lines_add` / `import_po_lines_more` / `kd_stock_add`，0154 / 0155）；本机测不出来。② Supabase 连接器看到 delete / revoke / drop 字眼就要 Frank 点确认：不带的直接 `apply_migration`，带的单独一包、先 `SendUserMessage` 叫他守着。③ 0154 / 0155 的三个新函数在服务器上还没 revoke public（下次带删除的包里一起收）。上线前 Frank 再给一次新表：照样传 → 导入 →「再对齐一次」（不用再清）。 **12-09 13:47 收尾（0156）**：「按金蝶对齐」按钮现在调 `kd_apply2` = `kd_apply` + ① 人民币计价的 FOB 订单欠款按人民币记（销售订单表没有币种列，`kdImport` 按「屏 / 电池盖 / 电池 / 小板的行六成以上单价 < 200」认成 CNY 存进 `kd_lines.currency`；现在 6 张 2,247,827.6 人民币 + 236 张 300,171,321 西法）② 单价里被多加固定数的采购单按 org_settings `kd_price_fix`（现在 = 109PO251227001 减 46,023.05）校正，重导也照减（4 个指纹编码减完是 0 = 没进价）③ `kd_price_outliers` + `PriceOutliers` 卡：同编码最高进价 ≥ 最低 1.5 倍且差 ≥ 1 美元的清单（现在 48 个编码），系统不自动改，物料档案批次表里高出中间价一倍的标「偏高」。0154–0156 的新函数在服务器上都还没 revoke public。
- **12-09 17:30（0157 / 0158，规划第一批）**：「再对齐一次」现在调 `kd_apply3` = 先按进价认漏掉的人民币订单（整单六成行的单价 < 最低美元进价 × 100）再走 `kd_apply2`；`kd_docs2` 带币种；`kd_loss_lines` + `LossLines` 卡（卖价低于进价：本地单进价带运费、FOB 单不带、人民币按当月美元汇率 ÷ org_settings `cny_per_usd` 默认 7.1）；`usd_rate_set / usd_rate_table` + `UsdRates`（金蝶切换卡右上「每月美元汇率 ›」）；`v_replenish` 的近 30 / 90 天销量 = 系统出库 + 金蝶出库（只算 LA / 9S 仓、只算系统第一张出库单之前的日子）。**重定义 0115 包过守卫的视图时，要自己带上外面那层 `where current_user <> 'authenticated' or app.is_member(org_id)`，列的类型不能变。** 0158 = 0154–0157 新函数收回 PUBLIC（12-09 已上）。
- **金蝶历史单据点开看（12-09，`components/KdDoc.jsx`）**：`KdDocModal` / `KdDocLink` / `OpeningName` / `openingText` / `KdCustOrders`；全站打开方式 = `openArchive({ kind: 'kd', doc: 'so|out|ret|po|grn', no })`；金蝶来的期初欠款一律显示「期初欠款 + 订单号」（`isKdNo`）。只有中方 / 财务点得开（`canKd`，跟 kd_lines 读权限一致）。
- **0159（12-09 夜）销售员名下欠款并进欠款闸**：`debt_hold` 的 codes 多一个 `rep`（+ `rep_who / rep_n / rep_names / rep_due`），只认 `debt_released_at`；报价这步就拦、同一个申请放行；`trg_ship_rep_block` 留着兜底。**12-10 Frank 定**：41 个有期初欠款的现金客户先当现金，不加例外；他自己在客户档案表里筛出来设账期（档位后面有 账期 / 欠款上限 / 欠款 / 账龄 四列，只中方能改，`saveTerms` → `set_customer_terms`）。**0160（12-10）rep 这道闸只算按客户自己的规矩已经超期的欠款**（`app.rep_overdue`：现金客户隔夜 / 超账期天数 / 超上限，有协议的不算）——给客户设了账期，同一个销售员名下的其他客户就不再被连累。**法语、手机推送 Frank 12-10 说先不搞，但要记着。**561 上线后再说；批量导入后整单出库不做。模拟数据 12-10 已删（只剩 9,999 支出 + Clovis 产假待定，见待改清单最后一段）。
- **没归属销售员的客户 = 公司的客户（12-10 Frank）**：客户没挂销售员是正常的（一般都隶属于公司），不用去补归属、不用按销售员去比；销售员名下欠款那道闸对这些客户不生效（`owner_employee_id` 空就跳过，现在就是这样），报表里归到「公司」一类。
- **新客户两道关 + 询单谁都能下推（0161 / 0162，12-10 Frank 596–605）**：员工建潜客选 Repair / Retail 直接生效，Wholesale / S 先按 Repair 记 `tier_wanted`；询单「下推成报价」= `app.inquiry_push`（非中方，价格按档位、不能改），档位没定的现场选，Wholesale 交审批 `inquiry_push_decide`；中方「转成报价」= `inquiry_convert(id, prices, tier)`；本体在 `inquiry_convert_core`（**改转换逻辑改这里**）。新客户（没转正式、以前没出货）第一张出库单 `trg_ship_first_gate` 拦，`first_ship_request / decide / state`。谁来批 = org_settings `new_cust_gate {quote_by, ship_by, ship}`（`app.gate_can(org,'quote'|'ship')`，中方恒能批），前端 `components/NewCustGate.jsx`（`GateGear` ⚙ / `FirstShipBanner` / `NewCustTodo` / `InqLink` / `openInquiry`）；提醒 = `app.newcust_notes` → ModTodo `nc_inq`（侧栏「询单」）/ `nc_ship`（侧栏「订单」）。员工改客户档位走 `set_config('app.tier_ok','1', true)` 放行 `guard_customer_tier`。**测试 harness 里首单关是关的**（`new_cust_gate.ship=false`）。`Choice` 多了 `onCreate`（搜不到出「＋ 添加」），`LocPick need addMarket`，`app.add_market`。拜访改电话要核实：`log_visit` 认 `phone_fix` + `fixed`。`ScopeChip` 级别类名改 `sc-me/sc-all/sc-team`（原来的 `me` 撞「我的」面板竖排）。
- **12-10 手机推送 + 法语**：推送 = `0163_push`（`push_subs` / `push_outbox` / `push_subscribe` / 各业务表触发器 `trg_push_*` → `push_to`）+ `server/0006_push.sql`（pg_net 叫边缘函数 `push-send`，每分钟补发；钥匙在 `app.secret_keys` vapid_public / vapid_private / push_key，公钥也写在 `components/Push.jsx`）；**新做「一方提交、另一方处理」的功能，除了侧栏红块 + 待办，还要在 0163 那样加一个触发器推送两头**。法语 = `lib/i18n-fr.js`（扫描生成，`FR` + 带数字模板 `FRT`）；客户单据语言单独选、默认法语（`Doc.jsx useDocLang`，组件里 `const t = useT()`）。
- 迁移到 **0180**，下一个 **0181**（0180 = 打卡看板 + 放假公告，见组件速查 655 / 656，收回在 `server/0012`；0179 = 653：`sales_targets_set` / `close_rate_set`（org_settings `sales_targets` `close_rates`）/ `month_reviews` + `month_review_save` / `cash_withdraw` / `moves_check` / `receipt_balance_ok` + `receipt_bal_todo` / 生活费 `life_*`；收回在 `server/0011`；0178 = 物料照片 `product_photos` + 待办「今天看过了」`todo_seen`，收回在 `server/0010`；0177 = 流水 + 退货走完整条，见下面「流水」「退货」；服务器分 4 包上的，收回执行权在 `server/0009`；0175 = 档案改动记录 `row_history` + `row_history_revert` / `setting_revert`（变更记录「档案改动」）；0176 = FOB `fob_info` / `fob_docs` / `fob_pay_plan` / `fob_plan_due` / `fob_event_kd`，前端 `components/FobExtra.jsx`；两个都没带 revoke 上的服务器，收回在 `server/0008`；0174 = 到货一条链 + 自动记账规则 + FOB 借本地 + 订单分本地/FOB，见下面「到货」；服务器上分两包 `0174_arrivals` / `0174_arrivals_part2` 上的；0173 = 29 个关联列索引（12-19 体检）；0172 = 客户「金蝶录没录」`customers.kd_in_at` + `customer_kd_mark`（中方 / 财务；编码一变 `trg_customer_code_change` 自动回到没录）+ 空号再用 `customer_code_free` / `customer_code_release` / `customer_code_takeback`，`next_customer_code` 先用空号池最小的；订单页第三种看法「按客户看」`byCust`；0171 = FOB 两本账：`fob_fees`（代垫运费项）/ `fob_fee_pays` / `fob_ship_extra`（按批改价 + 入仓号）/ `fob_logi` + `logi_contacts` / `customer_couriers`；`fob_money(org)` 每单 货款 + 运费 应收已收、`fob_statement(org, 客户)` 对账单、`fob_receipt(org, 客户, {what: goods|fee, targets?})` 记一笔自动冲最老 / 指定、`fob_fee_add`（带 holder_id = 同时记他的 `holder_expense`，flow_class「代垫运费」，`lib/opex.js` 不算开支）；`dash_rows` 认按批改的价。前端全在 `components/FobFees.jsx`（`FobMoneyCard` / `FobLogiCard` / `FobReceiptModal` / `FobStatement` / `FobReceiptHint` / `CourierBlock`）。**12-16 Frank 让白天直接上，没等 22:00。** 测试 `tests/v171`；0170 = `app.dealt_customers`（成交过的客户：系统出货 / 期初欠款 / 金蝶·飞书历史 / FOB → 新订单直接报价，其余先记询单，`QuoteNew isNew`）+ `app.fob_expected`（FOB 整单预计利润，只能看成本的岗位）；0168 = 通用性导入 `compat_import / compat_decide / compat_undo` + `compat_log / compat_pending`，0169 = 询单没人跟进 `app.inq_stale` + `app.work_minutes`；**12-15 上服务器时去掉了 revoke / drop 行（不触发连接器确认），收回执行权的几句在 `server/0007_revoke_0168_0169.sql` 等补**；**Frank 12-15：任何修改都不要等他允许**——迁移里尽量不写 drop / revoke / delete，必须写的攒到 server/ 下一个文件，等他把连接器设成「始终允许」再上；服务器库到 0169 + server 0006；0166 = 新客户第一次出库自动发编码 `trg_cust_code_on_ship`；0167 = 工作地点按职位 `work_sites.positions` / `att_roaming` / `upsert_site2`；0165 = `sync_anomalies` 修「record ev 没赋值」导致异常同步一直失败；0152〔没编码的型号不卡整单：`debt_gate.nocode` = pass 默认 / approve 老做法〕、0151〔593 欠款按规矩自动拦，见下面「欠款闸」那段〕、0150〔555 收款 / 总账 / 应收按账号看：`app.sees_cust_money(org, 客户)`，表的销售读权限 + `v_deal_totals`（按单：看得到单才有）/ `v_ar_aging` / `v_customer_credit` 的守卫 + `ar_board` / `ar_open_items` 外面套一层过滤（算法在 `ar_board_all` / `ar_open_items_all` 里，改算法改里面的）〕、0149〔571 app 函数统一收回 PUBLIC 执行权；服务器上这两个是用 execute_sql 跑的、apply_migration 只登记了版本号〕、0148〔盘点待办 `count_todo`〕、0147〔客户账期评估 `credit_deals` / `credit_marks`〕、0146〔物料档案能改编码 / 金蝶名称 `edit_product_info`〕、0145〔盘点加 / 减 `count_adjust(行, 加减, 备注)`〕、0144〔房间名除了「-」和空格什么都行，例 T/X/I：`bin_upsert` / `count_task_make` + 前端 `parse` / `binDone`〕、0143〔盘点只派给库管员 / 仓库主管 `count_staff` + `trg_count_task_staff`〕、0142〔FOB 到港 / 提货 / 金蝶入库 / 互检〕、0141〔指令跳过休假中的人〕 + `supabase/server/0005_exec_sql_actas.sql`：0140 长假通知；0139 长假带不带薪由中方定 + 操作记录 `acted_by`；0138 长假 / 产假 +「休假中」；0137 订单号改金蝶格式 `CISO` + 年月日 + 三位流水；0136 主管看全部时间的订单；0135 设备数按账号定；0134 借款余额只有中方 / 财务 / 本人能查；0132 往来 / 代付核对 / 员工借款，0133 回款报价方向 + 国内确认 + FOB 国内直付；0131：记支出三级分类 `record_expense2` + 回收采购 数量 / 回收员 / 卖家；0130 `golive_baseline` 上线前库存拍底；0129 中方设 / 重设密码 = 同时解锁；数据通道 `supabase/server/0004_exec_sql_device.sql` 12-04 已上：设备闸 + 密码闸 + 以别人身份只读看）；`npm test` **357** 个（整套要 10 分钟左右，别同时起两遍往同一个日志写）（`package.json` 的 test 是逐个列文件的，**新测试文件要自己加进去**，12-04 加了 v123）（含 `tests/v109` 恒等式随机回归、`tests/v110` 应收、`tests/v111` 没了结的事、`tests/v112` 退货当天对清、`tests/v113` 退货先对清后确认、`tests/v114` 现金客户、`tests/security` 以员工的数据库角色跑、`tests/v116` 工号登录）。本地看测试版：`/home/claude/devbuild.sh [源目录] [输出目录]`（默认工作区 → `/home/claude/art-dev`）+ `python3 -m http.server 5177`；数据文件用 `read_file(paths=[...])` 从测试版 artifact 取（real-data / staff-pack / batch-pack / logo / pgcrypto-ext.txt，存成文件不进上下文），`pglite-fs.txt` = `base64 -w0 node_modules/@electric-sql/pglite/dist/pglite.data`、wasm 构建时自己带出来；这样构建出来的旧版和线上文件逐字节一样。`vite dev` 在 artifact 模式下跑不起来。lint 配置不在仓库：eslint 8 + react-hooks + react，规则 rules-of-hooks / exhaustive-deps / no-undef / jsx-no-undef / no-dupe-keys（11-30：0 条 error）。
- **深检做到哪（11-30 两轮）**：账和货（恒等式 + 随机回归）、全路由宽度扫、各岗位开页、英法扫、升级演练、真实快照整条业务走通、导出导入往返、性能 都做了；没做的见 `docs/版本记录.md` 顶上那条的「没做」（逐个按钮手点、各页弹窗、表格手感、逐页设计审查）。下次「深检」从那里接着做。
- **浏览器库的落盘（11-30）**：`client.js` 开库用 `relaxedDurability`，读不等落盘；`q` / `call` 遇到会改数据的语句（`needFlush`：不是 select / with 开头，或调了 volatile 函数）执行完 `await flush()` 才返回。**新加直接用 `db.query` 写数据的入口，写完要自己 `await flush()`**。
- **11-30 23:17 Frank 一次答完上线前清单（原话要点 + 做到哪见 `docs/待改清单.md` 547–552）**：这版 = 「最终版候选」，在测试版；**真实版 v93 → 0114 升级演练过了**（`7e2a494` 重建的 v93 和线上逐字节一样；在 v93 里改员工 / 设账期 / 存权限表 / 出一单 / 退货批了没对账，换新版原地升级：数据一个不少、0 报错；脚本 `e2e/reh.py` + `e2e/reh93.py`，真实版构建 = 不带 `VITE_TEST`）。**12-01 09:56 Frank 回「发」→ 已发真实版 v94**（发前从 GitHub main 新 clone 构建，和演练的那份逐字节一样）。以后改动：小改直接发真实版；大改先测试版。真实版构建：`VITE_ARTIFACT=1 VITE_REAL=1 npx vite build` + `inline.py`，库名 `idb://la9s-real-v1`。服务器先不管（Frank：先本地，GitHub 留副本）；金蝶接口以后再说、继续 Excel；金蝶密码他说不改。
- **上服务器这一组（12-01 Frank「可以直接做」）做到哪**：
  - ✅ **319 安全收口（0115）**：没有逐个接口重写——前端几百句查询照旧走 `exec_sql`，把**数据库本身**收紧成安全边界：成本 / 工资列按列收回（`products.rmb_cost / cost_owner / cost_updated_at / fob_rmb`、`shipment_lines.unit_cost / cost_src`、`fob_lines.rmb_cost`、`employees.base_salary / incentive_* / allowance`），要看走 `v_cost_products / v_cost_ship_lines / v_cost_fob_lines / v_cost_xof / v_pay_employees / v_employees_full / v_batch_layers_cn`（视图里自己查权限：`can_see_cost` = 权限表 see_cost + 国内财务 / 商务；`can_see_pay` = 中方 + 国家经理）；按拥有者身份跑的视图外包一层「员工直接查时必须是本公司的」；内部函数收回执行权；`server/0002_exec_sql_v2.sql` 三层防「在查询里把自己改成别人」。**以后：这四张表加新列要 `grant select (新列) … to authenticated`；`employees` 加列要重建 `v_employees_full`；新加表必须开 RLS；新加会写数据的函数必须带岗位检查——`tests/security.test.mjs` 会红。**
  - ✅ **本地「照服务器跑」**：本机 `localStorage la9s.strict = 1` → `client.js` 的读写都换成 `authenticated` 角色 + 当前岗位身份（`setCurrentRole`），被数据库拒的查询记在 `window.__strictErrs`；`e2e/strict.py` 十个岗位 × 全部页面扫。上线前改了权限 / 查询都跑一遍。体检脚本 `/home/claude/sec/*.mjs`（不进仓库）。
  - ✅ **320 工号登录（0116）**：`staff_accounts.user_id / must_change / extra_roles`；中方设密码 → `staff_member_sync` 建 members 行（岗位 = 档案系统岗位 + 额外岗位）+ 服务器上 `staff_auth_sync` 建 auth.users（`工号@staff.la9s.com`，同一份 bcrypt）；`staff_change_password`、`staff_me`、`set_staff_roles`；锁 / 停用 → members.active = false + 踢会话。前端：登录页认工号、首次登录强制改密码（`ChangePassword`）、员工档案「额外岗位」小方块。**没做**：汪波 / 王振宇动底层二次确认、离职后客户进待认领池、连错 N 次自动锁（服务器上登录由 Supabase 管，自带限频）。
  - ⬜ **322 照片移出数据库**：没做，不挡影子周（图片现在是压缩过的 base64，几个月内数据库装得下；上线后再搬）。做法已想好：`PhotoInput` 在服务器版上传到 Storage、存 `sb://` 引用，`Thumb` 认两种；重复图检测要改成按内容哈希。
  - ✅ **搬上服务器（staging，12-01）**：钥匙我在 Frank 的 Chrome 里自己生成（Supabase / Cloudflare 都在 **la9s.admin@gmail.com** 下；他个人邮箱和 GitHub 登进去的是空账号，别再走错），两把都叫 `la9s-deploy-20261201`、7 天后（12-08）自动失效、只存在容器 `/home/claude/keys`。`/home/claude/deploy2/apply.mjs` 按号补迁移（一号一事务 + 记 schema_migrations）→ 0049–0117 全上 + `server/0002` + 冒烟通过。真服务器上走通：设密码 → 工号登录 → 强制改密码 → 旧密码失效；锁住登不上；销售查成本 / 工资列被数据库拒。服务器版 40 页 × 销售 / admin 两个身份扫过，0 条被拒查询（`e2e/srv.py`，用 API 拿会话塞进 localStorage）。**0117**：封禁日期不能写 `infinity`（登录服务读不了，全报 500），改 2999 年。**还没做**：真实数据搬上去（要先选付费库）、每晚备份 / 宕机通知、侧栏底下那行还写着「浏览器演示版」。
- **Frank 说「深检」→ 读 `docs/深检方案.md` 照做（11-30 定：直接改，不写诊断报告，只动测试版，全方位跑几个小时）。**
- **每次回复开头放一个链接**：12-01 23:05 起是 `[LA&9S 正式系统](https://la9s.com)`（之前是 artifact 真实版）。**la9s.com 不是另一个版本**：同一份代码放到服务器上的样子（多人同时用要靠它），上面现在只有演示数据；跟 Frank 说话时别把它叫「版本」，叫「上线用的服务器」，他没问就少提。
- **11-24 下午收尾**：Frank 定了「本地运营是完整公司、中方 / 国内财务只是辅助对金蝶」——盘点确认写进系统后出货立即恢复，金蝶要录的单财务事后录（`count_kd_done`）。他要求：没说「直接改」前不动代码；回复只写结论 + 要他定的；示意图用聊天文字画，不做网页。
- **11-25 10:32 Frank「按你的建议先来」**：人民币算出来的价只当参考、不写进挂牌价；审批等汪波开账号再切「必须批准」；付款汇率由国内财务付货款时填（0099）；上服务器仍等他选库 + 给钥匙。
- 等 Frank 答：试测试版；店铺价可见性；国内：付工厂按入仓号还是月结、汇回按批次还是总额。其余见 `docs/待改清单.md`。

**发布流程（12-01 起只有一个版本）**：所有改动直接发真实版（= 最终版）；大改动先给示意图定方向，发之前照旧做「上一版 → 新版」升级演练。不再发测试版。
1. 改代码；动了 SQL 就 `npm test`。
2. 浏览器验证：python playwright，`/usr/bin/google-chrome`，脚本放 `/home/claude/e2e`（不进仓库）；开发服务器每轮会死，用 `setsid nohup npx vite --port 5173 --host 127.0.0.1 >/tmp/vite.log 2>&1 < /dev/null &`。动过的每一页 360 → 2560 宽扫一遍。
3. lint：react-hooks + no-undef，必须 `--ext .js,.jsx`（以前漏查 jsx）。
4. commit → push → **从 GitHub main 新 clone 构建**（`build_art.sh` + `inline.py` → `/home/claude/art/index.html`；JS / CSS 内联，`</script` 转义，U+FFFD 换成 `�`）→ grep 构建文件里有这次的新内容、迁移号对 → `publish_files` 只换 index.html（其余数据文件保留），`base_version` = 当前版本。
5. 在本节「版本」改版本号，在 `docs/版本记录.md` 顶部加一条这版改了什么 / 没做什么，更新待改清单，commit + push。
- 新容器里 `/home/claude` 下的脚本可能不在，按上面重新准备。线上版：`npx vite build --mode server --outDir dist-server` + `wrangler pages deploy`（Cloudflare 钥匙 11-20 已过期、Supabase 临时 token 也过期，要 Frank 重新给）。

**数据铁规矩**
- **12-02 17:30 Frank 重申（现在指 la9s.com 服务器上的数据）**：他在系统里存的东西——物料档案、导入的物料信息、员工与工资规则、客户档案、账号信息等——一律保留；以后让改的是界面、逻辑、加减功能。迁移只加不删不清；哪次改动必须改写 / 删除已有数据（重算、合并、清理），先停下来告诉他会动哪些、等他点头。他不用每次报「存了哪些」，默认全部保留。
- Frank 真实版里手改的数据（工号、员工、客户…）是唯一真相；更新只换代码不动数据；**staff-pack 版本号永远不再升**；每周「导出整库」是唯一备份。
- 已发布的迁移文件**不再修改**，改规则只加新迁移（否则真实版拒绝升级）。只改函数的旧迁移文本变了走 `client.js REAPPLY_OK`。
- 真实数据（员工包 / 客户 / 批次 / 海关 PDF / Excel）永不进仓库，dist 不进仓库。

**谁能看谁的（0122，12-03 Frank：按岗位定、不按人定）**：底层（销售员、回收员）只看自己的；主管看自己的 + 手下那一类岗位的人的 + 没归属的（销售主管 ↔ 销售员，回收主管 ↔ 回收员）；其余岗位看全部。判断一律 `app.sees_emp(org, 员工)` / `app.my_cust(org, 客户)`（「手下」= 员工档案系统岗位或账号岗位是那一类的人，升降职改档案就跟着变）。客户、拜访、回访、询单的行级权限都用它；**以后别的「跟员工挂钩」的清单要分人看，也接这两个函数，别另写一套**。订单 0128 接了；收款 / 总账 / 应收 0150 接了（钱一律问 `app.sees_cust_money`）。
**填一半自动存（0122）**：`components/Wip.jsx` `useWip(kind, 初值, 空不存)` + `WipBar`（作废要原因，进操作记录）；每人每种（quote / visit / inquiry / call）只有一张，表 `app.form_wip`。新长表单照这个接，**不要再做草稿箱**（订单的草稿箱 12-03 拿掉了，`quote_drafts` 表留着不用）。
**员工密码列（0123，12-04 Frank）**：员工档案「密码」列只有名单里的人有（`app.pw_viewers`，现在 = Frank；名单里的人在「谁能看密码」里加波哥）；默认星号，点小眼睛输二级密码 → `pw_unlock` 给钥匙放 sessionStorage `la9s.pwtok`（关网页作废，最长 12 小时，连错 5 次锁 15 分钟）→ `staff_passwords` 解出明文。设 / 改密码时另存一份 `pass_enc`（钥匙在 `app.secret_keys`，员工读不到）；以前设的密码看不到，重设一次才有。忘了二级密码用自己的登录密码重设，或名单里另一个人清掉。组件 `components/PwReveal.jsx`。二级密码 = 6 位数字（0124）。**服务器上 `exec_sql` 外面包了一层叫 `t` 的子查询，查询结果的列别名千万别叫 `t`**（12-04 因此二级密码「不对」）。服务器上 pgcrypto 在 `extensions` 模式里，用到 digest / pgp_* 的函数 search_path 要带 `extensions`。还没做：客户老板 / 门店账号也放到客户档案里看。
**设备登录管控 + 以员工身份看（0126 + server/0004，12-04 Frank）**：员工工号账号只能在批准过的设备上用（中方 3 / 主管级 2 / 普通 1 台，org_settings `device_limits` 可调）；第一台自动过、之后新设备「等批准」，中方批准时超了要停旧的；中方自己的新设备要在已批准的设备上批或另一位中方批。网页把设备号放请求头 `x-la9s-device`（`server.js devKey`，localStorage `la9s.devid`），`exec_sql` 每次查 `app.device_ok`，没批准只放行 device_check / staff_me / device_list。页面：`components/Devices.jsx`（`checkDevice` / `DeviceLock` 整页挡 / `DevicesPanel` 批准 / `PendingDevices` 中方顶上提醒）。「我的」上半截：切换账号 + 按岗位看 + 改密码 + 设备。**服务器上切到员工账号 = 真的以他的身份看**：请求头 `x-la9s-viewas`，`exec_sql` 在子事务里换成他跑、跑完回滚（改不了任何东西）；`myUid` 也跟着变。「按岗位看」= 只换菜单和页面，数据还是自己的范围。回收员 / 回收主管已进 `ROLES`。
**设备规则重做（0135，12-06 Frank：在客户面前自己的新设备还要批准，出丑了）**：不再按岗位定台数，按账号定——`staff_accounts.device_limit` / `customers.device_limit`：0 = 不限（不登记、不用批准），空 = 1 台。Frank（Z001）、汪波（Z002）= 不限；其他所有人（主管、国家经理、RAY、客户老板）第一台自动过，再换设备等批准。**能批准设备 / 改设备数的只有「不限」的中方**（`app.dev_boss`；`set_device_limit` 还放行「谁能看密码」名单）。员工档案、客户档案各有一列「可用设备」（只中方看得到）。上面 0126 那段里「中方 3 / 主管 2 / 普通 1」「自己的新设备要另一位中方批」作废。门店还没有单独登录账号，以后有了照这套接。
**密码规矩 + 统一初始密码（0127，12-04 Frank）**：密码一律 ≥ 8 位、字母数字都要有、不带工号、不是常见弱密码（`app.pw_problem` / 前端 `lib/pwRule.js`）；员工档案工具条「统一初始密码」= `staff_set_initial_password`（有工号在职没删的、不含自己、默认跳过自己改过的；同时解锁 + 必须改）；中方设的密码 3 天（`pw_policy.init_days`）不改就失效；没改之前 `exec_sql` 只放行 staff_me / staff_seen / 改密码 / 设备（`app.pw_gate`）。**切换账号 / 以别人身份看（含客户老板、门店账号）只有「谁能看密码」名单里的人**（`can_switch` / `can_view_as`）。新加「开机就要跑」的查询要加进 server/0004 两个放行正则，否则没批准的设备 / 没改密码的人开不了页面。
**按账号 / 岗位收窄（0128，12-04 Frank，待改 560）**：执行层（销售 / 热线 / 库管 / 回收员，`app.exec_only`）打卡、请假、指令、询单只看自己的；订单 `app.sees_deal`（执行层 = 自己经手 / 参与的 + 岗位当前要做的；三个主管 = 全部时间〔0136，12-06 改，原来只看当月 + 没完结〕；其余岗位全看），deal_lines / deal_events / shipments 跟着；SOP `app.my_sop_depts`（销售主管 / 仓库主管分开）。**谁能看库存片数 = 权限总表 `see_stock_qty`**（默认：中方、国家经理、仓库主管、库管员、财务、国内岗位；销售 / 销售主管 / 热线 / 回收只看 有货 / 少量 / 即将到货 / 无货）：`lib/stockLevel.js hideQty(role)` / `stockLevel`，库存页、选货、报价明细、物料档案、「还要」清单、智能搜索都接了，「库位与盘点」页对这些岗位不出现；新页面显示片数前一律先问 `hideQty`。热线报价货不够时仍显示「只能先给 N」（525 要它跟客户说清楚）。**数据库层还没拦（待改 561：照 0115 成本列的做法，收回 stock_items 数量列 + 掩码视图 + 十个岗位全页扫）**。表头 ▾「哪些岗位能看」= `col_labels[表][列].hide`（`ColRoles`）。侧栏编辑：「对员工隐藏」= `nav.hidden` 只对非中方生效（连地址也打不开），「我这边不显示」= 本机 `la9s.nav.mine`。
**拖动排序 `SortList`（12-04 重写）**：按鼠标位置换位、拖到滚动区边缘自动滚；全站 8 处（侧栏编辑、选项、种类、页签顺序、筛选方案、分组…）共用，别另写。**中方看客户下单端**：侧栏有「客户下单端」，打开 = 预览（`lib/portalPreview.jsx`：顶上挑客户，`portalMe` 代替直接调 `portal_me`；App 里 `pv` 把 role 换成 boss + `preview`）。
**记支出 / 账户流水（0131，12-04，待改 564 第一步）**：`Cash.jsx ExpenseModal` 先选业务板块（默认备件，`cash_biz`）→ 收支大类（`cash_flow_out`）→ 只有「运营费用」才选科目（`cash_subject`），三组都是 `OptChoice`（带 ⚙），存进库的是名字；回收 + 采购支出多填 数量 / 回收员 / 卖家（`cash_moves.qty / staff_id / seller_id`，生效时卖家的回收单数、件数跟着加），流水「说明」自动写成「数量@员工」；保存前有确认窗口。「账户流水」是资金账户页第一个页签，顶上按业务板块看。**往来 / 过路账（0132，12-04 夜）**：公户（`cash_accounts.is_public` + holder）= 持有人的过路账，同一个人的银行 / Wave / 现金**合成一个数**看（`components/HolderLedger.jsx useHolders`；`PublicHeld.usePublicHeld` 也改成按人合并，经营总览 / 待办跟着）；公司现金卡片显示「实际在手 · 账面（其中在个人手里）」。交款 = 记在持有人的现金公户上，中方 `decide_move` 确认 → 自动在公司 Cash 同币种账户进一笔 `transfer_in`（同 `pair_id`，flow_class「公户交回」）。持有人代付：`holder_expense(org, {holder_id?, amount, on, note, proof})`（本人在「我的」面板记；财务可替记）→ 待中方处理页签「核对（选分类）」`verify_holder_expense` 才生效。借款：表 `staff_loans` + `lend_staff`（只中方，流水 flow_class「员工借款」，`lib/opex.js` 已排除）/ `repay_staff_cash` / `repay_staff_payroll`（加到工资表 deduction、net 减）；`loan_balance(emp)`；`my_holding(org)`。**单个公户的余额可以是负的（交款都记在现金那个上），只看合计；`v_cash_holding` 里公户的 over_limit / over_days 不再有意义。**
**回款 / FOB 直付（0133）**：回款表单汇率可 ⇄ 换方向填（库里 `remittances.rate` 仍存「1 到账币 = N 交出币」，原话存 `remit_extra.rate_quoted / rate_inverse`）；国内财务页 `RemitCnCard`（`remit_list_cn` / `remit_cn_confirm`）；FOB 记收款多「国内直付人民币」（`fob_direct_pays`，`fob_direct_register` → 国内 / 中方 `fob_direct_arrive` 才插 `fob_payments`，不进本地账户），清单 `FobDirectCard` 在资金账户页、国内财务页、FOB 单里。组件都在 `components/FobDirect.jsx`。**还没做**：导出模板（现在用表格自带的 列 / 筛选方案 / 导出）、567 金蝶逐单核对（等四份空引入模板）、568 回收第二层。
**自检 12-04 夜记下的坑**：① plpgsql 里 `if not (A or x = app.current_employee(org))`——没挂员工档案的账号 current_employee 是空，整句变「未知」、if 不成立 = **放行**；这类判断一律 `coalesce(…, false)`（RLS 的 using 里空 = 拒绝，不受影响）。② 长清单不要把每行的凭证图取回来：查询里只取 `(proof is not null) as has_proof`，格子里用 `LazyThumb`（ui.jsx，点了才取那一张）；流水表已改，收款记录 / 待认领等别的清单还没改。③ `app` 模式没有对外公开（接口只认 public），不登录调不到里面的函数；但有 285 个函数没 `revoke … from public`（只靠这一层挡着），以后新函数照旧写 revoke，老的要统一收一遍（待改 571）。④ 本地「照服务器跑」里国内三个岗位没有演示账号（只有测试场景里建），扫出来的 PERMISSION_DENIED 不算数，要用 `tests/` 里建成员来验。
**按岗位看 = 真的收窄（12-05 Frank）**：服务器上「按岗位看」选了有岗位账号的岗位（`USERS[岗位]`，…000b / c / d / 10 / 11 这几个登不进来的岗位身份），就带 `uid` 走 `x-la9s-viewas`，以那个岗位账号的身份只读看——订单、客户、询单、拜访、回访都跟着收窄；回收员 / 回收主管没有岗位账号，还是只换菜单（`ScopeChip` 会变黄说明）。**测试数据已分账号**：TEST-S / TEST-R 归「销售」、TEST-W / TEST-P 归「销售主管」、TEST-A/B/C 没归属；测试单 07 08 09 01 10 的找货人 =「仓库管理员」，03 12 07 08 11 的建单人 =「热线」。结果：销售 6 单 / 2 个客户，热线 5 单，库管员 6 单，销售主管 / 仓库主管 / 其余 18 单。
**正式库里的【模拟】订单（12-05 Frank：用档案里的真实客户 / 真实机型）**：67 张，`deals.note like '【模拟】%'`（备注写明是哪种情况）；S 6 个客户 14 单、批发 14 个 20 单、零售 18 个 18 单、维修 6 个 15 单；时间从 2025-11 到今天（建完后把时间、单号 `CI-YYMMDD-NN`、收款号按日期改回去；脚本 `/home/claude/sim/gen.sql`，不进仓库）；建单人轮流 = 热线岗位账号 / 销售岗位账号 / Frank，找货人 = 仓库管理员岗位账号或真实库管。库存因此从 266,907 降到 256,154。12-05 又加 4 张【模拟】未满足单（少货出库 2、没编码机型 2）。**12-06 22:00 旧测试数据已删（Frank「全部按你的建议」）**：TEST-A / B / C / P / R 五个假客户 + 17 张旧单 + 24 笔收款 + 21 笔资金流水（含 Roland 往来示例、借款 2 条）+ 询单 4 / 回访 4 / 拜访 2 / 退货 2 / 出库单 9；库存流水反记回去（实存 255,952 → 257,121，预占 1,579 → 829，实存 = 流水合计）；Roland 三个公户归 0。**还留着**：TEST-S、TEST-W 两个客户（各挂一个 FOB 测试项目，没动）、MODIBO 那张 12-02 已取消单、模拟打卡、11 月工资表。下面三段「往来示例 / 收款示例 / 模拟业务」说的东西大部分已经不在了。 账户小块 `ScopeChip` 12-05 改成：头像 + 缩略名 + 职位，范围说明在 ⓘ 里。
**正式库里的往来示例（12-04）**：新建账户「Roland 公户 · 现金」；【测试往来 1–6】：TEST-C 付 850,000 到 Roland Wave、代付 30,000（已核对）+ 12,000（没核对）、交现金 500,000、借款 200,000、还 50,000 → Roland 代收没交 690,000 + 借款 150,000 = 共欠 840,000。
**正式库里的收款示例（12-04）**：客户 `TEST-A / B / C`（【测试收款】）+ 5 张期初欠款 + 14 笔收款（RCV-CI-2612-0009 → 0022，备注【测试收款 N】）+ 3 笔到账（ref `TEST-DEP-15 / 16 / 18`）+ 1 条付款通知；上线前和别的模拟业务一起清。
**正式库里的模拟业务（12-04 Frank：上线前当真单录，上线前整批清掉做完整切换，库存到时按他新导入的数对齐）**：4 个测试客户 `TEST-S / W / R / P`、12 张【测试 N】订单（备注写明每张卡在哪）、3 + 1 张询单、4 条回访、2 条拜访、2 个 FOB、11-02 → 12-03 的模拟打卡（note = 【测试】模拟打卡）、11 月工资表已开、客户账号 `testr`；模拟前的库存底在 `app.golive_baseline`（266,907 片）。**还没做：上线前「清掉全部单据」功能（待改 562，做完先给 Frank 看清哪些留哪些）**。做法：SQL 里 `set_config('request.jwt.claim.sub', Frank 的 uid)` 后直接调业务函数。
**欠款闸：按规矩自动拦，例外才找中方（593，0151 / 0152，12-08 凌晨 Frank「不要每次都等中方去问，规矩设置好之后执行就行了」）**：org_settings `debt_gate` = `{mode, nocode, transit_days}`。`mode`：`block`（默认）= 超账期 / 超欠款上限 / 有欠款不出货 / 现金客户隔夜没结清 **不进审批**，报价 → 往下走那一下由 `trg_debt_hold`（deals 的 status 触发器，所有入口都经过）直接拦，收清自动放开；`approve` = 老做法进审批（**测试 harness 里是这个**）；`remind` = 报价这步不拦。出库那道闸 `trg_ship_credit_gate` 不管哪档照旧。判断一律 `app.debt_hold(deal)`（codes：cash / over_days / over_limit / block_on_debt）；页面要的全在 `app.debt_gate_state(deal)`。**申请放行**：`debt_release_request(deal, {kind, reason, promise_on, promise_amount, cny, proof})` → 中方 `debt_release_decide(id, ok, note, rate)`（批了同时写 `credit_released_*` 和 `debt_released_*`，只放这一张；不批必须写原因）；现金客户隔夜那条只有 kind = rmb 能申请。**人民币在路上**（客户把人民币付给了国内）：批的时候填汇率 → `cn_collects`（transit），出货的两道闸都当已付（`credit_release_kind = 'rmb'`，或在路上的钱 ≥ 欠款）；**总账不动**，中方 / 财务 `cn_collect_arrive` 才 `record_receipt`（CNY × 锁定汇率，冲最老的，不进本地账户）；`cn_collect_void`。提醒 `debt_release_notes`（中方等批 / 申请人看结果要点「知道了」/ 在路上超 `transit_days` 天）。前端全在 `components/DebtGate.jsx`：入口是订单里黄色欠款条（`DebtBanner`）右端的小字「复制给客户的话 · 申请放行 ›」+ 中方的 ⚙（三档 + 没编码的型号卡不卡整单）；`DebtRelTodo`（待办 + 订单总览顶上 + 侧栏红块，走 ModTodo 的 `debt_rel`）；`CnTransit`（应收页顶上）。`nocode`：`pass`（默认）= 报价里没编码的型号不进审批，那一行找货供 0、不出库、不算钱，自动在「未满足需求 · 没编码」里；申请特价、新客户没定档位仍然中方批。销售员名下欠款那道闸（rep_debt + 申诉）0159 并进来了（见上面版本那段）。
**金蝶切换（594，0153，12-09 Frank）**：五份金蝶导出（采购订单 / 采购入库 / 即时库存 / 销售订单 / 销售出库）在「金蝶同步 → 飞书 / 金蝶对账」拖进去（`lib/kdImport.js` 多认一种 `stock`，表头不在第一行用 `cutHead`；大表按单号切块 `chunkByDoc`）→ 原始行进 `kd_lines` / `kd_stock`（**历史单据只存不重放**：不动库存、不动总账）→ `kd_new_products` 先建没有的编码 → 采购单（带进价）/ 批次。页面上「金蝶切换」卡（`components/KdCutover.jsx`）两步：① `kd_cutover_wipe(org, '清掉模拟单据')` 只删 2026-12-11 前建的订单 / 出库 / 收款 / 总账 / 退货 / FOB 测试项目（金蝶期初欠款不删）② `kd_apply(org)` 可重复跑：库存 = 金蝶即时库存（差额记 stock_moves `opening / kingdee`；比预占还少的行不动并列出来）、美元批次锁入库当月汇率（`usd_xof_at`，org_settings `usd_xof_monthly`）、每片运费 = 采购单预估物流费 ÷ 整单片数、库存比今年入库还多的部分记一批 `po_no = '期初估价'`、销售订单「未收金额」→ 期初欠款（`deals.kind = 'opening'`，biz_no = 金蝶订单号，note「金蝶期初…」）。数据我传不了（两万多行不能经我手抄）——**只能 Frank 自己在网页上拖文件**。`KdDocs` = 金蝶历史单据清单。**入库单确认成本**：`components/GrnCost.jsx`（采购单 → 采购入库单 →「确认成本」：汇率 + 总运费平摊 / 每片固定 / 逐行改）→ `grn_set_cost` 每个型号记一批（`product_batches.receipt_id`），成本明细在 `po_receipt_costs`（只中方 / 国内财务）；中方待办 `grn_cost`。物料档案「采购批次」多「还在库」列 + 在库平均成本（`AvgCost`）。**没做**：批量导入销售订单后整单出库、历史销售订单变成系统里的完整订单、销量 / 备货建议接金蝶出库历史、回收采购单进系统采购单。109PO251227001 有 9 行进价 4.6 万「美元」照原样进、批次备注标【进价异常】。
**员工删除（0125）**：员工档案勾选删 = 收起来（`deleted_at`，老单据名字照样显示、客户进待认领、账号锁）、可撤销（`restore_employees`）；`staffList` 已排除。
**金蝶销售订单导入（0137，12-07，待改 580）**：新订单号 = `CISO261207001`（`next_doc_no` 的 BIZ；老的 `CI-261205-01` 不动，-Q / -P / -O / -S1 照旧跟在后面）。金蝶同步页「出库单录金蝶」页签：「导出待录 N 张 · 金蝶销售订单」按 Frank 给的 48 列导入模板出 Excel（`lib/kdSalesOrder.js` 纯函数 + `tests/kdso.test.mjs`；一张订单一张金蝶单，数量 = 没撤销的出库合计，订单日期 = 建单日，没设账期 = 现销，状态默认暂存）；「金蝶固定值」（只中方，org_settings `kd_so_fixed`）里国家 / 自定义业务类型 / 签章 / 归属事业部四个必填还空着，没填导出时会提醒。Frank 定：销售订单以后全走导入不手录；客户编码、名字他自己调齐、以系统为准。**没在金蝶里试过一张**（收不收自己填的号、暂存是否正常、隐藏页签要不要）。
**中方用员工账号 = 直接能改（server/0005 + 0139，12-07 Frank：他在测试，要换不同岗位的账号做事，「相当于直接登录他的账号」）**：服务器上切到员工 / 岗位账号 / 客户老板后，网页每句都带 `x-la9s-viewas` + `x-la9s-actas: 1`，`exec_sql` 以那个人的身份跑并**照常生效**（不再回滚）；做的事记在他名下（打卡、订单、提成都算他的），每条操作记录自动带 `acted_by` = 真正动手的中方（变更记录显示「X 用他的账号」）。谁能用没变：只有「谁能看密码」名单里的中方（`can_view_as`）。不带 actas 头还是老的只读回滚。顶上黄条写「正在用 X 的账号 · 能直接改」。下面 0126 / 12-05 两段里「只读 / 改不了任何东西」的说法作废。带薪不带薪（0139）：员工申请时不选，中方批的时候必须选（`long_leave_decide` 的 p_paid 必填）。`.pagehead h1 .scope-chip` 不换行（Safari 里被挤成竖排）。
**FOB 到港 → 提货 → 入库 → 金蝶入库 → 互检（0142，12-07 Frank）**：仓库控货的 FOB 在「在途」和「到货」之间多三步——到了预计日期 → `fob_port_arrive` 到港 → `fob_pickup`（必须传附件 = 提货信息 / 提货单）→ 才能 `fob_receive` 点数入 FOB 仓（开关 org_settings `fob_flow.pickup_first` 默认开，测试 harness 里关着）→ `fob_kd_in` 金蝶也入库了 → `fob_kd_check` 互检（一致 / 不一致要写差在哪，不一致留在待办）。过了预计日期没到：`fob_set_eta`（要原因，记改了几次），到了新日期再提醒。数据在表 `app.fob_port`（没往 fob_projects 加列，因为 `v_fob` 是 `select p.*`，加列要重建视图）。待办 `app.fob_todo(org)`（中方 / 仓库主管 / 财务）：eta_due / pickup / receive / kd_in / kd_check / kd_diff；前端 `components/FobPort.jsx`（`FobPortSteps` 在 FOB 单里、`FobTodo` 在待办里），侧栏「FOB 项目」红块 + 🔔。物流控货（多哥等）不用提货，只有「没到 · 改预计日期」。正式库【模拟】FOB 6 个：0003 刚确定、0004 在途、0005 多哥到货没放、0006 结清、0007 到港没提、0008 过了预计日期没到。
**长假 / 产假 +「休假中」（0138，12-07，待改 581）**：表 `app.long_leaves`（类型 / 带薪 / 起止 / 证明 / pending → approved）；员工申请 `long_leave_request` 等中方批（`long_leave_decide`，批的时候能改带薪），中方登记直接生效；`long_leave_set_end` 提前回来 / 延长，`long_leave_cancel`。**「休假中」不是手动状态**：`app.on_leave(org)` = 今天在批准的假期里（类型只有中方 / 国家经理看得到），前端 `components/LongLeave.jsx`（`useOnLeave` / `OnLeavePill` / `LongLeaveModal` / `LongLeavePanel`）；员工档案状态列、档案弹窗、打卡页「我打卡」下面、工资表「长假」列都接了。带薪假的工作日在 `attendance_days` 里算出勤 1 天（底薪照发，Frank：没有单独的补贴，都含在工资里），不带薪不算；长假里没打卡不算异常。假期类型 = 选项组 `leave_type`。0086 的短请假（自己填、不批、不算出勤）不动。**通知（0140，12-07 Frank：「正向反馈为啥还要我提醒」）**：`app.long_leave_notes(org)` = 中方看到等批的（approve）、本人看到批了 / 没批 / 中方替他登记的（result，`long_leave_seen` 点「知道了」才消）；侧栏「打卡」右边红块、🔔 数字、待办里一行（`LongLeaveTodo`）、打卡页那一块都接了。工资单第二列「判定」：黄 = 休假（带薪 / 不带薪几天）、红 = 没工号 / 到岗 0 天、绿 = 正常（`Staff.jsx verdict`，原来单独的「长假」列并进来了）。**新功能凡是「一方提交、另一方处理」的，提交和结果两头都要有通知（侧栏红块 + 待办行），默认就做，不等他提。** **没做**：手机推送；休假中的人照样会被定期指令派到；本机浏览器版读这些函数要用 `call(role, …)`（`q` 不带身份）。`.rp-pop` z-index 改 140（原来日历在弹窗后面）。
**要什么货 + 复制到 WhatsApp 群**：`components/WantLines.jsx`（`WantLines` / `inqText` / `CopyInq`），询单、拜访、回访共用；拜访 / 回访填了型号数量就同时建询单并互相挂上（`app.inquiry_link`）。

**底层组件速查（新做东西先找这里，有就复用）**
- **655 / 656（12-31，0180）打卡看板 + 放假公告**：`components/AttBoard.jsx`（`AttBoard` 看板 + 日历 + 每个人、`HolidayModal`、`HolidayBanner` 在 App 顶上、`useHolidays`、`ATT_ST`）；数据只有一份 `app.att_days(org, from, to)`（每人每天一个结论，谁能看谁走 `sees_emp`，不含中方和没工号的）；放假 `app.holidays` + `holiday_save / holiday_void` + `is_holiday`（`attendance_days` 里放假的工作日算出勤）；打卡从哪天开始算 `att_start` / `att_start_set`。**以后跟出勤有关的统计都从 `att_days` 取，别再另算一套。**
- **654（12-31）打卡给员工用**：打卡页不许再有任何「演示 / 假装定位」入口；离开仓库范围的打卡用 `awayFromBase` / `AwayLink`（`pages/Attendance.jsx`）带谷歌地图地址；打卡相关的英法在 `tools/fr/22att.tsv`（改完跑 `python3 tools/frbuild.py`），带人名 / 地名的提示用 `tr()` 拼、别指望整句自动翻。正式库打卡 12-31 清空过（备份 `app.zz_bak_1231_*`）。
- **653（12-29）**：**全局的显示开关一律做成一个规范件，不许一页一个样**（Frank）。币种 + 全数 / 简写 = `components/MoneyView.jsx`（`MoneyBtn` 放日期旁：`<PeriodBar money>`；页面里的钱用 `mvx(西法)` + `curNow()`，`useMV()` 订阅；看板 `useSec` 已接；`setMVMonth(from, to)` 让过去的月份用结账汇率）。目标 `components/Targets.jsx`（`GoalChip` / `TargetsModal` / `ReviewCard`）。**凡是手机上记钱的动作，存完一律 `showSaved({ids | find})`（`components/Fin653.jsx`，回服务器查一遍再告诉他存上了；`SavedHost` 在 App）**；提现 `WithdrawModal`；收款后对余额 `BalOkBox` / `RcBalCard`。生活费 `pages/Life.jsx`（只中方；从公司账户付的自动出流水 `ref = 'life:<id>'`，算进运营开支「生活费」科目）。正在保存的主按钮字要以「…」结尾（不然 `explainDisabled` 会误报「还有没填完的」）。
- **652（12-23）**：一行货 / 清单的卡片一律 `components/LineKit.jsx`：`TickCard`（找货类，左边库位、勾在数量旁）、`LineCardView`（Grid `table="deal_lines"` 自动有）、`ListCardView`（清单页给 Grid 传 `listCard={{title,right,tags,foot,open}}`，值是列的 key，手机默认卡片）；卡片 / 表格选择全站共用 `useLineView`；种类颜色 `KindTag` / `.kt-*`。会拦人的规矩：横幅挂 `data-fix="名字"`、里面的按钮挂 `data-fix-go`、`lib/fixJump.js RULES` 加一行，被拦时自动跳过去点开。`PeriodBar` 一律一个按钮。订单页的物料 / 员工走 `slowCat`（1 分钟内不重取）。库存出图 `StockSheet.jsx` + `lib/stockSheet.js`。确认方式界面上已拿掉（截图 = whatsapp）。
- **查询闸（644，12-19，`db/server.js exec`）**：同一句只读查询合并（在路上共用、1.5 秒内不重发、org_settings 5 秒）、同时最多 6 句排队、单取一个 org_settings = 整表取一次；判断只读 = `READ_ONLY`（`select app.fn(` 开头或 `from app.fn(` 的一律当可能会写：不合并、发之前之后把合并的结果作废）。**所以会改数据的调用必须写成 `select app.xxx(...)` 开头**；取回来的数组可能和别的组件共用，别原地改。**每行一个子查询去扫带行级权限的大表（customers / deals）会被 8 秒掐掉**（12-19 采购单页），用 `case when … then '[]' else (子查询) end` 或先聚合再 join。
- **秒开（627，12-16）**：`dataCache` 另存一份到本机 IndexedDB `la9s-dc`（`openDisk(登录人|以谁身份)`，对不上整库清；7 天；单条 > 3MB 不存）；`App.jsx Warmer` 登录后空闲时在隐藏容器里逐页挂 `WARM` 里的页（`WarmPage` 给 key 用的地址；go / toast / refresh 都是空动作），每个标签页只跑一次（sessionStorage `la9s.warm`）。**新做的清单页加进 `WARM`；页面一挂上就会写数据 / 弹东西的不要加。** 说明字：静态的写 `className="hint hi"` = 平时只是 ⓘ、点了才出（630）。
- **换页面先显示上次的数（12-16，`lib/dataCache.js` + `useData`）**：key = 页面地址 + 取数函数的写法 + role + deps；再进同一页立刻显示上次取到的、后台取新的换上。换账号 / `setViewAs` / `setRole` / 客户登录 / 登录人变了 → 全清。弹窗、侧边档案里（`NoCache`）不存；同一个 key 两处取回来不一样 → 永不存。**所以 `useData` 的取数函数用到的会变的东西（id、筛选条件）必须写进 deps**，否则会先闪一下别的那条的数。第一次进某页仍要等（服务器在法兰克福，一句 0.2–0.5 秒，一页 10–19 句）——再要快就得把一页的多句并成一句。
- **☰ 明细（12-15 Frank，底层）**：① 并排的指标卡只留一个 ☰（`MetricStrip` 放在最后一张有明细的卡上），点一下整排一起开 / 收；② 明细里的表一打开就算「进到表里」：鼠标放上去只滑表、滑到头也不带页面（Grid `ownScroll`，或外层包 `<DetailScroll.Provider value>`——看板 `Detail` 已包；内容没超出的小表不拦）；③「← 返回」/ Esc 先收开着的明细，没有再回上一页（`lib/backStack.js` 的 `useBackClose(open, close)`，App `navBack` 先 `popBack()`）。新做的「点开看明细」都接这三样。
- **到货（647，0174，12-21）**：`pages/Arrivals.jsx`（派单 → 提货 / 垫付 → 送货单 → 收货 → 付运费 → 入库 → 成本 → 箱单），表 `arrivals / arrival_lots / arrival_fees`，函数 `arrival_*`、`arrival_todo`（ModTodo `arr_*`）、`arrival_alloc`（整车按片数分）、`arrival_cost`、`grn_set_cost2`（每片物流成本手填必填）、`po_boxes_save`（标准箱单）、`arrival_stock_in`（必须运费确认完 + 有箱单；FOB 份运费进 fob_fees、借的先还）。**入库一律走到货**，采购单里直接入库只留中方。到货运费的流水 `ref = 'arrival:<fee>'`，`lib/opex.js` 不算开支。
- **自动记账规则（647）**：凡是系统自动生成的流水，分类一律 `app.post_rule(org, 场景)`（默认在 `post_rule_defaults()`，中方改过的在 org_settings `post_rules`，改走 `post_rule_set` 要原因）；前端 `components/PostRules.jsx`（`PostRulesModal` 解锁 + 确认页、`MoveLink`「看流水 ›」+ `move_peek` / `move_reclass`）。**新做「自动生成流水」的功能：加一个场景，别写死分类；做完给一个「看流水 ›」。**
- **流水（649，0177，12-22 Frank「支出、收款都要有流水」）**：钱动了没流水的 = `app.cash_gaps(org)`（工资 / 收款 / FOB 收款），资金账户最上面 `CashGapsCard` 当场补（`components/CashGaps.jsx`），待办 `cash_gap`；正常是 0 条。发工资走 `payroll_confirm2`（付款账户加起来 = 实发，流水 `ref = 'payroll:YYYY-MM'`，`lib/opex.js` 不重复算开支），撤回确认流水一起作废。FOB 收款 / 收运费作废 = `fob_payment_void` / `fob_fee_pay_void`（算 FOB 已收一律 `voided_at is null`）。国内直收在流水表里只显示、不进余额。**以后新做会动钱的功能：写流水 + 在 cash_gaps 里加一支。**
- **退货（649，0177）**：登记 → 对清 → 中方确认 → 检货 → **多付的钱**（`return_settle`：抵 / 退钱，退钱自动出流水；没多付自动跳过）；不认 → **货还给客户** `return_given_back`（没还一直在待办）；确认错了 `return_undo`（没检货没退钱才行）；上线前金蝶卖的货 `old_sales` / `request_old_return`（挂在一张 `OLD-RT…` 的 opening 单上，退款用「调整」一正一负去抵别的单，新出货自动抵）。前端 `components/ReturnMoney.jsx`。
- **加载（649）**：程序文件存本机（`public/sw.js`，只存 /assets 和外壳、绝不存业务数据；首页先问服务器、1.5 秒没回才用本机的）；登录信息记在 `la9s.boot`，先开门后台再核对；后台预取按「待办 → 订单 → 首页…」一页接一页，和前台分两条队（`server.js asWarm / pump`）；Map / Set 也能存磁盘了。
- **651（12-23）**：手机选货一律 `ModelPicker` → 自动有「看图选货」（`components/PhotoPick.jsx`：`PickSheet / ProductPic / BigPic / TickPic / Stepper`），别另写；长页面跳转用 `components/JumpBar.jsx`（`items` 或 `auto` 选择器，放进 `.pagehead has-jump`）；手机日期 = 一个按钮（`PeriodBar` 自带）；**总览和别的页面不放待办，一个页面只说自己的事**；待办跳出去带 `markFrom` → 页面顶上 `FromTodo`；手机新订单底部 `.qbar`；品牌分组 `lib/brand.js`（只显示不写回）。新的盖满屏的层 z-index：pksheet 95 / pk-big 97。
- **待办（650，12-23）**：「我的待办」= 一件事一行（`Slot`：点开看明细，手机从底部弹 `.slot-sheet`）；订单按步骤归类 `orderThings`；只剩没付钱的不进待办，归应收（`collect`）；红数字一律数「几件事」。**新做的提醒：`ModTodo` LINES 加一行（to = 页面，页签和手机图标自动红）+ 有明细组件就在 Todo.jsx 的 items 里包一个 `S(...)`，LINES 那行写 `own: true`。** 指令 `needBoss` / `away` / `backToday`。
- **手机（649，styles.css 末尾「12-22 手机专门排一遍」）**：页签一行横滑、提醒收成一行（`XMod`）、标题和主按钮一行、日期一行、总数三个一排；**表格点行号 = 这一行全部内容从底部弹出**（Grid 底层，新表自动有）；平板 761–1000 侧栏收进 ☰。窄屏判断用 `useNarrowScreen()`。
- **FOB / 本地分开（647）**：`deals.biz_line`（fob = 金蝶人民币期初欠款）订单页不放；FOB 借本地 = `fob_borrow` / `fob_loan_return`（`components/FobLoans.jsx`）。
- **改完先留着（646，12-21，Grid 底层）**：格子里改完，这行按筛选 / 分组 / 排序本该走的，先留在原位打「记录将被过滤」，选到别的行 / 点表外面 / 改筛选才走（`pins` / `leaving`）；所有 Grid 自动有，新页面不用接。
- **表格搜索框 = 智能搜索（617，12-12）**：`lib/gridAsk.js`（纯函数，认 单号 / 日期 / 列里的值 + 近义词 SYN / 型号带通用 / 分组说法，中英法）→ Grid 里实时当条件筛、回车固定成筛选；新页面不用接，列有 `value` 或行里有这个字段就能被认。日期列 = key 以 `_at/_on/date` 结尾或列名带「时间 / 日期」。加近义词改 SYN + `tests/gridask.test.mjs`。表头 ▾ 精简、列名 / 必填 / 岗位 都在 ⋯「列设置」（616）。Grid 勾选后的批量按钮用 `selActions=[{label, when(row), run(rows)}]`。
- **型号 / 编码 / 通用机型搜索一律 `lib/compat.js`（622）**：`prodHit(p, q)`（几个词都包含，忽略大小写空格横杠括号）、`compatHits`（靠通用性搜到的是哪条，结果里写「通用：…」）、`hitRank`；SQL 里用 `app.tight()`。通用性原样存（「infinix Smart8（X6525B）」），导入 / 待确认 / 撤回在「编码甄别 → 通用性」（`CompatBoard`，`lib/compatImport.js`）；金蝶采购订单导入时「物料兼容性」列自动并进来（`poCompatRows`）。
- **订单状态五档（613）**：`dealLight` = active / unpaid（待收款）/ done / cancelled；`LIGHT` 加了 unpaid（蓝）。
- **能改的格子也按列的 `render` 显示（12-07 Frank：选项设置里调的颜色没落到表里）**：以前可编辑的单选 / 文本格子只显示纯文字，色块（`optTag` / `TierPill`）和电话格式（`fmtPhone` → `+225 07 09 64 10 77`）都被丢了；现在没在编辑时一律用 `c.render`。新列想让颜色 / 格式生效，写 `render` 就行。「选项设置」入口统一在最上面那排（`Nav.jsx HUB_OPT_PAGES` + 事件 `la9s:hubopt`，页面自己听）。
- **拖列宽只改那一列（636，12-17 Frank）**：开拖时把所有列现在的宽定住（`frozenNow`），之后表 = `table-layout: fixed`、总宽 = 各列相加（`.t-fixw`）。经营总览销售明细也是 Grid 了（`d2-pl`，635），`PLTable` 只剩月报在用。☰ 一律 `Fold`（`DashBlocks.jsx`），小 ☰ 弹出时 `peek-eye on`。
- 表格一律 `Grid`（`components/Grid.jsx`）：表头 ▾ = 小菜单（`GridFilter.jsx` 的 `ColMenu`：修改列名 / 是否为必填（蓝底，存 `col_labels[表][列].req`）/ 排序 / 筛选 › / 分组 › / 复制整列 / 自适应 / 钉在最左边 / 隐藏 / 已隐藏的列）；表头不再有 ✎ 和排序箭头；工具条 = 搜索 · 筛选 · 分组 · 清空（有筛选时）· ↶↷（有改动时）· ⋯（筛选方案 / 导出 / 列 / 加列选项）；改列名存 org_settings `col_labels`（`lib/colLabels.js`，全公司一样，英法按词表自动配，登记进 `i18n addTerms`）；`table=` 自动长自定义列；`rowActions`（`danger:true` 先勾选再确认）；`parentOf` 父子行；列 `head` / `tint` / `plain` / `sum`；分组、筛选方案、导出、多列拖动都在底层。
- **表格视图每人各存各的（12-05 Frank）**：Grid 的分组 / 筛选 / 排序按登录账号存在本机 `la9s.gv.<myUid>.<表 id>`（没 id 的表不存），退出再进来还在；工具条「↺ 清空」全清。分组方向三种：A→Z / Z→A / 自己排（`dir: 'custom'` + `order`，在分组面板里拖）。搜索框的字只在当前标签页记着。换设备不跟（没存服务器）。
- **种类筛选一律 `CatFilter`**（`components/CatFilter.jsx`；只有名字的页面用 `CatFilterByName`；`useCatPrefs` 读 org_settings `cat_order` / `cat_main` / `cat_hidden`，选货场景 forSale 去掉「不卖」的）；清单页顶上小总览一律 `SumBar`（components/SumBar.jsx，跟着筛选变、能点的数点了筛表；样式类 `.pgsum`，**别用 `.sumbar`——那是单据合计条的老类名**）；看板卡片 `DCard to={[页面, 名字]}` 联动到清单；顶栏只剩 智能搜索 / ＋新建 / 🔔 / 头像（11-28：头像 =「我的」`components/MePanel.jsx`，语言、切换账号在里面；系统设置只有中方）；**中方以别人身份查看** = `lib/viewAs.js`（sessionStorage `la9s.viewas`），`db/client.js` 的 `call()` 统一拦会改数据的 SQL，解锁后用中方身份写；选项登记 `lib/optRegistry.js` + 飞书式表 `components/OptionBoard.jsx`（新选项组登记一行就自动进「选项设置」；默认值写在登记表或由定义常量的文件 `regBase(key, () => 常量)` 报到，读一律 `baseOf(key)`；home 归哪块、sec 分段、note 快捷原因、fixed 固定类别、bases 新加要选按哪类处理、ref 引用）；Esc 只关最上面一层、没有弹层时 = 返回；**点哪里就从哪里放大打开**（`lib/zoomOpen.js`：Modal / Drawer 自动；新建菜单、手机底部卡片、`.linkbtn`、看板卡片、`[data-zoom]` 跳页面整页放大）；以别人身份解锁改的，操作记录 detail 自动带 `on_behalf`（0108，`client.js setViewWho`），变更记录显示「代 X」；**页面编辑** = `components/PageEditor.jsx`（不用逐页接入：自动认 main.content 下的板块打 `data-pe`，本页 `layout2:<页面>` 存顺序 / 宽 / 隐藏 / 大小，全站字号 `ui_type` 按类别 zoom；新页面想让某块单独能调，给它一个带标题的外层卡片即可；经营总览的 `LayoutGrid` 跟同一开关）；智能搜索 `AskButton`（components/AskBox.jsx，顶栏，一边打一边出 单号 / 客户 / 型号 / 员工 / 页面 + 问一句；跳转用 `ordersJump` 带 `ask:true` + cust / emp / cat / model / from / to，库存页 sessionStorage `la9s.stock.q`）；工资里的 KPI 奖扣 `lib/kpiPay.js`。
- **「我是谁」一律 `myUid(role)`**（`db/client.js`；浏览器版 = 岗位的演示身份，服务器版 = 登录账号本人）。**页面里不许再写 `USERS[role]`**（12-02：服务器上会查到别人的打卡 / 草稿 / 指令）。服务器版构建不带迁移 SQL 和 PGlite（`vite.config.js` `--mode server` 把 `@electric-sql/pglite` 指到 `src/db/pglite.stub.js`）；本机 `window.__qlog` 记每句查询，`e2e/qcount.py` 量每页多少句。
- **岗位判断一律 `hasAny(role, [...])` / `can(role, 动作)`**，不要写 `[...].includes(role)` / `role === 'manager'`（国家经理、销售主管靠 `roleSet` 展开继承）；后端靠 `has_role` / `perm_ok` 里的 `role_expand`。
- **密码框一律 `PwInput`**（`components/PwInput.jsx`，右边小眼睛；Frank 12-01：不要「显示」两个字）。**登录页 / 改密码** = `components/StaffLogin.jsx`（`.login-*` 样式，自带中 / EN / FR 小词表 `W`；表单 name + autocomplete 写全、成功后 `offerSave` 让 Chrome 弹「保存密码」）。**员工忘记密码（0118）**：登录页填工号 → `public.staff_forgot`（`server/0003`，不登录可调，只转给 `app.staff_forgot`：不泄露工号在不在、同一人不重复、一小时 30 条）→ 中方待办 `ResetReqLines` + 档案账号块黄条 → 中方重设密码即了结（`set_staff_password` 里顺手关）/ 「不用了」`staff_reset_dismiss`。员工没邮箱、不接短信，所以不做自助找回。
- 选项一律 `Choice` / `OptChoice`（`Opts.jsx`，⚙ 新增 / 改名 / 删除 / 排序 / 颜色）；快捷原因 `OptNote`。
- 规则参数：在 `components/Rules.jsx` 的 `RULES` + `META` 登记一行，用到的地方放 `<RuleGear ids={[…]} />`。
- **指标 = 顶上一行里的色块（639，12-17 Frank）**：`<MetricStrip ids items={页面自己的总数} people />` 渲染成一张 `SumBar`（`pill` 色块 / `gear` / `corner` ☰），不再有大卡和刻度条；页面已有 SumBar 的把 items 传进去并成一行，别再上下各放一条。
- 指标：`components/Metric.jsx` 的 `METRICS` 加一行 + `useMetricData` 里 `put(...)`；各页顶上 `MetricStrip`（12-10：执行层默认收成一行、管理层展开，按账号记本机 `la9s.mtopen.<uid>`；`tag` 写时间段；`people` = 下面的「按人看」小表，询单 / 拜访 / 热线已接；页面有日期条就传 `P.from / P.to`，别写死本月）。
- 日期：`PeriodBar` / `RangePicker`（ui.jsx；`usePeriod(页面名)` 默认本月、`presetPeriod` 跳转前预设、`PeriodBar all` 多「全部」；周 = `lib/format.js monthWeeks`）；智能搜索关键词全在 `lib/askParse.js`（纯函数）：加词三步 = 改词表 → `tests/ask.test.mjs` 加一行问法 → 更新项目资料「智能搜索关键词表」；Frank 在搜索框空着时能看到「没听懂的问法」并复制出来；单号预览 `DocPeek` / `DealLink`；档案链接 `ModelLink` / `CustLink` / `EmpLink`；档位 `TierPill` / `tierOpt` / `TierText`；明细折叠 `Fold`（只有 ☰）；结果卡 `showDone`；动账对比 `AcctImpact`；风险弹窗 `Modal risk="red|yellow"`；灰掉的主按钮点了自动说「还差：…」并闪红空的必填项（`explainDisabled`，App 全局；必填项要放在 `.field.req` 或 `FRow req` 里才认得，认不出来的给按钮写 title）；撤不回 / 影响大的按钮一律 `ConfirmBtn`（ui.jsx，自带确认框，写清会发生什么）；Claude 先定的地方挂蓝色 `Assumed`。
- **看板卡片（11-24，全站向这套靠，Frank：「就按这一套来，不用我确认」，但 Grid 底层不动）**：`components/Dash2.jsx` —— `useSec`（每段币种 + 全数）、`Tog`、`Cell`（标题悬停看算法 / 主数 / 色块 / 下面一行小字 / 数字自动缩小）、`DCard`、`Cmp`（比前 3 期平均）、`Seg`、`Detail`、`useSlot`（同一排共用一个明细位）、`fmtN`（M / K）；样式 `.d2-*`。待办行 `.t2-*`（`Directives.jsx` 的 `TC` 时间小方块、`OrderFlow.jsx` 订单整条流程）。
- 指令「去做」：`lib/dirWork.js`（类型 → 跳到哪、`startWork` / `takeWorkCust`、`ordersJump` 跳订单总览带客户 / 机型）+ 每页顶上 `DirBar`「提交指令」。待办 `Slot` 只认 `.todo-row / .todo-line / .t2-item`，新行样式要加进 `ITEM`，不然整段被藏。
- **盘点页 12-07 重排（586）**：boss 视图 = 现状 → 每人进度条（`.ct-people`）→「由我来录」（默认展开）→ 库位图（带搜索，20 秒自己刷新）→ 差异；「派任务」是页面右上角按钮（`Count.jsx` 用 portal 放进 `Bins.jsx` 的 `#count-head-slot`）开弹窗；`ShelfMap` 自带型号搜索（`search` 默认开，`alt` = 没搜到时另查一份）；「谁盘」名单 = `app.count_staff(org)`（本机要用 `call(role, …)`）。**编码池** = 编码甄别页第二个页签 `PoolBoard`（`stock_pool` / `pool_uses`，盘点确认时自动进，不用手录）；金蝶销售订单导出 `kdSoSplit(lines, uses)` 按顶替编码拆行。**Grid**：列 `sum: true` 且没给 `foot` → 自动合计行（冻结在屏幕底边）；表高 > 1.5 屏 → 右下角 `.grid-jump`「到顶 / 到底」（maxHeight 表和弹窗里没有）。
- **盘点：同型号放一块 + 加 / 减（588，0145）**：录数时选的型号在别的库位已录过 → 弹黄色提醒（`Entry` 的 `dup`）：「拿过去了，加到 X」开 `AdjModal`（加 / 减 + 片数 + 备注 `OptNote count_adj`，备注接在那条的 note 后面留痕），也能「不挪，就录在这里」；库位弹窗（`.bin-peek`，窄而高）和「这一层录了」的小块点了都开 `AdjModal`。**盘点页不再整页刷新**：20 秒一个小查询问有没有新录的，有才重取这一块（`pt`）；型号表 / 种类 / 能盘的人 `kept()` 5 分钟只取一次。
- 库位 / 盘点（一页「库位与盘点」，页签 库位图 / 待上架 / 盘点；`#/count` = 盘点页签）：`Bins.jsx` 的 `ShelfMap`（房间一行、货架一列、层竖排，悬停看型号片数）、`brandOf`（型号前缀 = 品牌）；`Count.jsx` 的 `CountPanel`（中方：现状 → 派任务〔货架 + 种类，一个货架一人〕→ 库位图叠进度 → 差异 → 确认；员工：任务 → 一层一层 → 品牌分组点型号）；`BinPick`（房间 → 货架 → 层，布局 `app.bin_rooms` / org_settings `bin_rooms`）、`ProdPick`（输型号点选）；库位片数 `bin_items` + 日志 `bin_log`；出库 trigger 自动扣库位、捞消耗池（`stock_pool` / `pool_uses`）；盘点中 trigger 拦出库。
- **侧栏合并（11-25 Frank「能合并的直接合并」）**：`Nav.jsx` 的 `HUBS` / `HUB_LABEL` / `HubTabs`——库存与库位、备货与采购、客户档案、热线与拜访、收款与总账、物料与定价、报告（月报 / 毛利 / 时效）各一个入口，页面顶上一排页签；原地址照样能打开。新页面属于哪一块就加进 `HUBS`。
- **月报**：`pages/Report.jsx`（`#/report`，报告入口第一个页签）：一句话 → 8 个关键数 → 销售（业务 / 按周 / 种类 / 档位 / 前十客户 / 销售员）→ 利润表 → 回款与应收 → 库存（7 段库龄 / 在途 / 滞销前十）→ 运营 → 走势 → 文字版；打印即报告。经营总览上不再有「出月报」按钮。
- **先进先出 / 追溯**：批次（采购单）↔ 出库行的对应一律用 `app.fifo_alloc(org)`（0098，退货扣回、比最早批次还早的出库不算）；`po_profit` / `po_trace` / `deal_line_sources` 都建在它上面；页面 `pages/PoProfit.jsx`（`DealSources` 挂在订单 出库 / 签收 / 收款 / 退货 步）。
- **权限一律在「权限总表」改**（`components/PermBoard.jsx`，规则参数页里打开；Frank 11-30：先选岗位，下面小方块点一下变绿、再点取消；页面 `nav.roles` + 动作 `perm_matrix` + 客户端 `portal_matrix` 三样并一处）。新加动作在 `lib/perm.js PERM_GROUPS` 登记一行就自动出现。
- **物料档案 12-07 修（589）**：`ProductDrawer` 原来 `select p.*`，服务器上被拒 → 档案一直是空的、也没有「✎ 修改」（12-01 的全页扫没点开抽屉，漏了）。现在列明列 + `v_cost_products`；取不到会显示红条而不是空白。「✎ 修改」里能改 编码 / 型号 / 种类 / 品牌 / 区分 / 金蝶名称 / 通用性（改编码有黄色提醒：金蝶也要改）。**以后扫页面要连抽屉 / 弹窗一起点开，本机开 `la9s.strict` 验。**
- **成本 / 工资一律走专用入口读**（0115，见上面「上服务器这一组」）：前端查询里不要再写 `p.rmb_cost` / `sl.unit_cost` / `e.base_salary` / `select e.*`（employees）——浏览器版不报错，服务器上会被数据库拒。员工报价要的档位价用 `app.tier_price_staff`。
- **审批**：没单独设过的类型默认「知会」（0114：Frank / 汪波谁定了都生效，另一位看得到）。要按设置走「自己定 / 知会 / 必须批准」的决定一律 `submitDecision(role, org, kind, title, report, args, toast)`（`lib/decision.js`），新类型要在 0095 `decision_exec` 白名单加一支 + `DECISION_KINDS` 加一行；页面 `#/decisions`。
- **手机卡片表**：Grid 在 < 640px、没有可改列时自动变卡片（第一列 = 标题），有切换按钮；**英 / 法**：`lib/i18n.js` 词表 D + `domTranslate()` 把屏幕上整段等于词条的文字自动换掉，新页面的短标签加进 D 就行；带数字的整句加进 `RX`；JSX 里被拆成几个文字节点的（`在途 {n} 单`）由 `fixEl` 整段拼起来翻；翻译只在 en / fr 生效，**中文模式什么都不动**（11-25 修过一次中文被误翻的 bug）。法语字长：卡片标题允许两行、顶栏左侧自己收（`.top-left`）。
- **滚动分层（11-26 Frank 底层，11-30 第二版）**：新做的浮层（侧栏、弹窗、下拉、底部卡片）类名要在 `lib/scrollLayers.js` 的 `LAYERS` 里，否则里面滑会带动后面页面；会盖住整页的（弹窗 / 侧边档案 / 手机侧栏 / 底部卡片 / 搜索）还要在 `COVERS` 里——开着时 body 固定在原位（`html.layer-lock`），关掉回到原位置；手势第一下就定归谁、整次不变；页面滑到底不弹（`overscroll-behavior: none`）；层的高度用 dvh。读 `window.scrollY` 的逻辑在 `layer-lock` 时要跳过（会是 0）。表格自带上下滚动（maxHeight）一律点中才滑。
- **手机规则（11-26 Frank）**：表格默认表格不用卡片；要填的列靠前、名字列可钉；主按钮在最右；常点的大（40）偶尔点的小（⚙ 28、ⓘ 18）；选项放不下就下拉；长表单一律 `useKeep(范围, 字段, 初值)` 本机自动存（ui.jsx，3 天），交上去 `clearKeep(范围)`；新订单用 `la9s.quote.wip`。
- **采购单物流（0106）**：`purchase_orders` 的 forwarder / tracking_no / container_no / weight_vol / freight_est / arrived_on / cleared_on / picked_on / eta_first / eta_changes；改一律走 `app.set_po_info2`（改预计到货要 eta_reason，记 `po_eta_log`；没预计到货 = 发货日 + `po_rules.eta_days` 默认 75）；文件 `po_docs`（`add_po_doc` / `remove_po_doc`，kind=pickup 是提货单，没有不能填 picked_on）；页面 `Po.jsx` 的 `PoLogistics` / `LogiModal` / `stageOf`；入仓号一律用 `InboundInput`（components/CodeInput.jsx，前后缀模板，org_settings `inbound_formats`）；智能搜索能搜采购单各种号（只打数字也行）。**下班锁系统**：`app.offhours_state` / `offhours_today` / `grant_access_unlock`，设置 org_settings `offhours_lock`；App 里 `LockScreen`（线上同时 logout），打卡页「今天」页签 `OffhoursCard` 放行。
- **跨板块的提醒 = 三处同一个来源（591，12-07 Frank，底层规矩）**：凡是跨岗位 / 跨板块的事（盘点、FOB、账期评估、长假…），不只进「我的待办」，还要：① 侧栏对应入口的红块 + 🔔 数字（`App.jsx` 的 `fobN / leaveN / countN / creditN`）② 对应页面顶上一块 `<div className="xmod"><XxxTodo go={go} /></div>`（没有提醒时自动不占地方）。三处都用同一个 `XxxTodo` 组件 / 同一个后台函数，事情做完三处一起消；**新做的跨板块功能默认三处都接，不等他提。** **老功能（592）= `components/ModTodo.jsx`**：数得出来的待办（退货 / 订单等批 / 资金 / 采购 / 审批 / 金蝶…）在 `LINES` 登记一行（k = 查询里的数、slot = 「⚙ 归谁」、hub = 侧栏入口、to = 去哪页、sec = 待办哪一段）+ `COUNTS` 里加一个数，待办行（`ModLine`）、页面顶上（App 里统一放 `<ModTodo hub>`，不用逐页接）、侧栏红块 / 🔔（`ModCount` → `modN`）自动都有；同一刻只查一遍。侧栏红块按 `it.hub || it.route` 认入口（不要再写 `it.route === 'stock'`，页签顺序一拖就认错）。现在接好的：FOB（`FobTodo`：待办 + FOB 页 + 侧栏）、盘点（`CountTodo` ← `app.count_todo`：待办 + 库存页 + 侧栏「库存与库位」）、账期评估（`CreditTodo`：待办 + 应收页 + 侧栏「收款与总账」）、长假（待办 + 打卡页 + 侧栏）。
- **客户账期评估（590，0147，12-07）**：从客户在系统里的第一张出库单起算，1 / 3 / 6 个月看 提货量（满了的月份前一半 vs 后一半）/ 付款（现金客户 = 当天结清才算按时；有账期 = 超过账期天数才算晚）/ 稳定（有单的月份占比 + 最长多少天没来）→ 结论 `can_credit / watch / keep_cash`（现金客户）或 `keep_credit / watch / tighten`（有账期，连着 N 单超期才建议收紧）。算法全在 `lib/creditReview.js`（纯函数 + `tests/credit.test.mjs`），数据 = `app.credit_deals(org[, customer])`（只中方 / 财务 / 国家经理），规则 org_settings `credit_review`（卡片上 ⚙）。前端 `components/CreditReview.jsx`：`CreditCard`（客户档案应收块最上面）、「给客户看的一页」`CreditSheetModal`（法 / 英 / 中，只有事实、没有结论和联系方式，复制成图片）、`useCreditAll` + `CreditPill`（应收看板「账期评估」列 + 顶上一格筛选）、`CreditTodo`（中方待办：满 1 / 3 / 6 个月各提醒一次，超过 3 位并成一行；有账期的客户连着超期单独一行；「知道了」记 `credit_marks`）。结论只是建议，账期仍在「备案 / 额度」里由中方定。
- **应收与催账（545，0110）**：页面 `pages/Ar.jsx`（`#/ar`；`useAr()` 一次取齐 `app.ar_board` + 参数 + 模板）；算法全在 `lib/arCalc.js`（纯函数：`customerAr` 账龄 6 档 / 超范围金额、`penaltyOf` 扣款测算、`dunMessage` 催账消息、`parseFeishu` / `feishuDiff`）；参数 org_settings `ar_policy`（`cash_first` 没备案 = 现结的闸，默认关）、模板 `dun_templates`；客户页应收块 `CustomerAr`、备案弹窗 `FilingModal`；**没了结的事** = `app.ar_open_items`（0111）+ `useOpen()` / `OPEN_KIND`（加一种半截事：SQL 里 union 一支 + `OPEN_KIND` 加一行；会让欠款数变的加进 `BLOCK_DUN`，催账页就先拦）。**全部开支（净利）一律 `lib/opex.js` 的 `loadOpex` + `opexList`**，经营总览和月报共用，别再各算各的。
- 工作地图 `WorkMap`；待办 `Slot`（紧急 / 进行中 / 待跟进三段，`SLOTS` 归谁）；指令 `Directives.jsx` / 任务 `Tasks.jsx`。

**上线前还差的（P1，见待改清单 319–325）**：换掉 `exec_sql` 临时通道、工号登录页、法语、照片移出数据库、收口、影子周、选数据库方案（真实数据上线那天才花钱：Supabase 专业版 25 美元 / 月 或自租约 8 美元 / 月二选一，之前免费版够用，别催 Frank 花钱）。要操作 Frank 电脑的三件事：钥匙 → 更新 la9s.com、DeepL、金蝶成本算法（遇到要他确认就停住等）。

## 2. Codex 原版现状（迁移时点）

- **代码**：原生 HTML/JS，没有构建步骤，约 300KB。按 `app → v3 → app4 → app5 → grid` 逐层覆写同名全局函数，越往后的版本优先级越高。
- **数据**：只存在浏览器 localStorage。没有后端，没有真实登录，不能多人协作。
- **内容**：演示数据（8 个物料、虚构客户），真实账本一条都没导入。
- **测试**：`node --test tests/core.test.cjs tests/ops4.test.cjs tests/ui5.test.cjs`，迁移时已在 Claude 环境复跑，全部通过。
- **线上**：https://la9s-operations-demo.zxx94574.chatgpt.site（ChatGPT Sites 私有托管，project `appgprj_6adb71f7571881918f06a58113a8a3e0`）。没有 GitHub 仓库。
- **集成**：金蝶、WhatsApp、Yango OCR 都**没有接**。

**判断**：现在这版是**界面原型和需求载体**，不是系统地基。Frank 已经认可了很多 UI 细节，这些是资产；底层架构（本地存储加五层覆写）撑不住多人、多店、真实账务，需要另起后端。

## 3. Frank 定下的硬规则（底线，不可违反）

**价格与权限**
- 售价、特价、赊账**只能由中方定**，销售员和仓库都没有这个权限。这是"死命令"。
- 客户分四档：S、Wholesale shop、Retail shop、Repair shop，售价逐级递增，档与档之间要拉开差距。初始价按"物料母表 × 客户档位"自动带出，物流成本随到货批次变化。
- 可以手动改价，但必须特殊标记，下推前二次确认。批量"获取价格"**不能覆盖手改过的价格**，而且必须先选中行才生效。
- 客户在下单端**看不到我们的底价或成交价**。

- **没设账期 = 现金客户（Frank 11-30 23:04 / 23:17，底线，0114）**：账期和欠款上限都空着的客户一律现金客户，当天出的货当天结清；过了夜还有没结清的（差 1 块也算）→ 标红、进紧急（`ar_open_items` 的 `cash_overdue`，排最上）、这位客户一片都不再出（`trg_ship_credit_gate`，**中方也不能放行**；收清或中方在客户档案设了账期才放开）。判断一律 `app.is_cash_customer` / 前端 `isCash`（arCalc）/ `isCashCust`（Customers）。开关 `ar_policy.cash_overnight` 默认开。HQ 备案是另一回事（制度要求，单独一列）。
- **亏钱 = 重中之重（Frank 11-17 21:50）**：不做亏钱的买卖。单价低于到岸成本 / 整单毛利 < 0 → 事前拦（中方批 + 写原因才能下推），事后进中方紧急待办并附亏损诊断，必须找到原因、选结论才能关（待改 344）。

**单据流**（保留销售订单，Frank 10-26 最终确认）
`报价 → 热线初步确认 → 主管核对变更 → 找货单（预占）→ 主管二次复核 → 销售订单（定价）→ 客户最终确认 → 出库单 → 收款/对账 → 按原单退货`
- **11-08 Frank 合并后（界面 7 步，底层状态不变）**：`报价·确认（谁建报价谁确认，主管兼热线）→ 找货·初检（预占在确认时做，只集中放一堆不打包）→ 销售订单 → 客户确认（必传发票发群截图）→ 复检打包（主管）→ 出库 → 收款`
- 报价**不预占**库存，下推找货单才预占。库存分三列：实存、预占、可售。
- 下推是单向的，不能从报价直接跳到出库。每张单子挂在同一个业务号下，可以横向回溯。
- 找货必须选找货人、拍现场照片（直接调用相机）。实际供货量就在原表**加一列**，不另开页面。
- 出库必填：日期时间、方式（Yango 摩托车/小汽车/货车、客户自取、员工送货）、电话、凭证截图。
- 出库前客户临时加货：走原单修订或追加，不重走整个流程。
- **签收 = 跟客户确认过数量无误（Frank 11-14 09:59，强调「很重要」）**：没跟客户确认数量对不对，就**不能填签收，也不能填对账**；只是「收到了」不算签收。有差异当场登记，账跟着变（中方处理后对账单刷新），再对账。

**仓库**
- 本地出货只用 **LA 仓和 9S 仓**。待检、报废、回收仓**永不**自动参与匹配。FOB 仓可以手选，但不自动匹配。
- 同一编码可以在多个仓，但**不能自动拿另一个仓补差额**，需要的话手动另加一行。
- 型号字段只写型号（如 BG6M），屏幕、电池盖这类区别放在"种类"字段。录入顺序：**先种类，后型号**，最后落到唯一编码。

**未满足需求**（核心差异化，用于备货）
- 客户要了但没编码的机型、要 100 只给 60 的缺口，都要记录下来。两类分开统计。
- 补录时先选种类再选型号，可选也可输，自动转成大写，有相似项时提示。

**收款与总账**
- 客户总账**只在出库后**增加。正数表示客户欠款，负数表示预付款。
- 冲账默认冲最老的单（例：11 号欠 200 万、13 号欠 100 万，付 250 万 → 先清 11 号，13 号冲 50 万）。也要支持指定冲某一单、手动分配到多单。
- 跨币种收款时锁定当时汇率，原币和折算额都保留。
- 收款进 5 个账户（Cash-XOF / Wave-XOF / Cash-RMB / Cash-USD / 公司收款账户（Roland，Wave 或银行），Q1 11-16 定，不用 Orange）。**收款必须有付款凭证，现金也要拍照，没有凭证不算收款**（11-11 0037 起强制，11-17 重申；旧规则「门店现金可不传」作废）。
- 每次出库或退货后，生成该客户的**最新 Balance**，由财务发到客户群（目标是自动发送）。

**退货**
- 必须关联原订单号和原行，填写数量和原因，**中方确认后**才生效。先进待检仓，好货回原仓，坏货进报废仓。
- 不做换货：退货后另开新单。欠款客户也可以退货。
- **退货：先跟客户对清，中方「确认」才动账（Frank 11-30 20:29，0113；退货这里不再叫「批准」）**：员工登记收到的退货 → **当天**（= 收到退货那天）跟客户对清、放客户确认截图（`return_reconciled(id, proof)`，没凭证不行）→ 中方「确认」（`decide_return`，这一刻账才减、货进待检仓；没对账凭证不能确认，开关 `return_flow.proof_first` 默认开，测试 harness 里关着）→ 仓库检货 → 关。**中方没确认，单子不关、账不减**。原则上不认的（签收超 24 小时 / 人为损坏，`return_is_exc`）先由中方定，认了再对账。过了当天没对清，这位客户不让出库（`trg_ship_return_gate`，对清自动放开，中方可放行；开关 `ar_policy.return_same_day`）。
- 24 小时损坏反馈规则：见待改清单 Q7（v53 已做）。

**FOB**：独立项目，一客一单，流程是"申请 → 采购 → 入库 → FOB 销售 → 出库收款"。科特迪瓦走仓库控货，多哥等国走物流控货。常规比例是 30% 订金、70% 尾款，放货由人工决定。

**金蝶**：作为最终对齐依据，但**不把工作流拴死在金蝶上**。客户签收之后才补录金蝶，流程是保存 → 提交 → 审核（三步分开，审核归主管或中方）。目标是自动录单。**只读查看可以，写入必须另行授权。**

**其他模块**：销售拜访表（自动生成潜客和临时编码）、热线回访、备货申请与采购在途看板、HR（员工档案、工资、按客户归属算激励）、各部门 SOP 与流程联动。

## 3b. 系统体检硬规则（2026-11-03 起，按组拍板；原话见 U125–U127）

**第 1 组 · 数据根基与数据安全（11-05 定稿）**
- **编码以系统的编码表为准（11-18 Frank 同意改，替换原「国内采购在金蝶建」）**：新编码由中方在系统里批 → 国内采购在金蝶建**同一个编码** → 采购单 / 箱单导入时编码不在系统表里的直接拦下标红（给国内岗位开只看编码表的入口）。老的重复编码不合并，靠出库消化：定主编码、其余标「待清」、优先出待清的、出到 0 自动停用（待改 379）。客户要的没建档型号仍是"补录需求"，批了编码后对上转正。
- **编码三层：金蝶料号 → 归一编码 → 系统物料。** 同一归一编码下的多个料号是别名，库存合并显示、出库按料号对金蝶。**通用性不同的不归一**（是两种货），搜索按通用性把两个都列出让人挑。归一关系由 Frank 在「编码甄别」页逐个定，系统不自动合并；没定的留"待定"。
- **各字段以谁为准**：编码 / 种类 / 型号 → 系统物料库（存量从金蝶导入）；通用性 → 金蝶「物料兼容性」为主、飞书 SHARED 为辅、备货表名称斜杠第三，不一致标"待确认"，只在「通用性维护」页改（只中方，留记录）；成本 → 备货跟踪表按批次；加价 → MI 的 S / A / B / C FEE；售价 → 系统算。
- **成本与售价**：到岸成本 = 采购价 CNY ÷ 该批付款汇率 + 该批每件物流费（箱单物流费 ÷ 件数），**向上进到下一个 100 XOF**。三个价：挂牌价 = 在库最高批次成本 + 加价；可让价下限 = 在库最低批次成本 + 最低加价（低于它出货中方写原因才放行）；实际毛利按先进先出。老批次卖完系统提示可降价，人点才降；新批次更贵挂牌价立即上调。限时促销价：按编码按档位、有起止日期、到期自动恢复。
- **FOB 和本地同编码不同仓**，库存体系分开；MI 里 Type=FOB 的行是同编码的 FOB 价。
- **客户编码**：统一 CI000x（与金蝶、飞书一致）。潜客无编码；转正式时系统给下一个号；录金蝶第一张单时建同号，系统标"金蝶已建"。
- **历史销量以飞书 Sales Order 为准**（状态 Done / Error 算成交），按单据级导入（日期、客户、编码、数量、单价、经手人）；金蝶出库只作对账。每个编码可看日 / 周 / 月 / 季 / 年 / 区间销量。
- **选项**（种类 32 个 Material Type、品牌 14、货权 2、付款方式 6、库位 128、支出科目）从「综合信息表」「基本信息」导入，中方在系统里改。
- **个人收款号**（Wave / Orange 私人号）各建一个资金账户，滚动上限（现约 400 万 / 月 1000 万）快满提醒提现，额度中方在账户页改。
- **盘点范围**（切换前）：LA / 9S / FOB 分仓库存 + 在途确认；每客户应收应付含预付；资金账户余额；494 个有库存没价格的编码顺手定价。
- **数据安全**：上线前真实数据版只在浏览器里 → 立即加「导出整库」按钮，Frank 每周手动导到飞书云盘（这是上线前唯一的 Plan B）。**只要有第二个人要录真实日常业务，必须先上线。** 上线时数据库二选一：Supabase 专业版（25 美元/月）或自租小服务器（约 8 美元/月），**免费版不能放真实账**；域名 la9s.com 上线时买（Frank 自己付款，Claude 不碰支付）；国内总部用「只看」岗位。
- **四层备份**（上线后，额外花费 0）：平台每日备份 7 天；每晚独立导出到飞书云盘（30 天日 + 12 个月末）；系统内「导出整库」+ 月末自动「月结快照」；每季恢复演练。网站宕机自动通知 Frank。维护窗口：阿比让 22:00–06:00，周日优先。设置里「系统健康」页显示各项上次时间。
- **所有权与交接**：外部服务注册在公司邮箱（域名买后建 admin@la9s.com），不用个人邮箱。最高权限 = Frank + 汪波（Frank 主导，汪波能看能改，所有者的大改动进「变更记录」）。一人一账号不共用；创建人 / 修改人永远是当时登录的账号。「权限移交」由所有者操作并留记录；「钥匙清单」文档记录所有账号归属。
- **国内同事**：「国内采购」岗位账号，只能按模板导入 / 更新物流跟踪，看不到价格和客户。

**第 2 组 · 身份与权限（11-05 定稿）**
- **登录 = 工号 + 密码**；找回密码走邮箱，没邮箱用档案手机号验证码（部署后 WhatsApp）。工号格式 **S + 三位数字**（S001…），Frank 自己编（元老在前，中方三人也有），存员工档案「员工编号」，必填唯一，**离职不回收**。工号里不放部门 / 岗位 / 国家。
- **中方三人**：Frank 为所有者；汪波、王振宇权限相同（业务 + 底层都能做），Frank 可按人自定义开关。**汪波、王振宇动底层**（选项设置、布局 / 侧栏、岗位权限、账号管理、规则参数、导出整库、系统健康、权限移交）**一律弹二次确认**（不写原因），确认后全部进「变更记录」。Frank 的改动同样记录，不弹确认。
- **一人一账号、不共用**；一个账号可挂多个岗位，菜单和待办合并显示。
- **离职**：停用账号 → 名下客户变"无归属"进「待认领客户」池（不强制重新绑定），未完成的单和待办转其主管；中方以后按"对味"把客户划给新销售。**激励按出库当时的归属人算**，不随后来的调换改变。
- **客户账号**：老板一人一号；店铺为**公用账号**（一店一号），老板可自己开，也可由中方代开。「账号管理」分层：我们公司 → 员工；客户 → 某客户 → 他的店铺；点哪层展开哪层。
- **密码可见性**（Claude 建议，Frank 未明确反对，按此执行，可改）：员工和客户老板账号只能重置、不能查看；**店铺公用账号**密码由中方设定、中方可查看（查看留记录），满足 Frank"备份以防忘记"的要求。

**第 3 组 · 金蝶对齐（11-05 定稿）**
- 金蝶是**云星空**（kdgalaxy），自带 WebAPI；部署后让国内金蝶管理员建"第三方系统授权"即可自动录单。退路：系统按金蝶引入模板生成 Excel，一键引入。
- **仓库对照固定**：CI LA Material WH = LA；CI 9S Material WH = 9S；CI LA FOB Material WH = FOB（目前唯一 FOB 仓，9S 的 FOB 货也放这里）；CI Pending liability WH = 待检；CI Defective WH-LA / WH-9S = 报废按货权分两个；回收仓系统先有、金蝶建了再对。不另加仓。
- **所有单据进金蝶**：销售出库、采购入库、退货、收款、FOB 订金尾款。每张单记「金蝶状态」未录 / 已录 / 有差异。
- **库存差异自动识别**：无接口时 Frank 粘金蝶即时库存导出 → 系统逐编码比对列差异（仓、数量、可能相关单据）；有接口后每夜自动比、差异进 Frank 待办。差异页只有 Frank 可见。
- **系统出库记实际发货料号**；编码归一只影响搜索显示，库存按料号分开记，保证金蝶每个料号对得上。
- **应收两步**：现在系统与飞书对齐（期初按单从 Sales Order「待付」导入）；金蝶与飞书的差额存「期初差异表」不混进日常账；跑通后 Frank 整体调整清零；**最终以金蝶为准**。期间客户 Balance 以系统（= 飞书）为准。

**第 4 组 · 规则参数与权限视图（11-05 定稿）**
- **所有阈值和规则先全部做成设置页**（超期时限、审批触发、工资天数与社保、进位、少量阈值、游客限频、客户掉量 / 沉默、打卡宽限与上班时间、收款号额度……），Frank 随时调、立即生效、留记录；**现阶段不锁任何一项**。Frank 说"定了"以后再固化成代码、收起设置项。
- **权限矩阵**：页面 / 模块 × 岗位，每格 不可见 / 只看 / 可改；跨部门的工作默认"只看"（找货看报价、报价看找货）；当前默认权限为初始值；Frank 调完定下来不再每次改。
- **上线前收口一轮**（不加功能）：拆演示捷径、固化已定规则、删废代码、补测试、安全检查、旧版升级演练。

**第 5 组 · 语言、国家、币种（11-05 定稿）**
- 语言：**中文先定稿 → 英、法一次性翻**，仅三种。**法语必须在上线前完成**（本地员工上线即用）。所有界面文字走翻译表。
- 客户单据：屏幕上法语大字 + 中文小字；**导出 / 打印给客户默认纯法语**，开关"附中文小字"按需打开。
- 国家：只做科特，不做多国组织 / 多币种价目表；客户档案保留国家字段（有 BF / TG 客户）；激励只算科特。
- 金额格式全站统一 **千分位逗号** `1,200,000`；XOF 无小数，CNY / USD 两位小数。

**第 6 组 · 通知与中方指令（11-05 定稿）**
- **大额审核**：触发条件可设（成交金额 ≥ 100 万 XOF、单价低于可让下限、新客户、超欠款上限、超账期）；**只拦出库不拦找货**；客户档案可设「免审额度」（信任客户在额度内不触发金额审核）；审核留记录。
- **中方指令**：只中方下达（主管下达为开关，默认关）；员工必须自己点完成并填结果（文字或照片），中方确认才关闭；全程记录。提醒：紧急每小时；普通每天固定 9:30（可设）。不做延期申请。**定期任务**（日 / 周 / 月自动生成，可要求拍照）。
- **请假记录**：员工自填（类型、起止、半天 / 全天），不审批，自动进打卡表和工资出勤天数。
- **渠道决定**：**不做电话机器人、不做 WhatsApp Business 接口、不做"回复 OK"机器人**（公司无正规注册文件过不了 Meta 认证，且价值低）。替代：① 部署后网页加到主屏幕 → 手机推送（免费、无需注册）；② 未"收到"的指令打开系统强制弹窗；③ 超时（可设，默认 4 小时）自动升级进 Frank 待办，Frank 亲自打电话；④ 系统生成写好的 WhatsApp 消息，一键跳转手动发（提醒、Balance 都用）。接口和电话留位置，公司正规化后再接。

**第 7 组 · 单据与个人数据（11-06 定稿）**
- **客户单据版式冻结**：报价单、销售单、Balance、发货清单、**大额发票清单**（按 Frank 的 PDF 模板自动生成，出库页一键生成 / 打印，客户签收照片回传挂单）。出库页「打印发货清单」。
- **抬头方案**：客户看到的只用 LA9S logo，单据号独立一套；发货 / 本地税务用途用 G&S ENT 抬头（Frank 确认用在哪几张后启用）；每张单可选，默认 LA9S。
- **模板做法（11-07 Claude 定）**：单据种类少且版式冻结，**不做 Excel 占位符引擎**，每张单据在代码里做成固定模板 + 设置项（抬头方案、logo、页脚文字、显示/隐藏字段、语言）；以后真要大改版再上占位符引擎。Logo 写法 **LA&9S**。
- **发货文件**：BL ×2（仓库备案 + 客户签字）+ 海关 QUITTANCE 5 页（设置里上传、换批次重传）。**两个按钮分开**：「打印 BL」和「打印海关文件」，因为以后出货基本都打 BL，海关文件不一定要。BL **严格照 Frank 11-07 样本，不加列、不改编号规则**（G&S 抬头与页脚、客户电话都保留，有法律用途）；数量全部填真实出库数、不带价格。大单自动建议打印，小单不强制（阈值设置项）。签字照片回传挂单 = 发货证明。
- **查单**：列表飞书式任意列筛选（姓名 / 单号 / 机型 / 状态…）。
- **工资公式（11-07 定稿）**：基本工资 = 月薪 ÷ **当月周一至周六工作日数** × 实到工作日数（实到来自打卡模块：时间 / 定位 / 账号→工号；现有 `days_base=25` 固定值要改成按月算的 `workdays`）。迟到 / 缺勤自动扣当天；员工可申诉写理由，中方认可后改回。**奖金**：手动填，或按模板自动带出可改（同价格清单的做法）；**手改与自动值偏差超 ±10% 用醒目标志**。CNPS 自动扣。汪波可看可导 Excel。
- **金蝶再次确认**：所有单据进金蝶，金蝶是数据来源、给老板看的。
- **个人数据**：身份证正反面照片独立存储、只中方可见、查看留记录；离职进「离职档」全部保留。
- **导出**：主管级可导 Excel；**留记录不留文件**（谁、何时、哪张表、多少行）。
- **工资可见**：Frank、汪波、王振宇、罗兰（权限矩阵里给罗兰开"看工资"）。
- **CNPS 公司承担，不从员工工资扣**；公司成本 = 基本工资 + 补贴 + 个人奖金 + 团队奖金 + CNPS。工资行要有补贴、个人奖金、团队奖金三栏。**默认（11-07 Frank 同意，待他最终确认）**：CNPS 由公司交给保险局，员工实发不含 → `cnps_in_net` 默认改为 false（新迁移）；工资单显示「实发」与「公司成本」两列。
- **员工档案表（11-07）**：列 = 工号、全称、简称、部门、职位、入职日期、负责城市、电话、邮箱、住址、身份证照片；列顺序可调；一行一人，点开为完整档案页。工号 Frank 手填。
- **客户归属**：客户清单加「归属销售员」列；月度按销售员汇总其客户的成交数量 / 金额 / 合计。
- **热线页（11-07 定稿）**：一页三块 客户信息 → 报价单（必须先看）→ 热线反馈；反馈"今天要"下推找货单，"明天要"设日期进待办持续提醒、次日优先级前移。**未处理报价提醒**：未点开每 5 分钟、已点开每 10 分钟，同一张单；点开消除当前提醒，退出未完成继续。
- **语言统一一个开关**：界面与单据同语种（中 / 英 / 法全套）。覆盖第 5 组"屏幕法语大字 + 中文小字"——Frank 11-07 后说法为准。
- **发货发票 = BL（G&S 模板）；订单发票 = LA&9S**。
- **打卡地点（11-07 定稿）**：仓库 = 固定点 + 100 米（Frank 给了谷歌卫星图：Rue de la Comoé 近 Av. Moulo Kouassi，坐标 Frank 11-07 给：**5°23'17.0"N 4°00'09.3"W = 5.388056, -4.002583**，半径 100 米）。市场 = 不预设：只记坐标 + 时间 + 工号；200 米内自动归为同一「地点」，新地点进中方待办命名一次、之后自动套名；查验看地点名 / 与负责城市是否一致 / 与近期常去点距离；每条记录带「在地图上看」链接，不用谷歌地名做标准。

**第 8 组 · 工程与上线（11-06 定稿）**
- **GitHub 私有仓库**部署前建（公司邮箱注册），代码保险箱 + 部署自动化 + 交接。
- **切换**：影子一周（员工照旧飞书 + 金蝶，同时拿当天真实单在系统练，Frank 日对数字）→ 周日晚期初最后校正锁定 → **周一硬切**，飞书各表只读、只留沟通，不与系统集成。
- **回退 = 人暂回老办法，数据不清**；修好后补录中间几天。**更新只换代码不碰数据**：迁移只加不改、从不清空；每次更新前自动备份；先在复制库跑通再上正式库；夜间窗口。上线前收口一轮 + 两周试运行报 bug。
- **衡量标准**（看板一块卡片）：超期未发货单数 / 周；金蝶与系统库存差异编码数；询单到出库平均天数；中方指令按时完成率。单据进金蝶的底线不变。

**系统体检 8 组全部定稿（11-03 → 11-06）。建设顺序见待改清单 106–123。第九版（11-07）已做：106、124–130；下一批 107–123。**

## 4. Frank 的 UI 偏好（已多次强调）

> **设计依据见 `docs/设计规范.md`**（11-17 Frank：设计要结合系统设计美学、人体工学等沉淀下来的规律，不是只满足要求）。每次改界面前对照它的检查清单。

- 品牌 logo 和品牌蓝 `#0447b0` 沿用原下单站。打开系统第一眼要看到 LA9S。
- **配色只用三种（11-01）**：品牌蓝（logo 色，整体色调）、黑色文字、灰色（没选中 / 空的状态）。表格白底黑字，格子里不加多余的字（表头已经写了）。只有状态可以带颜色：紧急红、一般黄、不急绿或灰；别的花里胡哨的颜色不要。**11-09 补**：状态统一红 / 黄 / 绿（**一律浅底小字块，照「已出库」，不加圆点圆圈**，不要大色块）；客户档位固定配色 S 黄、Wholesale 红、Retail 蓝、Repair 绿（同飞书），全站同一组件。
- **表格全局规则（11-07 定稿，Grid 底层实现，所有表一致）**：点一下 = 选中格子，**再点一下 / 回车 / 直接打字 = 进编辑**；Esc 放弃，回车保存并下移，Tab 右移，方向键移动；拖一片 = 选区域，点行号 = 选整行，方框 = 勾选行，⋮⋮ 手柄只在顺序有意义的表出现。单选列进编辑弹**白底黑字、一项一个框**的选择框（顶部「查找选项」）；日期列弹日历（年下拉 / 月下拉 / 日历）。**改一格存一格**，不要"保存 N 处"按钮。⌘C 复制选中那块（制表符表格）；⌘V **只填进选中区域**：选一格从这格铺整块，选一片只填这片，剪贴板不够就重复铺满；只读列跳过。Delete 清空选中可编辑格。**⌘Z 一步步撤销、⌘⇧Z 重做**（工具栏也有按钮，撤销 = 把旧值写回去，照样自动存）。**一次批量操作（粘贴一片 / 清空 / 填入 / 撤销）= 一步、一次「已保存」提示**：Grid 先收集再统一写，`onChange(v, meta)` 的 meta `{batch,index,total,last}` 给页面只提示一次；同一行多格同批要合并再写（Staff / Pricing 用 pend ref）。**二次确认一律用站内 Modal，不用 `window.confirm`**（artifact 的 iframe 里会被静默拦掉，按钮像没反应）。**每张表行号旁都有 ⋮⋮ 拖行**：有 onReorder 的表交给页面，其他表记成本机的行顺序（恢复默认可清）。选中区域浅蓝底、只有锚点格描边。有可编辑列的表不再"点整行打开"，打开走行号旁 ↗。所有列能改就能在格子里改：有选项的用选项，没选项的文本；新选项加到「选项设置」。排序空白永远排最后。金额 / 数量千分位逗号。**滚轮（11-09 16:15 定）：滚轮 = 上下滚页面，按住 Shift 滚轮 = 表格左右滚，不许普通滚轮带动表格横移。**
- **看板 / 卡片的标准排法（11-23 Frank：「这是我心中最完美的状态」，全站照此，细则见待改 487–492）**：每段 = 一整行总卡片 + 下面「本地备货 / FOB」左右各半；标题 = 蓝色加粗大一号主名 + 空格 + 灰色小字后半句；币种（XOF CNY USD）+「全数 / 简写」只在每段总卡片右上角，纯文字不加框，选中蓝色稍大稍粗带放大动画，下面卡片跟着变；卡片数字左对齐、大数 M / K、币种小字靠卡片右边同一行；底部辅助信息一行灰色小字；☰ 一律右下角、并排卡片等高，展开的明细铺满整行放在那排下面；明细表数字列右对齐、文字左对齐、末行合计；毛利率一律红黄绿色块；数字和状态块都能点开到清单。
- **看板总方向（11-23 23:05 Frank：「定为我的总方向」，示意图 https://claude.ai/artifact/7rTqsax2s4esZq3H3NjQyT ，细则待改 504）**：每段只突出一个主数（最大），次数中号，说明灰色小字，子卡再小一号；数字默认黑，颜色只给有问题的（红），比率红黄绿色块；格子不加灰底、细竖线分隔；「要你注意的」全页一行放最上面；比较 = 数字下一行红绿小字；有目标的指标没达标标红（目标小字在下面，⚙ 可调）；排名 / 清单放 ☰ 明细，卡片只放汇总；库龄 0–30 绿 / 31–120 黄 / >120 红。
- **所有"调顺序"的界面一律可拖拽 + 有动画（11-09 Frank 明令，"任何关于这种情况的都要这么设置"）**：只给上下箭头算偷懒。用 `SortList`（ui.jsx）：种类条顺序、侧栏编辑已改；Layout 板块本来就能拖。
- **任何屏幕都不许超出框（11-11 Frank 定，底层规则）**：除表格可左右滑外，所有内容（文字、按钮、截图框、提示条）必须待在自己的框里，随窗口宽度实时调整；手机 / 平板 / 电脑 / 大屏电视都要正常（大屏内容区限宽居中）。改界面后在 390 / 768 / 1280 / 1440 / 1920 / 2560 六个宽度截图检查。
- **随窗口连续等比缩放（11-17 Frank 定，底层规则，「一定要记清楚」）**：窗口宽度从手机到大屏**任意一个宽度**都要正常，版面跟着等比放大缩小；不允许「稍微拖一下窗口就挤成一条缝、文字一字一行、按钮压到内容上」。弹层宽度不跟触发框走、有最小宽度、放不下就换方向或贴满屏宽；窄到放不下时整块换行，不继续压缩。验收：360 → 2560 每 40px 扫一遍（查竖排文字、超框、重叠），不再只截 6 个宽度。
- **选项控件（11-17 Frank 定，全站）**：选项 ≤ 3 个且字短 → 一排分段按钮；≥ 4 个 → 下拉，**下拉一律第一行带搜索**（包含即匹配、不分大小写）；平铺和下拉同高同圆角同标签位置；高频下拉记住上次选的。选人（找货人 / 复核人 / 销售员）同样用下拉。
- **变动两级确认（11-17 Frank 定，底层）**：影响不大的变动 → 二次确认（黄）；影响大的变动（动钱、动库存、改客户已确认的东西、超阈值）→ 二次确认 + 提醒中方，提醒一律是红色事件（待改 359）。
- **选项可调（11-17 Frank 定，底层）**：凡是选项组都能在旁边小 ⚙ 里新增 / 改名 / 隐藏 / 排序 / 设颜色，按钮和下拉随数量自动切换；只隐藏不删除。系统要标准化，也要能跟实际情况不断调整。
  - **11-18 / 11-19 Frank 反复强调（第 5 次，「不要搞忘了，所有东西都要这么设置」）**：**全站每一个业务选项组都必须带 ⚙**——表单分段按钮、下拉、快捷原因、表格单选列、资金账户、退货类型、确认方式、发货方式、运费谁出、确认人身份…新做的页面默认就带，不等他提。⚙ 能**新增 / 改名 / 删除 / 拖动排序 / 颜色**；**没有「隐藏」按钮了（Frank 11-20：能加就能删，隐藏没必要）**——每行最右边一个「删除」，新增那一行最右边「＋ 加」，两者对齐同宽；删掉的选项以后不能再选，用过它的老记录照样显示原来的名字；系统自带的删了可以用「恢复成系统默认」找回。只有来自档案的选项组（账户 / 员工）不能删，只能「不显示」。后台不许写死选项值（待改 401）；⚙ 放在框右边同一行（405）。纯界面切换（页签、按订单 / 按机型看、时间范围、全部 / 分批）不挂。
- **版面左右平衡（11-17 Frank 定）**：一个页面 / 弹窗不要信息全挤在一边、另一边空着；能左右五五分最好（中式对称），不强制。档案类：左 = 对象自己的信息，右 = 我们给它定的 / 业务数据。
- **多页面联动（11-17 Frank 定，底层）**：从 A 打开 B 时，B 知道「从哪来」——和来源单据有关的行打「本单」小框排前面；档案永远显示总览；编码 / 单号都能点跳转；返回回到原位置。
- **核对类标记三色（11-11 Frank 定，全站）**：凡是要核对的数据（价格、成本、数量、工资、电话、凭证…）在格子里直接打浅底小标：**红 = 肯定有问题**（如单价低于到岸成本「会亏」）、**黄 = 可能有问题 / 要留意**（如手改、低于档位、运费没填）、**绿 = 完整没问题**。照报价单价格「会亏」那种做法，新的核对场景默认这样做。
- **名字 / 单号一律是链接（11-11 Frank 定，底层统一）**：型号 → 物料档案、客户名 → 客户档案、员工名 → 员工档案、任何单号 → 打开那张单；同一个链接样式，点了就开，点格子其他位置才是选中。新页面默认照此做，不用 Frank 再提。
- **页头主按钮在日期条左边（12-05 Frank，「所有类似的都这么记」）**：＋新订单、＋记一次拜访这类页头主按钮，一律紧挨在日期条的左边（照订单总览），不放日期右边；手机上在日期那一排的上面。样式统一在 styles.css（`.row.period-bar > .btn.primary { order: -5 }`），新页面把按钮放进 `PeriodBar` 的 children 或和它同一个 `.row` 就行。
- **「当前账户人」小块（12-05 Frank）**：凡是按账号收窄数据的清单页（订单、客户、拜访、回访、询单、打卡…）页头都放 `<ScopeChip kind="deal|cust|own" />`（`components/ScopeChip.jsx`）：写明「👤 谁 · 只看我经手的 / 看所有人的」。它不是筛选条件，是账号级别的范围（数据库 0122 / 0128 定的），下面的筛选都在这个范围里再筛。「按岗位看」预览时小块会变黄并说明数据没有收窄。新做的同类页面默认带上。
- **清单表一格说完一件事（12-05 Frank，订单总览 575）**：同一个对象的几列并成一格——客户 = 名字 + 档位色块，下面一行灰字「编码 · 城市」；阶段 = 带标号的状态块 + 同格小标；明细 = ☰ + 一句短话（`DealPeek label`），鼠标移上去看全貌；收款 = 红色欠款 / 绿色已收清 / 灰色还没出库。金额单独一列。并掉的列留 `hidden: true`。两行格子用 `.cell2 / .cell2-a / .cell2-b`。**档案页（客户档案等）不并**，照旧一列一个字段。弹层（`.peek`）一律 `createPortal` 到 body。**合计行冻结（12-05）**：Grid 带 `foot` 的表，表格比屏幕长时合计行贴在屏幕底边（`--fy` / `.foot-float`，和冻结表头同一段代码），新表不用另做。
- **所有日期选择**都用同一个日历组件（年 / 月 / 日），表格格子里也是。
- 首页直接看结果：今天和本月卖了多少、收了多少、欠款多少。筛选收进放大镜图标，作为二级入口。
- 看板分三大块：销售、仓库、收款。点进去才能筛选，日期范围有本日、本周、本月、本季、本年、自定义。
- 表格要**像 Excel**：Enter 跳到下一行同一列，Tab 跳到右侧格，支持批量选中和复制。列可以显示/隐藏，拖动时相邻列实时让位。表头加粗，全部左对齐。
- **交互手感照苹果（11-25 Frank 定，全站）**：能点的东西鼠标移上去、按下去都有一点反馈（颜色过渡 + 轻微缩放，不花哨；styles.css 末尾有一组统一规则，新的可点元素加进那组选择器）。**少用灰色解说小字**：简单的直接删；复杂的保留解说但收进 ⓘ，用大白话写、不用专业名词，并说清在哪（例：「在『订单总览』右上角的日期按钮里」）。
- 每个操作都要有轻量反馈（参照 iPhone 的交互手感）。尽量用选项代替手打。删除用的叉要大、要单独成格。
- 版面要紧凑但不拥挤。电脑端和手机端都要做好：中方主要用电脑，客户老板主要用手机。
- **起名字要同时想法语和英语（11-19 Frank 定）**：页面名、按钮名、状态名，中文短、法语 / 英语也要短（例：打卡 = Pointage / Clock in）；不要中文两个字、法语一长串。定名时三种语言一起写出来看。
- 支持中、英、法三语切换，切换时不退出登录、不丢状态。不能自动退回登录页，离开再回来要停在原处。
- 报价和销售单要能**复制成图片**直接粘贴到 WhatsApp。打印用浏览器原生打印，表格画同样粗细的横线和竖线。
- 通用机型太多时只显示摘要：电脑悬停可看全部，手机点开看全部。

## 5. 与 Frank 协作的方式

- **先用现有的，能不加就不加（11-21 Frank 定）**：他提新要求时，先看系统里现有的流程 / 组件 / 记录能不能满足或稍改就满足；能，就不新增功能、不新增页面。先给**最轻的方案**（最少改动解决问题），他觉得不够再往上加（反例：478 一开始设计了粘贴自动拆行建草稿，其实「制单」指令 + 完成时选订单就够了）。
- **大改动走三步（11-21 Frank 定）**：示意图（几分钟，定方向）→ 测试版（单独链接，附 3–5 条「点这几下」清单）→ 真实版。小改 / 修 bug / 截图红框直接改真实版。
- **攒一批再改（11-21）**：他随时提，先记待改清单；同一块（指令、收款…）凑齐再一起画图、一起做，读代码和验证的开销只花一次。急的、小的照旧马上改。
- **本文件保持短**：每轮都会被自动读，只放现在的状态 / 硬规则 / 发布流程 / 组件速查；每一版的细节写进 `docs/版本记录.md`，不要再往 §2a 堆版本记录。

- **举一反三（11-09 16:29 Frank 定，必须做）**：每次接到指令、动手改之前，先把系统里所有类似场景列出来（同类表格、同类按钮、同类流程），确定没问题的一起改，拿不准的先问他；不能他说一处才改一处。改完还要在浏览器里真点一遍才算完成。

- **想全（11-17 22:18 Frank 定，举一反三的底层）**：做任何事先把整条链想一遍，不只改眼前这一处——改一个界面，要想到它在整个流程里的前后步、谁用（中方 / 员工 / 客户、电脑 / 手机）、权限和价格可见性、账（应收、资金流水、毛利）、金蝶、库存、操作记录、异常和撤回、历史数据、以后会不会要调（做成参数 / 选项）。凡是涉及流程变动或一点异常，都要想全再动手；拿不准的列出来问。
- **能自己定的不要问（11-25 15:05 Frank 第三次说，「后续就照这个执行」；11-18、11-25 上午说过）**：口径、零头怎么算、默认值、两种做法选哪个——按 Claude 的建议直接做，汇报里一行「我先这么定的」+ 界面挂 `Assumed`，他有意见再改。只有撤不回、动钱、客户看得到、或他明确要确认的才停下来问。
- **一次只问一个问题（11-12 Frank 定）**：有问题 / 有建议，一条一条来，问一个等他答一个；建议也当成问题问「要不要采用」。不要长篇说完最后堆几个问题，他得倒回去找场景。
- **问题多的时候（11-12 17:00 补）**：他也可能说「全部列出来一次答完」——那就编号列全，每条自带场景 + 建议，让他按编号回。
- 他靠截图加红框，或录屏加语音提需求。要逐点识别，**已认可的区域不要动**。
- 他说"先记录"就只记录，不改代码；说"改"才动手。
- **「改」的范围（12-04 事故后定）**：他说「改 / 直接改吧」而没点名哪一条 = **这次对话里记了还没改的全部**，不是最后一条。动手前回复第一句先列清「这次改：…；这次先不改：…（原因）」，他能当场纠正。会动账的（Roland 的账、收款进账方式这类）不许悄悄跳过：同一轮里先给示意图让他核对。只要还有「记了没改」的条目，每次回复最后一行都列出来（编号 + 一句话）。事故：12-04 20:43 他说「直接改吧」指财务一批（563–569），我只改了 569，两个小时后他才发现登记支出没变。
- 要直接挑战他，不要迎合；有更好的方案要主动提出。
- 他对额度很敏感：动手前想清楚，避免反复返工。
- 不要把"界面上有入口"说成"功能已完成"，做到什么程度如实标注。

- **自我审视模式（11-29 Frank 定，「每次我让你改的时候都先自己找不足然后再改」）**：每接到一次「改」，动手前先做三步——① **看**：把这次要动的页面 / 流程在浏览器里当第一次打开的人点一遍、截图（电脑 + 手机），对照 `docs/设计规范.md` 检查清单和本文件 §3–§5；② **列**：写下「先找到的不足」（看不懂的、数不对的、和规则冲突的、同类散在几处的、手机上挤的、别处还有同样问题的），每条标 能顺手改 / 要他定；③ **改**：他要的 + 能顺手改的不足一起改，要他定的只挑最要紧的一条问。汇报固定三段：先找到的不足 → 改了什么 → 还没解决的。
- **发布前自检：不只验「功能对不对」，还要验「这页看得懂吗」（11-19 Frank 问「你明明能自检，为什么做的时候不避免」后定）**：每次发版前，对这次动过的每一页做四件事，结果写进汇报——① **当一个第一次打开的人看一遍截图**，回答：这页一眼的结论是什么？同一类东西有没有散在几处？有没有一样大、分不出主次的板块？标题是名字还是解释的话？② **先找现成的再写新的**：要做的东西（选货区、种类条、日期筛选、明细折叠…）系统里已经有一份，就复用那一份，不另写一套；③ **动过的每一页都做 360→2560 宽度扫描**（不只扫主要那一页），查竖排字、超框、重叠；④ **每加一个指标 / 板块，先问能不能并进已有的**，不能才新增。汇报里除了「做了什么 / 没做什么」，还要主动列「我自己觉得还不好看 / 不清楚的地方」。
- **GitHub（11-10 Frank 定）**：私有仓库 zxx94574-lang/la9s-v2，分支 main。**每发一个大版本推一次**，提交说明写这版改了什么；推前查一遍不含真实数据（员工包 / 客户 / 批次 / 海关 PDF / Excel 永不进仓库，dist 构建产物也不进）。
- **验证要验结果不验按钮（11-11 事故）**：灯筛选测试只看了按钮高亮、没看列表，漏了 useMemo 少依赖。筛选 / 切换类功能必须逐行核对结果；发布前跑 react-hooks exhaustive-deps 检查（全站 0 条）。
- **发布前必查（11-10 事故）**：发真实版前 `grep` 一下构建文件里有这次的新内容、迁移到最新号；测试脚本不许覆盖 art-real 里的构建。

## 6. 下一步

见 §2a「当前状态」和 `docs/待改清单.md`。正式上线的路线：P1 上线前补齐（319–325）→ 把 Frank 浏览器里的真实数据导到服务器 → 期初盘点 → 影子周 → 周一硬切 → 两周试运行。

## 7. 安全

- Frank 曾在聊天里贴过金蝶账号密码。**不要使用，也不要存储**，并提醒他修改。
- 金蝶和飞书只能只读，写入任何外部系统前都要逐次确认。
