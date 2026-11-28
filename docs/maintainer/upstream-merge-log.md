# Upstream Synchronization Log (`kimi-code` → `kiki`)

Rule owner: [`docs/maintainer/upstream-sync.md`](./upstream-sync.md). Review cadence: every upstream release tag or every four weeks, whichever comes first, plus immediate review for security/CVE fixes, provider protocol mismatches, and wire or persistence data-corruption fixes.

Record every accepted, adapted, deferred, rejected, or already-covered upstream commit using the date / upstream commit / disposition / local HEAD / notes format below.

---

## 2026-10-25 — Provider media & managed selection follow-ups

| Date | Upstream commit | Disposition | Local HEAD | Notes |
| --- | --- | --- | --- | --- |
| 2026-10-25 | [5653c739b9c0dbafd1e4b3d36edeb0fe44ec71f4](https://github.com/MoonshotAI/kimi-code/commit/5653c739b9c0dbafd1e4b3d36edeb0fe44ec71f4) image file ref | adapt | `5ebfddcc7` | 复用 Kimi Files 与现有 media resolver，只对已确认的 Kimi 官方 HTTPS 端点、Chat Completions / Messages 上传已保存图片。上传及缓存校验均使用当前鉴权与显式请求身份；缓存按端点、协议、provider、凭据和图片变体隔离，只存远端 ID。每次复用先 retrieve，404/410/到期重新上传；暂时失败保原件并走 inline，鉴权与取消不吞。远端副本遵循 provider 留存策略，本地关闭/删除不触发远端删除；双语 providers 页说明。 |
| 2026-10-25 | `5653c739b9c0dbafd1e4b3d36edeb0fe44ec71f4` fixed 20MB/drop | reject (partial) | `5ebfddcc7` | 保留 composer 现有 20 MiB 附件准入及原 canonical 字节，不增加请求累计预算、不静默丢较早媒体，也不移植失败 retry 丢附件。定向回归覆盖累计超过 20 MiB 仍保两张原图。 |
| 2026-10-25 | #3293 unchanged-catalog default selection | adapt | `2b83f458d` | 目录不变时仅恢复真正缺失的 managed 默认模型/thinking 选择；保明确选择及 fetch 期间新选择。API-key/manual discovery 仍只给 suggestions，不自动写入配置。OAuth 21 项回归及包 typecheck 通过。 |

## 2026-10-25 — Provider credential env reference

| Date | Upstream commit | Disposition | Local HEAD | Notes |
| --- | --- | --- | --- | --- |
| 2026-10-25 | [c5ad17f06aa12702d2b30dff63acba9ed08f688d](https://github.com/MoonshotAI/kimi-code/commit/c5ad17f06aa12702d2b30dff63acba9ed08f688d) `api_key_env` | adapt | `070832863` | 显式变量名接入 config/schema、SDK、模型鉴权、readiness、模型发现与 provider create/patch/clear。保留模型凭证、provider inline 优先级及未声明时原 env bag 合同；同名 bag 空值不回落，不隐式读取 vendor shell key，不复制运行时值进凭证存储。共享 resolver、fake-env 请求/冷读/失败脱敏回归及双语配置参考随实现交付；无 GUI、默认模型选择或协议路由变更。 |

---

## 2026-09-15 — Review sweep (merge-base `38a5a934ae`, 299 upstream commits)

Local HEAD: `88a28cb07`. Shards: ① engine core, ② server/protocol, ③ oauth/config, ④ periphery.

### Disposition: `adopt` / `adapt`

| Upstream | Title | Disposition | Priority | Notes |
| --- | --- | --- | --- | --- |
| #3787 | oauth managed usage 换 quota 模型 | adapt | P0 | **线上回归**：/usage 计划用量行现在为空；provider 协议不匹配类，仓规要求立即复核；REST 契约变更需 changeset 标注 |
| #3776 | DI 图释放已 dispose 的 agent scope | adopt/adapt | P0 | 核心文件与上游修复前逐字节相同；慢性内存泄漏，subagent 活跃下每次生命周期都漏 |
| #3618 | session index 扫描跳过非目录条目 | adapt | P0 | 一个杂文件即可让索引永久退化/崩；XS |
| #3750 | compaction 重试上限可配 + 计数缺陷 | adapt | P0 | 三个独立计数器交替失败可超预算=无上限烧钱；我们逐行同源 |
| #3657 | goal 去 24h 上限 + setTimeout 钳制 | adapt | P0 | **两项必须同批**，否则 deadline 重排退化为 1ms 热循环；离线时间语义另开子批 |
| #3681 | [models] 缺 model 字段告警 | adopt | P0 | config plumbing 三文件 verbatim 可 apply；其 collectDiagnostics 钩子也是 #3785 替代方案（已移除节告警）的落点 |
| #3728 | env 关 auto 模式提醒 | adapt | P0 | 2-3h；省 auto 模式每轮重复注入 ~130 token；命名按仓规 KIKI_PERMISSION_MODE_REMINDER |
| #3734 | llm 重试时流式 attempt 态失效 | adapt | P1 | 重试后分片缓冲污染；S-M |
| #3601 | 空 reasoning 分片合并文本 delta | adapt | P1 | 我们缺"空 think 分片直接丢弃"早返回，一段文本被拆两块；XS |
| #3697 | steer 打断后台任务等待 | adapt | P1 | steerSignal 链全缺；TaskWait 把用户新输入卡到 timeout，可直接感知 |
| #3717+#3720 | 拆除后迟到任务结算静默 + remove 前压制 | adapt | P1 | 同一机制同批；doRemove 无 quiescence、taskService 三处无条件派发=幽灵通知；Promise.all 短路 |
| #3631 | 搜索结果对照 session 源验证 | adapt | P1 | 唯一一处"返回不存在数据"的正确性缺陷；我们 search 三文件同构可点对点适配 |
| #3777 | TUI swarm 进度渲染批处理+缓存 | adapt | P1 | 每帧 O(成员²) 默认路径性能缺陷；estimator 与上游父版逐字节相同，近零冲突 |
| #3560 | `kimi web` 自动开 localhost + 修 `--host ::` 崩溃 | adopt | P1 | 两处真实缺陷均在（run.ts:195/464）；2 hunk |
| #3802 | diff 代码块高亮 | adopt | P1 | 文件与上游父版完全相同，palette 已具备，+3 行 |
| #3670 | 会话选择器内删除会话 | adapt | P1 | 后端 API 齐全（klient delete + kap-server 路由），只缺 TUI 接线与确认 |
| #3688 | MCP 遗漏附件保留原件 | adapt | P2 | 唯一一处不可逆数据丢失；ISessionMediaStore 已有；2-3 人日；完整形态需 #3649/#3652 前置 |
| #3649/#3652 | provider 感知图像格式（HEIC/HEIF/BMP + 回退默认模型） | adapt | P2 | 静态白名单把 iPhone HEIC 误杀；provider 能力面缺口；1-2 人日 + 能力事实确认 |
| #3694 | 存储故障重建索引（只切搜索 sync 预算 + minidb 锁保护 wipe） | adapt (split) | P2 | 同步防雪崩 + 别 rm -rf 别人持有的活库；跨切片（kap-server search + minidb wipe） |
| #3548 | wire 层附件名 | adapt | P2 | 文件名在压缩/转存后丢失；0.5-1 人日 |
| #3219 | 插件市场版本查询加超时 + 首帧不等网络 | adapt | P2 | fetchLatestReleaseTag 无超时；配置远端目录源时卡首帧 |
| #3531 | print 退出前 flush wire | adapt (partial) | P2 | print 路径无 flush；尾记录可丢；M-L，跨 CLI 切片 |
| #3785 | secondary_model.default_effort fail fast | reject (code) → adapt (alt) | P2 | 该域已删；改收"已移除配置节的诊断告警"（复用 #3681 的 collectDiagnostics） |

### Disposition: `defer`

| Upstream | Notes |
| --- | --- |
| reasoning_details 家族（#3492/#3601?→#3735/#3765） | provider 协议面缺口；全家 3-5 人日特性移植，单独收任何一环都无效；需独立立项 |
| #3749 AI 会话标题毕业 | **产品决策**：always-on 还是保留 GUI 逃生阀（建议先 default=true 留阀） |
| pi-tui 重基线 (#3780) | 须按本仓 pi-tui AGENTS.md 的 8 条守护分叉走 re-vendor 流程；大 |
| #3206 lifecycle context through teardown | 与 #3717/#3720 同族，M；di/scope 基础件 4/9 逐字节相同 |
| #3391 信任提示默认 "Trust this folder" | **产品决策**（默认更宽松 vs 现在默认退出） |
| #3803 WebBridge 改名 | **产品决策**（品牌口径混搭） |
| #3473 未确认文件改动警示（独立小修部分） | 依赖上游口径改名，只摘 warning + 缩进小修 |
| #3517 remove staleGuard | 产品取舍（上游嫌体验差删除；我们仍发布中） |
| #3293 refreshProviderModels 默认选择重配部分 | byte-identical，2h 可摘（2026-10-25 已在 `2b83f458d` 适配） |
| #2862 双 OAuth 登录端点 | 产品确认是否要同语义 |
| #3425 kimi session list / #3593 trust 提示 / #3372 doctor 校验 | CLI 增量面，价值中低 |
| #3136 cloudbase 目录项 / #3774 skills 文档澄清 | 小改，随手可做 |

### Disposition: `reject`

| Category | Notes |
| --- | --- |
| runtime-to-DI/actor/xstate/human 层迁移族（#3737/#3710/#3641/#3580/#3606/#3678/#3747/#3662/#3682/#3691/#3626 等 ~30 项） | 仓规首轮排除；我们架构（Event2/Fiber/Scope）本就不同 |
| tower 族（#3752/#3648 等 9 项） | Tower 已退役（88a28cb07），仅留历史解码 |
| remote-control 族（#3034/#3718/#3709/#3707/#3696 等） | 我们无该产品面；#3709 的 V8 正则栈溢出已做同款核查：仅一处同类形态、无风险 |
| secondary-model 族（#3403 等） | 仓规排除；我们已移除该域 |
| 云/问卷/telemetry 族（#3516/#3795/#3616/#3638 等） | 无对应物/云依赖 |
| UI/web 同步（code-app dist、#3539/#3524/#3532 客户端、#3803 部分） | 与 GUI 不同源；#3532 换协议路线不值得（我们 op 游标+四级 grade 断线完整性更强） |
| file-history / updater CLI 自更新（已删）/ xstate 面 | 无对应物 |
| 测试基建/CI/docs-only（#3643/#3269 等） | NA |

### Disposition: `covered`

#3281/#3282（wire repair 逐字节相同）、#3348（torn read 已是上游终态）、#3121（config 有损写防护）、#3122（close drain 全接线）、#3241（两处均在）、#3095、#3375、#2200、#3392、#3325、#3226（check-no-comments 已入 lint）、#3542（v1 早已删除）、#3493（天然只出一次日志）、#3492?（无：reasoning-key 只认字符串，不解析 details，#3735 病灶不可达）。

### Cross-cutting notes from 2026-09-15 sweep

- 三份 wire 折叠口径（transcript wireAdapter / transcript-live liveAdapter / kap-server wireExtract）需要后续收敛到 transcript 读模型——观察项，未评估工作量。
- #3694 与 #3531 的验收跨切片（session index 与搜索索引同源 minidb wipe；CLI print 生命周期），单独做一半会造成两套不一致的"不可恢复"判定。

---

## 2026-09-02 — U1 upstream intake batch 1 (merge commit `0dd083f12` onto `6d63e0956`)

### Accepted / adapted commits

| Order | Upstream commit | Local commit | Conflict surface | Resolution |
| ---: | --- | --- | --- | --- |
| 1 | `3899079a2` | `7a4dadb02` | `packages/agent-core-v2/test/app/config/config.test.ts` | 保留 Kiki 的 thread communication 与 model-service 覆盖，并合入上游持久化 guard 所需的 cron 默认值与 env overlay。 |
| 2 | `616d51045` | `2b00eb47b` | — | 直接接收，在 lossy-write guard 之后加入 raw TOML 格式保真写回。 |
| 3 | `9d2304c23` | `38fcd163f` | `packages/kap-server/test/prompts.integration.ts`（上游路径已改名） | 保留 Kiki integration 测试结构，只移入 atomic `config.toml` 替换辅助逻辑与 torn-read 覆盖。 |
| 4 | `33eee4260` | `cc5ffe83e` | session-index source/projector/service、storage/query store 及相关测试 | 将 mtime checkpoint 与 freshness scan 叠加到 Kiki 的共享扫描、usage reconciliation、mirror epoch、fail-closed read model 和 storage lock 契约上。 |
| 5 | `75c94c4a0` | `772a1511d` | — | 直接接收：无显式 id 时从 `kimi-file` URL 取得 attachment file id。 |
| 6 | `b17bd61ce` | `66dc17390` | `sessionOutcomeMirrorService.ts`、`turnOps.test.ts`、`sessionOutcomeMirror.test.ts` | 适配 Kiki 的 `IAgentScopeHandle` registry 与本地 event payload，保留 restore reconciliation 和 undo range 判断。 |
| 7 | `d8317d81e` | `aabaf0bbc` | `workspaceAliasesService.test.ts`；上游修改的 `test/session/subagent/forkParity.test.ts` 本地已删除 | 保留 Kiki 的 derived session-index seed 与已删除测试边界，加入 snapshot cache、同步写失效和 generation-safe reload。 |
| 8 | `5e57618fc` | `c1d2538f8` | `sessionLifecycleService.ts`、`workspaceInstanceManagerService.ts` | 仅删除已退役的 model-pool preflight，保留 workspace lease/flag 依赖与 config/model/provider ready 等待。 |
| 9 | `82bf0a8dd` | `4b884c72b` | — | 直接接收 NUL-delimited porcelain 解析与非 ASCII/rename 测试。 |
| 10 | `442b56391` | `5d28288dc` | `AGENTS.md`、双语 `env-vars.md`、`towerFeature.test.ts` | 保留 Kiki-only flags 与 Tower hard-disabled 口径，只接收 per-flag env > config > master env > default 的代码、测试与对应文档。 |
| 11 | `0f39b2cf3` | `b1750e539` | `registerApiV1Routes.ts`、`sessions.ts` | 复用 Kiki 既有 broadcaster 参数，同时服务 optimistic cursor 检查和 GET watermark，并保留本地 usage projection。 |
| 12 | `8f2c60b32` | `8c90049c1` | —（手工移植） | 只移植 `agent-core-v2/src/kosong/**` 与 `packages/oauth`：增加 Kimi `openai_responses` definition，并映射 managed `"response"`。 |
| 13 | `6595955b3` | `e350954e0` | —（手工移植） | protocol 字段保持 optional，kap-server 本地 schema 设为 required，并从实际 `detached` 状态投影 `run_in_background`。 |
| 14 | `2adc6a1c6` | `a8e3f672e` | —（手工移植） | 只取 v2：ACP terminal 不适用时回退 local process、stdio MCP 绑定 local runtime、移除后的 session runtime 可重注册。 |
| 15a | `ffa877cfd` | `db18c4907` | —（语义移植） | 保持 AGENTS.md 变化不重建基础 system prompt。 |
| 15b | `243f34832` | `db18c4907` | —（语义移植） | 不做 in-place system prompt refresh，继续走 `appendSystemReminder`。 |
| 15c | `0b8808a2c` | `db18c4907` | —（语义移植） | context loss 后再次访问目录时允许重新提示未注入的子目录 AGENTS.md。 |
| 15d | `4d7f32e1a` | `db18c4907` | —（语义移植） | reminder 文案只保留可执行的读取要求，不描述 compaction mechanics。 |
| 15e | `ad5f0a5fa` | `db18c4907` | —（语义移植） | discovery 进入 step-head queue；按实际直接读取抑制；同 step 去重；删除前复核文件仍存在。 |
| Policy | — | `e4ad8c502` | `AGENTS.md` | `apps/*`、`packages/*` 全部改为只 cherry-pick/语义移植；每个 release tag 或每 4 周巡检，先到者为准；高风险类别随到随巡。 |
| Fixup | — | `56511fd51` | Agent DI | 将 step-head flush 注册移入独立的 Agent-scope eager bridge，`AgentAgentsMdReminderService` 不再构造依赖 `IAgentLoopService`。 |
| Fixup | — | `b349d7a49` / `27279bf1e` | ACP | 补齐 ACP stdio MCP 在 `session/new` 与 `session/load` 的行为覆盖；ACP composition root 在接收请求前等待 session index ready。 |

### Deferred in U1 batch

- transcript identity / provenance：`2f1246930`、`c48858609`、`5634cb556`、`b3f08b68c`、`f143130c0`、`dc6028dc6`、`cbe0a77f3`、`58b74cfea`、`9e881528a`（等待 session-core / transcript-live 稳定，避免在移动结构上重复移植）。
- `eac9ea88e` cron durable（等待 cron/session persistence 基座稳定）。
- `4d5147ba5` lifecycle teardown（随本地 runtimeBinding 生命周期工作处理）。
- `23921e9f2` 后台任务终止通知（随统一 task lifecycle 处理）。
- `ca87c58e6` 委派层级上限、`ea0626ad4` 后台提问受 task controls 约束、`3b69765cf` 双发 spawned（随 external seat / delegation follow-up 处理）。
- `b6b9b374d` forced-stop handoff、`742e1197a` durable retry/interrupt、`9c37feb47` fast fork、`692bb0a40` task detach、`496bb6ce4` swarm timeout、`2bf7ed22d` auth readiness、`a23ff5635` add-dir、`4e7738b73` server-local attachments（只取语义并随各自 Kiki 基座或公共契约迁移实施）。

### Rejected in U1 batch

- `650d12f6c` fileHistory：未纳入当前存储与产品范围。
- Tower 全组 `c3bf6f9d2`、`ece96185e`、`d3b27cc77`、`15f20537c`、`0f44537c1`：用户配置已禁用 `tower-worker`。
- `b4ae7f875` Bash cwd 越界：Kiki §7 cwd 政策更严格。
- `71caabdc6` fs:suggest：归 HostAdapter/session-core。
- `15da84606` workspace-grouped sessions：Kiki 基座自行定义。
- `f1208c8d7` 标题摘录：不接收上游用户可见标题策略。
- `4b9888b73` dangerous bash：不接收上游强制审批策略；仅分析器能力另立 opt-in policy lane，manual/auto 默认开、yolo 默认关。

---

## 2026-11-26 — Rebase local customizations onto kiki-v0.6.0

| Date | Upstream commit | Disposition | Local HEAD | Notes |
| --- | --- | --- | --- | --- |
| 2026-11-26 | `ad79fb96e` (`kiki-v0.6.0`) | adopt as base; replay local changes | `91337acd5` | No upstream merge. The 85-item local inventory was evaluated item by item; changes not already covered by the tag were replayed or explicitly left out. `git rev-list --count --no-merges kiki-v0.6.0..HEAD` returned 80 before this documentation landed. |

The old merge branch had 28 transcript test failures and took 10.7 s to open the cold subagent paths. The tag had one transcript failure and took 1.15 s for the four cold paths. Starting from the tag kept its implementation. The old local cold-open overhaul was left out: no local transcript UI overhaul, WebSocket rewrite, or index-format upgrade was replayed.

### Replay batches

| Inventory group | Local commits (oldest first per item) |
| --- | --- |
| M01–M14 · Models and profiles | M01: `f6cee79c2`; M02: `f6cee79c2`, `f87d25ea4`; M03: `f6cee79c2`, `f87d25ea4`, `df11b6417`, `c7a072761`; M04: `f6cee79c2`, `c7a072761`; M05: `92597e5a5`, `f87d25ea4`, `df11b6417`; M06: `92597e5a5`; M07: `87845bd8a`, `1c160603f`, `1cfd876d1`; M08: `699060afb`, `10e866d9e`; M09: `ceed63f94`, `a1daceaf2`; M10: `b932ebb1b`; M11: `0652a85f8`, `df11b6417`; M12: `0652a85f8`, `304f70494`, `f87d25ea4`, `df11b6417`; M13: `7d9bb1390`, `460828857`; M14: `857feda05`, `d564525bb` |
| B · Runtime and providers | B01: `ce4e286be`; B02: `69a8637f9`; B03: `0cf6da160`; B04: `d580b875d`; B05: `bd0ec62c2`; B06: `0d8b5b33f`; B07: `a517c8772`, `ed0ceac3e`; B10: `1a73e0706`; B11: `a1691647d`; B12: `f11708765`, `6f23825dc`; B19: `89311bd0e`; B20: `7294a1a03`; B21: `8eaf9fee8` |
| G · GUI and session workflows | G01: `aad16bf94`, `d07ec7212`; G02: `3f28fa0e2`; G03: `fa83a01d8`; G04: `18f695d72`; G06: `925a3ceb1`; G09: `bc7ec127d`, `b8b252475`, `96125c9ea`; G10: `adb95e002`, `781e2026f`, `25d9f0b77`, `f6bb0deaa`; G11: `3b429291d`; G12: `b2f7292c0`, `ac3f54092`, `3fe6a81b5`; G13: `4e5ac5d20`, `ac3f54092`; G14: `ccb095e43`, `9b5152898`; G15: `c36191933`; G16: `7799aa794`; G17: `386f321b0`; G18: `836803160`; G19: `32b584fb6`, `36d2f583c`, `c8f11cead`; G20: `ad68c595a` |
| D · Documentation and verification tooling | D03: `e14985d60`, `96919468b`, `c9cd9aeb5`, `fb3120f48`, `3939e975d`, `6d0377c35`, `ad9bf61e7`, `91ac35229`, `d4b3e143c`, `17f0b37bd` |

Items without a commit in this range were not independently replayed. D03 contains visual acceptance work; D08 user and maintainer documentation lands separately from the implementation commits.

### Intentional omissions and tag contracts

| Inventory | Disposition | Notes |
| --- | --- | --- |
| B08 | reject local optimization | Median new empty-session time was 1,962 ms on the tag versus 2,016 ms on the old local implementation. The local shortcut had no measured benefit, so the tag's creation path stayed. |
| B18 | reject local fallback | User decision: keep the tag's explicit compaction failure for abnormal tool output instead of restoring the old rescue branch. |
| G05 / G07 / G08 | covered by tag | Keep the tag's activity markers, cold-session folding, and sidebar mode and navigation layout. |
| G16 | adapt | Retain the tag threshold of more than four shortcuts (rather than more than two in the old local UI), as confirmed by the user. Above four, three shortcuts stay inline and the rest go into the menu; the narrow header folds all of them. Keep the restored workspace targeting on the New session page. |
| G02 | adapt UI; keep tag API | Use the existing `delete-archived` contract only for archived conversations. The sidebar also skips running or pending targets. It asks again before sending any delete request. |
| D04 | reject old version metadata | Keep the 0.6.0 release metadata; do not restore the old 0.5.2 labels. |
| Multi-device mesh | defer | No local multi-device mesh replay in this batch. |

G02 confirmation copy:

| Locale | Title | Consequence | Confirm |
| --- | --- | --- | --- |
| English | Permanently delete {count} selected? | This also permanently deletes every archived child conversation, including those not expanded or loaded. This cannot be undone. | Delete permanently |
| 中文 | 永久删除选中的 {count} 个会话？ | 将同时永久删除其全部已归档子会话（含未展开或未加载的）。删除后无法恢复。 | 永久删除 |

### Cross-cutting notes

- G12 and G13 crossed commit boundaries at `b2f7292c0` and `4e5ac5d20` because they share the new-session draft flow: `NewSessionDraft.tsx` picked up the draft recovery call before the G13 helper landed. `ac3f54092` repaired the shared import and type wiring.
- B07's three failing requester tests exercised the official message-thread path with `api.example.test`. `ed0ceac3e` corrected the fixture to `api.anthropic.com`; it did not change production behavior.
- B12's Windows ACL ordering fix is defensive: grant the sandbox permissions after the Chrome resource update. The tag also intermittently produced `EPERM`; the evidence does not establish a replay-only regression.
- B01 (`ce4e286be`, `106c2cfe1`) preserves the tag default for REST edit and regenerate: a busy session returns `40901` (`session.busy`). Only `stop_active_work: true` stops active work before rewriting; the GUI opts in for both actions. Cancellation is wired for external executions, compaction and background tasks, with no separate end-to-end test for those three paths.
- M09 initially put copy in the flat dictionary and failed `i18n.test.ts`; `a1daceaf2` moved the keys into their locale domains.

### Verification

The second round ran the full HEAD test plan and reran affected files on the tag; it did not run the full tag test plan. The table shows the original comparison snapshot, before serial triage and fixture fixes. Reported files include a collection failure in `agent-core-v2`. Sources: `.tmp/regress2/comparison.json` and `.tmp/regress2/serial-check/`.

| Package | HEAD files reported / planned | Passed | Failed | Skipped | Pending |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GUI` | 373/373 | 7,487 | 184 | 0 | 0 |
| `session-core` | 67/67 | 2,247 | 0 | 0 | 0 |
| `agent-core-v2` | 585/585 | 14,457 | 252 | 51 | 0 |
| `kap-server` | 254/259 | 3,599 | 108 | 27 | 10 |
| `klient` | 32/32 | 601 | 5 | 25 | 0 |
| `protocol` | 40/40 | 675 | 0 | 0 | 0 |
| `oauth` | 23/23 | 457 | 0 | 2 | 0 |
| `cordis-runtime` | 1/1 | 20 | 0 | 0 | 0 |

The raw comparison flagged 58 cases that failed on HEAD and passed on the tag: 30 GUI, 2 `agent-core-v2`, 25 `kap-server`, and 1 `klient`. Serial triage attributed 27 to test fixtures and assertions, addressed in `c25c8d0de`, `0c0aad97f`, `7a5a76829`, and `91337acd5`. The other 31 were timing or environment differences, or failures reproduced on both sides. No product regression was confirmed in those 58 cases.

Failures reproduced on the tag include four `klient` video cases, `spaceStorage`, Composer approvals `aria-label` checks, four `loop.test.ts` cases, the `AgentWorkspace` approval case, and dozens of GUI `Transcript.test.tsx` failures involving jsdom and virtualized scrolling. The initial comparison matched 77 Transcript failures on both sides.

The second-round JSON lists 9 `oauth`, 4 `cordis-runtime`, and 6 `session-core` cases with no same-name match in the historical tag files. All passed on HEAD. The first-round table below shows the earlier net increase of three passing `session-core` cases versus the tag; the second-round snapshot has three more passes than that replay snapshot.

| Coverage gap in the initial comparison | Serial follow-up |
| --- | --- |
| `kap-server` `messages.integration.ts` | The HEAD full-file run reached the 880 s budget without complete JSON. Four shared targets selected with `-t` passed on both sides; seven focused B01 cases passed on HEAD. This is not full-file coverage. |
| `kap-server` `sessionEventBroadcaster.test.ts` | Full-file serial runs timed out on both sides. |
| `agent-core-v2` `liveReload.test.ts` | Both sides failed collection: unresolved `@/tui/utils/printable-key`. |
| `kap-server` `threadBridge.integration.ts` | HEAD passed 20 cases; the tag fixture hit `ENOENT` while creating its temp directory, so the run did not establish tag behavior. |
| `kap-server` `searchService.integration.ts` and `snapshot.integration.ts` | Serial results filled the gaps: 40 passed on each side for search; 58 passed and the same three failed on each side for snapshot. |

The recorded root lint runs both failed: HEAD had 348 errors and the tag had 371. Sources: `.tmp/replay-g2-head-lint.log` and `.tmp/replay-g2-tag-lint.log`.

Tag baseline: five transcript files reported 303 passed, one failed and one skipped; the four cold-subagent reads together took 1,153 ms. Cold-open bench A measured 259 ms and C 15 ms; these are measured timings, not a claim that all benchmark assertions passed. The failed transcript case was the WebSocket detach/reconnect contract in `test/transcript.integration.ts:732`.

First-round comparison (before the G batch; replay snapshot `a1daceaf2`). Counts are pass/fail/skip. The `klient` tag column contains the rerun sample, not the full package. Sources: `.tmp/regress/comparison.json` and `.tmp/regress/shards.jsonl`.

| Package | Replay snapshot | Tag |
| --- | ---: | ---: |
| `session-core` | 2244/0/0 | 2241/0/0 |
| `oauth` | 457/0/2 | 448/0/2 |
| `protocol` | 675/0/0 | 675/0/0 |
| `cordis-runtime` | 20/0/0 | 16/0/0 |
| `klient` | 602/4/25 | 18/4/0 (sample only) |

The snapshot added three passing `session-core` cases, four passing `cordis-runtime` cases and nine passing `oauth` discovery cases. The four `klient` failures in `invalid-input-matrix.test.ts` are the same video cases on the tag and the replay snapshot.

| Item | Result |
| --- | --- |
| M07 | Four GUI and three `modelSwitchIntegration` regressions fixed in `1cfd876d1`. |
| B07 | Three `llmRequester` fixture failures corrected in `ed0ceac3e`. |
| B12 | One `kikiBrowser` failure addressed by the defensive ordering change in `6f23825dc`; the tag also showed intermittent Windows permission errors. |
| Task manager | Intermittent timing variance was observed; no source change was attributed to it. |

### Data rehearsal

A 0.6.0 server started against a data copy, reported healthy in 6.3 s and published the v7 session index in about 8.9 s. Forty-two TCP samples found only the `127.0.0.1` listener. The old sessions in the original home had no file changes; the active original session was excluded from that claim. First reads of the main transcript tail for the three largest sessions took 186–457 ms. This was a server read measurement, not GUI render time. Evidence: `.tmp/rehearsal-v060/confirmed-run.md`.

Rollback was not exercised. Code inspection indicates that the older reader would reproject if its v6 index is absent and reject a format-32 transcript checkpoint, then reread the canonical wire (the saved conversation event log). The older code does not look up objects stored only in the new content-addressed store (CAS); old aliases, if present, are a separate path.
