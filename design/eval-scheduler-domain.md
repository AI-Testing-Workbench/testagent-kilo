# 评测调度服务设计（测试领域执行）

独立 Python 3.12 FastAPI 服务。本阶段只把「测试领域」跑通；SkillsBench / EvalScope 只留口子。

---

## 1. 结论

**能做。** 云端沙箱可以把源沙箱的持久化卷克隆到新沙箱，新沙箱里的 TestAgent 可以用已有 snapshot 把工作区还原到指定 LLM 节点，再从该节点真调模型继续跑。

**不能按你描述的字面做。** 沙箱服务没有「按 container_id 复制正在跑的容器」这种接口。数据集如果只存 `sandboxId + sessionId + partID`，也不够稳。所谓「还原到 partID」不是沙箱 API，是克隆之后打新沙箱里的 TestAgent HTTP。

本阶段评测的对象是：**同一起点（工作区快照 + 节点前历史），换模型 / 换 TestAgent 后，这条链路还能不能完整跑完。** 不是把当时的模型输出再播一遍。本地侧栏的 loop 回放（mock SSE）和工具回放，都不要拿来当测试领域的跑批引擎。

---

## 2. 三个必须纠正的点

### 2.1 不是复制容器

沙箱身份有两套 ID：

| 名称 | 实际含义 | 能不能拿来复制 |
| --- | --- | --- |
| `service_id` | 业务沙箱 ID，也就是数据集里的 sandboxId | 能。克隆入口是它 |
| `container_id` | OpenSandbox 运行时容器 ID | 不能。`POST /user/map` 只是查映射 |

真实克隆是：

```http
POST /admin/containers
{
  "user_id": "<源沙箱所属用户>",
  "from": "<sandboxId>",
  "skip_git": true,
  "enable_testagent_auto_start": true
}
```

服务端会：

1. 新建一个 `service_id` 和一台新容器
2. 用 FileBrowser **best-effort** 拷源卷到新卷
3. 返回新沙箱的 `api_url` / `api_token`

拷的是卷，不是 docker commit，也不是把源容器停掉再克隆。源沙箱不能 rewind。拷失败只打 warning，仍会创建一台**空卷**沙箱。所以 runner 必须自己校验 session / snapshot 是否真拷到，不能相信「创建成功」。

克隆会拷这三棵树：

- `/app`：当时项目文件（源沙箱**当前**状态，不是节点快照）
- `/root/.git-helper`
- `/root/.local`：里面有 TestAgent 的 `~/.local/share/testagent`，session 库和 snapshot git 都在这

不拷：

- `~/.config/testagent`：模型 / agent 配置
- `~/.cache/opencode`：插件缓存

所以调度选中的模型必须在 `prompt` / `resume` 里显式传入，不能指望克隆后还带着用户本机那套 provider 配置。

### 2.2 克隆有硬约束

- **类型不能改。** 请求里如果显式传 `type: evaluation_cloud`，而源沙箱是 `testagent_cloud`，会 409「请求的云端沙箱类型与来源不一致」。评测克隆不要传 type，让它继承源类型。
- **用户必须对得上。** 用户 API 只能克隆自己的沙箱。评测跑批应走 **管理员 API**，并带 `from`，这样可以跨用户克隆，也不跟普通用户抢配额。
- **源沙箱必须还在。** 卷在 FileBrowser 上，源沙箱被业务删除或过期后，这份数据集就废了。只存 sandboxId 的采集结果不是稳定基准。

本地 `127.0.0.1:8080/docs` 全站 401 是文档 Basic 认证（`TA_SS_REST_API_USERNAME` / `TA_SS_REST_API_PASSWORD`）。业务接口本身不走这套；非回环访问要带 `X-Operator-User-ID`。调度服务部署在服务器上，必须配沙箱管理员身份，不能让插件直连 8080。

### 2.3 「还原到 partID」在 TestAgent，不在沙箱

已实现的是 TestAgent HTTP，不是沙箱接口：

| 动作 | 接口 |
| --- | --- |
| 读会话 | `GET /session/{sessionID}/message` |
| 还原文件 | `POST /session/{sessionID}/snapshot/materialize` `{ snapshot, target }` |
| 切历史 | `POST /session/{sessionID}/fork` `{ messageID }` |
| 真跑模型 | `POST /session/{sessionID}/prompt_async` 或 `POST /session/{sessionID}/resume` |
| 无人值守 | `PUT /testagent/yolo` `{ enabled: true }` |

节点必须是 assistant 的 `step-start`，**part 上要有 snapshot hash**。没有快照直接淘汰，不要硬跑。fork 的语义是拷贝 `messageID` **之前**的消息，不包含这条本身。fork 必须带 `messageID`，否则请求体为空会失败。

只存 `partID` 不够。调度至少还要能解析出 `messageID` 和 `snapshot`。采集时就应写进数据集；评测时再从克隆后的 session 校验一遍。

---

## 3. 测试领域到底在测什么

领导要的是两件事叠在一起：多模型对比，以及「数据复现难 / 变更验证成本高」。

对测试领域采集来的真实链路，正确的复现是：

1. 把当时的工作区树还原出来
2. 把节点前的会话历史还原出来
3. 用**调度选中的模型**从该节点重新生成

这能测到：换模型后会不会中断、工具错误会不会变多、链路能不能跑完。上下文压缩、权限、异常恢复，只有这条「真调模型」的路径才能碰到。

下面两条都测不到模型 / agent 变更，不要当成测试领域 runner：

- 工具回放：不调模型，只重跑当时的工具参数
- loop 回放：把当时的 SSE 再喂进 loop，模型输出被冻死了

「确定性」指的是起点确定（快照 + 历史前缀），不是输出逐字相同。输出相同只有 cassette 做得到，但那就不是评模型了。

---

## 4. 一条 run 的正确时序

```
读数据集
  sandboxId, userId, sessionId, messageId, partId, snapshot?
        |
        v
GET /user/containers/{sandboxId}
  源沙箱还在？卷还在？
        |
        v
POST /admin/containers
  from=sandboxId, user_id=源用户,
  skip_git=true, enable_testagent_auto_start=true
  不传 type
        |
        v
轮询 GET /user/containers/{newServiceId}
  status=running 且 api_url / api_token 可用
        |
        v
校验克隆结果
  GET {api_url}/session/{sessionId}/message
  找到 partId；必须有 snapshot
  snapshot 对不上或 session 不存在 → 失败并删评测沙箱
        |
        v
PUT {api_url}/testagent/yolo  { enabled: true }
        |
        v
POST {api_url}/session/{sessionId}/snapshot/materialize
  snapshot = part.snapshot
  target   = /app
        |
        v
POST {api_url}/session/{sessionId}/fork
  messageID = 该 assistant 的 messageId
  → 新 session，历史停在触发该节点的 user 消息
        |
        v
从该 user 消息继续真跑选中模型
  见第 5 节
        |
        v
等 idle / 超时
  采 toolErrorCount、是否跑完、token、耗时
        |
        v
finally：业务删除评测沙箱，源沙箱不动
```

每个「数据集 × 模型」独占一个克隆沙箱。禁止在源沙箱上跑评测。

---

## 5. 「发起会话调用」怎么接

fork 之后，历史停在触发该 LLM 节点的 user 消息上，assistant 输出不在 fork 结果里。这是对的。

现有 HTTP 差一口气：

| 接口 | 用在这里的问题 |
| --- | --- |
| `POST /session/{id}/message`（prompt） | 会再插一条 user。上下文比原会话多一轮 |
| `POST /session/{id}/resume` | 需要已有 assistant。fork 后这条已经被切掉。带着已完成 assistant 调 resume，loop 会直接退出 |
| `POST /session/{id}/replay` | 工具回放或 mock SSE，不是换模型 |

推荐做法，按优先级：

1. **给 TestAgent 加一个很小的 continue 接口**（推荐）
   `POST /session/{id}/continue` `{ model, agent? }`
   内部就是现成的 `SessionPrompt.loop()`：最后一条是 user 就直接跑。调度服务不要在 Python 里伪造 SSE。
2. **本阶段若不能改 TestAgent**
   fork 后把原 user 文本再 `prompt_async` 一遍。能跑，但上下文多一条重复 user，结果只能当近似，不能当严格回归。文档和结果里要标 `contextBias=duplicate-user`。
3. **不要用 resume 硬接。** 这条坑已经踩过。

模型必须显式传入。克隆后 `~/.config` 不在，session 里记下的原模型也不能当调度结果。

评测沙箱必须开 YOLO。否则 `question` / 权限询问会把跑批卡住。克隆起来后立刻 `PUT /testagent/yolo`。长期应让沙箱创建支持注入 `TESTAGENT_YOLO=1`。

等待结束：订阅新沙箱 TestAgent 的 SSE，或轮询 session 状态，直到 idle 或超时。超时记失败，不要无限等。

---

## 6. 服务边界

独立项目，不放进 `packages/kilo-vscode`，也不复用别的 eval console。插件只调这个服务。

```
插件评测页
    |  HTTP
    v
评测调度服务  (本项目, FastAPI, 服务器)
    |- 数据集 / 任务 / 执行记录  (自己的库)
    |- 调度器  立即 / 定时 / cron，时区 Asia/Shanghai
    |- runner.domain      <- 本阶段实现
    |- runner.skillsbench <- stub
    |- runner.evalscope   <- stub
    |- sandbox client     -> 云端沙箱 :8080
    +- testagent client   -> 评测沙箱 api_url
```

SkillsBench 和 EvalScope 后续走同事提供的统一 HTTP。本阶段接口返回 `501 not implemented`，任务可以创建、可以存，但不能真正 run。

---

## 7. 数据模型

### 7.1 数据集 `EvalSet`

测试领域一条数据集最少要有这些字段。只存三元组不够。

| 字段 | 必须 | 说明 |
| --- | --- | --- |
| `id` | 是 | 评测集 ID |
| `kind` | 是 | `domain` / `skillsbench` / `evalscope` |
| `status` | 是 | `active` / `rejected`。删除 = 移出测评集，不是物理抹掉采集底稿 |
| `sandboxId` | 领域必填 | 源 `service_id` |
| `userId` | 领域必填 | 源沙箱所属用户，克隆要用 |
| `sessionId` | 领域必填 | 源 session |
| `messageId` | 领域必填 | 目标 assistant 消息。fork 的 cutoff |
| `partId` | 领域必填 | 目标 `step-start` |
| `snapshot` | 强烈建议 | 采集时固化。评测时再校验 |
| `directory` | 建议 | 云端一般是 `/app` |
| `skillName` | 否 | 首轮如果是 skill，列表要展示 |
| `skillContent` | 否 | 「查看 skill」 |
| `title` | 否 | 会话标题 / 首轮摘要 |
| `prompt` | 否 | 触发该节点的 user 文本。没有 continue 接口时拿它 prompt |
| `createdAt` | 是 | 采集时间 |
| `alive` | 否 | 最近一次探活。源沙箱已删则不能调度 |

公开集（SkillsBench / EvalScope）不走沙箱字段，用各自的任务 ID。

列表值得展示、而且调度前有用的列：

- 标题 / skill 名
- 用户
- 采集时间
- 源沙箱是否还活着
- 有没有 snapshot
- sessionId（观测用）

没有 snapshot、源沙箱已删的，审核页应能直接打回，不要进可调度列表。

### 7.2 任务 `EvalJob`

一次调度配置。插件现有合同只有 `suite: "builtin"`，这里必须扩。

| 字段 | 说明 |
| --- | --- |
| `id` | |
| `suite` | `domain` / `builtin` / `skillsbench` |
| `datasetIds` | 测试领域是数据集 ID；内置评测是 benchmark ID |
| `models` | `{ id, name, provider }` |
| `agent` | 可选。测试领域后续要比对不同 TestAgent 版本时再用 |
| `schedule.kind` | `now` / `at` / `cron` |
| `schedule.at` | ISO8601，按 Asia/Shanghai 理解本地时间 |
| `schedule.cron` | 墙钟 cron，**不是 UTC**。`0 0 * * *` = 每天 00:00 |
| `schedule.zone` | 固定 `Asia/Shanghai` |
| `status` | `pending` / `scheduled` / `running` / `done` / `failed` / `cancelled` |
| `createdAt` | |

一条 job 会拆成多条 run：`len(datasetIds) × len(models)`。

### 7.3 执行 `EvalRun`

| 字段 | 说明 |
| --- | --- |
| `id` | |
| `jobId` | |
| `datasetId` | |
| `model` | |
| `suite` | |
| `status` | `queued` / `cloning` / `restoring` / `running` / `done` / `failed` / `skipped` |
| `cloneSandboxId` | 评测沙箱 |
| `forkedSessionId` | fork 后的新 session |
| `startedAt` / `endedAt` | |
| `error` | 失败原因。拷卷失败、无快照、fork 失败、超时都写这里 |
| `metrics` | 见下 |

`metrics` 先对齐现有客观指标，不要另起一套：

- `toolCalls` / `toolErrorCount` / `subagentCount`
- `inputTokens` / `outputTokens` / `totalTokens`
- `elapsedMs`
- `completed`：是否 idle 且无未完成工具
- `hitlCount`：YOLO 下理论上应是 0，非 0 说明 YOLO 没生效

指标来源优先克隆沙箱内 session 自己的 parts；有 session-stats 服务再补。缺字段就省略，不要填 0 充数。

---

## 8. HTTP 合同

插件已经按这些路径在 mock。后端按这个实现，路径保持 `/api/v1/eval/...`。

### 数据集

```
GET  /api/v1/eval/datasets?kind=view|review|skillsbench|evalscope
DELETE /api/v1/eval/datasets/{id}     移出测评集，status=rejected
POST /api/v1/eval/datasets/{id}/review  { action: approve|reject }   审核口子，本阶段可先空转
```

测试领域的 `view` = 已审核可跑；`review` = 待审核。删除不是物理删采集日志。

### 任务

```
POST /api/v1/eval/jobs
  body: EvalJobCreate
  201: { ok: true, job }
  400: { ok: false, message }

GET  /api/v1/eval/jobs
GET  /api/v1/eval/jobs/{id}
POST /api/v1/eval/jobs/{id}/run      立即触发一次（定时任务也可手动补跑）
POST /api/v1/eval/jobs/{id}/cancel
```

`EvalJobCreate.suite` 取值：

- `domain`：测试领域。`datasets` 是数据集 ID。本阶段真正执行。
- `builtin`：EvalScope 内置 32 集。本阶段只存任务。
- `skillsbench`：本阶段只存任务。

创建时校验：

- domain 任务的每条数据集必须 `kind=domain`、`status=active`、有 `sandboxId/sessionId/messageId/partId`
- 源沙箱探活失败可以创建，但 run 时直接 `skipped`
- 没有 snapshot 的数据集拒绝进入 domain job

### 结果

```
GET /api/v1/eval/results?jobId=
  domain: { jobId, suite:"domain", runs: EvalRun[] }
  builtin / skillsbench: 本阶段 501
```

插件现有「模型评测 / agent 评测」汇总页先继续吃 mock。测试领域跑出来的是 run 列表和客观指标，不要塞进 EvalScope 五维雷达。

---

## 9. 失败、淘汰、清理

| 情况 | 处理 |
| --- | --- |
| 源沙箱 404 / 已业务删除 | run=`skipped`，数据集标 `alive=false` |
| FileBrowser 拷卷失败（创建仍成功） | 探测 session 不存在 → `failed`，删评测沙箱 |
| part 不是 step-start / 没有 snapshot | `skipped`，这条数据集不应再进调度 |
| materialize 失败（tree object 解不开） | `failed`。克隆后 snapshot gitdir 不完整就会这样 |
| fork 失败 | `failed` |
| 模型调用超时 / HITL 卡住 | `failed`。YOLO 没开时 hitlCount>0 要单独标 |
| 跑完但工具错误高 | `done`，指标里保留。这是结果，不是调度失败 |

评测沙箱必须 TTL + `finally` 删除。并发按「同时存在的评测沙箱数」限流，不要把用户配额打满。建议默认并发 2～4，可配。

源沙箱一律不动。

---

## 10. 和插件的对齐

现有前端：

- 数据集 tab 已能列出测试领域 / SkillsBench / EvalScope
- 发起调度已能选模型、立即 / 定时 / cron
- 任务合同目前偏 `suite: "builtin"`

后端落地时插件要改的只有：

1. `EvalSet` 补 `sandboxId` / `messageId` / `partId` / `snapshot` / `alive`
2. `saveEvalJob` 按数据集 kind 填 `suite: "domain" | "builtin" | "skillsbench"`，不要把测试领域塞进 builtin
3. 测试领域结果先用 run 列表，不要画五维雷达

本阶段可以先不改前端，调度服务把合同定义出来，插件继续 mock 也能联。

---

## 11. 本阶段明确不做

- 不实现 SkillsBench / EvalScope 真正执行
- 不在本地采集基准集
- 不把源沙箱当执行环境
- 不传整仓、不另存一份完整磁盘；只靠沙箱卷克隆 + 节点 snapshot
- 不做 cassette / mock SSE 跑批
- 不在原会话上 resume 已完成 assistant
- 不把 SkillLens 综合分数当「好」的判定

---

## 12. 落地顺序

1. 独立 FastAPI 项目：配置、SQLite/Postgres、job/run CRUD、cron
2. sandbox client + 管理员克隆 + 探活 + 删除
3. testagent client：message / materialize / fork / yolo / continue-or-prompt / 等 idle
4. domain runner 串起来，先单条、再并发
5. 把插件 mock 换成真接口
6. SkillsBench / EvalScope 仍 stub

建议先拿一条**源沙箱还活着、part 上有 snapshot** 的云端会话做通，再谈批量。

---

## 13. 需要别人配合的缺口

这些不是调度服务能单独补上的：

1. **TestAgent continue 接口**（强烈建议）。没有它，测试领域只能「再发一遍 user」，回归不严格。
2. **沙箱创建注入 `TESTAGENT_YOLO=1`**。否则每次都依赖 HTTP 开 YOLO，进程重启会丢。
3. **采集侧固化字段。** 后台进程写入数据集时就要带 `userId/messageId/partId/snapshot`，不要等调度再猜。
4. **源沙箱生命周期。** 只存 sandboxId 做基准，源一过期整条作废。中期必须在采集时把 snapshot git 和 session 导出，不再依赖活着的源沙箱。本阶段先接受这个限制，活着才能跑。
5. **`~/.config` / 插件缓存不在克隆清单里。** 领域链路如果依赖用户私有 MCP / 定制 skill 安装，克隆后会缺环境。这类默认淘汰，不要当可远端回放用例。

---

## 14. 一句话

测试领域执行 = **管理员克隆源沙箱卷 → 新沙箱里 materialize 节点快照 → fork 到该节点前 → YOLO 下用调度模型真跑 → 记客观指标 → 删评测沙箱**。

不是复制 container_id，也不是把当时的模型输出再放一遍。
