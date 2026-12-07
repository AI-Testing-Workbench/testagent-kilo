# 评测调度服务

独立 FastAPI 服务。测试领域按沙箱 ID 克隆云端沙箱回放。模型评测（EvalScope builtin）和 agent 评测（SkillsBench）提交到 EvalScope，结束后由 EvalScope POST 回写分数。

Python **3.12**。本机若 `python` 仍是 3.7，用：

```text
C:\Users\John\.local\bin\python3.12.exe
```

## 启动

```powershell
cd eval-scheduler
C:\Users\John\.local\bin\python3.12.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
copy .env.example .env
.\.venv\Scripts\python.exe -m app.main
```

默认 `http://127.0.0.1:8090`。文档在 `/docs`。

## 测试

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Windows 上如果默认临时目录 ACL 损坏，已固定 `--basetemp=.tmp-pytest`。

## 测试领域执行链

每个「数据集 × 模型」独占一个克隆沙箱，源沙箱不动。若数据集带 `messageIds`，则按「messageId × 模型」展开 run；空则保持一条数据集对应一个模型一条 run。

1. `GET /admin/containers/{sandboxId}` 确认源还在
2. 所有沙箱管理请求都带 `X-Operator-User-ID`。当前暂时固定 `mock-841jjc`，空配置也会回落到这个值。`POST /admin/containers` 用 `{ from, user_id, skip_git: true, enable_testagent_auto_start: true, type, image }` 克隆，`skip_git` 必须为 true
3. 轮询到 `running` 且同时有 `api_url` 和 `api_token`（token 是容器内 TestAgent 启动后上报的，不能只看 running）
4. 从源沙箱 `GET /global/config` + `GET /provider` 取出正在用的 provider，写入 clone：`PUT /auth/{providerID}` + `PATCH /global/config`。clone 自己的 TestAgent 没有对话框注入的模型，不拷这一步 `prompt_async` 会静默失败
5. `PUT {api}/testagent/yolo` `{ enabled: true }`
6. 用采集时的 `sessionId`，不新建会话、不 fork、不新建 worktree
7. `play=call`（默认）：按 `messageId` 调用 `POST /session/{id}/revert`，`materialize` 快照，再 `prompt_async` 真调模型
8. `play=node`：找出已完成的 LLM 节点（`step-start` + `step-finish`），`materialize` 该节点快照，删除该 assistant 及之后的消息，再 `POST /session/{id}/replay` `{ mode: "loop", script }`（同步等到 loop 结束）
9. 等到 idle / 超时，从**本次新产生**的消息记工具错误、是否跑完、token、耗时。领域回放不调用 `/api/session-stats`
10. `finally`：`POST /admin/containers/{cloneId}/delete`

## 接口

| 方法   | 路径                                                             | 说明                            |
| ------ | ---------------------------------------------------------------- | ------------------------------- |
| GET    | `/api/v1/eval/datasets?kind=view\|review\|skillsbench\|evalscope` | 列表                            |
| DELETE | `/api/v1/eval/datasets/{id}`                                   | 移出测评集，`status=rejected` |
| POST   | `/api/v1/eval/datasets/{id}/review`                            | `{ action: approve\|reject }`  |
| GET/POST | `/api/v1/eval/models`                                        | 评测模型登记。列表不回明文 Key |
| PUT/DELETE | `/api/v1/eval/models/{id}`                                 | 更新/删除登记模型。空 Key 表示保持原密钥 |
| POST   | `/api/v1/eval/jobs`                                            | 创建调度。EvalScope/SkillsBench 可传 `evalModelIds` |
| GET    | `/api/v1/eval/jobs`                                            | 任务列表                        |
| GET    | `/api/v1/eval/jobs/{id}`                                       | 任务详情                        |
| GET    | `/api/v1/eval/jobs/{id}/logs`                                  | 执行日志文本                    |
| POST   | `/api/v1/eval/jobs/{id}/run`                                   | 立即跑 domain / builtin / skillsbench |
| POST   | `/api/v1/eval/ingest`                                          | EvalScope 任务结束回调。按 `evalscope_task_id` 投影分数 |
| GET    | `/api/v1/eval/runs?kind=&page=&limit=`                         | 调度记录。`kind` 为 `domain\|skillsbench\|evalscope`，省略为全部。`page` 从 1，`limit` 默认 20、最大 100。返回 `{ items, total, page, limit, kind }` |
| GET    | `/api/v1/eval/results?jobId=`                                  | domain 返回 run 列表；builtin 返回五维 `report`；skillsbench 501。省略 jobId 时取最近一次完成的 builtin 执行；没有数据时 `report` 为 null |
| GET    | `/api/v1/eval/agent/compare?view=&agentId=&modelId=&suiteId=` | SkillsBench 八维对比。`view=models\|agents\|replay`；空过滤落到第一个 choice；未知 id 仍 200，`report` 为 null |
| GET    | `/api/session-stats?sessionId=`                                | Testhub 链路指标 mock。只给真调模型的 agent 会话用，领域回放不调。空 `EVAL_METRICS_BASE_URL` 时打到本服务 |

打开「测试领域 / 审核」时，调度器代理 session-manage（`MANAGE_BASE_URL`，默认 `http://127.0.0.1:8091`）的 `GET /api/v1/collections?status=pending`，不写入本地库。通过/删除走 `POST /api/v1/collections/{id}/review`，把 manage 上的 `status` 改成 `active` / `rejected`。「查看」是本地测评集并上 manage 的 `status=active`。不读取命中原文。

打开 EvalScope 数据集时，调度器代理 EvalScope（`EVALSCOPE_BASE_URL`，默认 `http://127.0.0.1:9000`）的 `GET /api/v1/eval/benchmarks?type=text`，映射成现有 `Dataset` 再给插件。地址换成别的机器后只改这个环境变量。空地址时回落到本地 seed。删除只在调度库记 `status=rejected`，不写回 EvalScope。

打开 SkillsBench 数据集时，调度器先问 EvalScope：`GET /api/v1/eval/skillsbench/tasks?tasks_dir=`。官方 `evalscope service` **没有这个接口**，未知路径会返回前端 HTML；这时不要当 JSON 解析，改为扫描本机 `SKILLSBENCH_TASKS_DIR`（每个子目录里的 `task.md`）。两个都配了也没关系：接口可用走接口，不可用走本地目录。EvalScope 地址和任务目录都空时才回落到 seed。本地目录不存在或没有 `task.md` 才 502。删除只在调度库记 `rejected`，不改 EvalScope、不删磁盘。

Cron 按 `Asia/Shanghai` 墙钟，`0 0 * * *` 是每天 00:00，不是 UTC。服务启动后后台按 `EVAL_TICK_SEC` 扫描到期的 cron/at，测试领域任务进入 worker 池执行。

执行过程写到 `data/logs/{jobId}.log`（可用 `EVAL_LOG_DIR` 改目录）。同一任务再次执行会追加。调度记录里点「日志」读取这份文件。

## 结果表

`jobs` 是调度定义。EvalScope / SkillsBench 的分数投影在：

- `eval_executions`：一次 invoke，对应一个 `task_id`
- `eval_dataset_scores`：模型评测（数据集粒度）
- `eval_case_scores`：agent 评测（SkillsBench 任务粒度）

`session_stats` 存 Testhub `/api/session-stats` 的原始字段，只给真调模型的 agent 会话。领域回放只写 `runs.metrics`（本地会话计数）。SkillsBench 还没接这条链路。

DDL 在 `sql/`。本地启动时会对 `data/eval.db` 执行 `sql/sqlite/eval_scores.sql`，并写入 builtin / SkillsBench mock。生产空库用 `sql/mysql/schema.sql`，已有库用 `sql/mysql/eval_scores.sql`。设计见仓库根目录 `design/eval-scores-storage.md`。

`GET /api/v1/eval/results` 对 builtin 会按数据集聚五维；缺的数据集是 `null`，不是 0。

`GET /api/v1/eval/agent/compare` 从 `eval_case_scores` 聚八维，`view=replay` 只读领域 `runs.toolErrorCount`。本地 seed 会写入 SkillsBench mock 和两版 TestAgent 的回放记录。真跑批时 EvalScope 结束后 POST `/api/v1/eval/ingest`，不要调度去轮询 `report/json`。

## 环境变量

见 `.env.example`。部署到服务器时要配：

- `SANDBOX_BASE_URL` 云端沙箱服务
- `MANAGE_BASE_URL` session-manage 地址。审核页用来拉采集命中，默认 `http://127.0.0.1:8091`
- `EVALSCOPE_BASE_URL` EvalScope 服务地址。数据集页拉文本 benchmark 目录，默认 `http://127.0.0.1:9000`
- `SKILLSBENCH_TASKS_DIR` SkillsBench `tasks` 目录。官方 EvalScope 没有任务列表接口时，调度器直接扫这个目录；接口可用时仍优先走接口
- `SANDBOX_OPERATOR_USER_ID` 写到 `X-Operator-User-ID`。当前默认 `mock-841jjc`，空值也会回落到这个 ID
- 文档 Basic 若开了，再配 `SANDBOX_BASIC_USER` / `SANDBOX_BASIC_PASSWORD`
- `EVAL_METRICS_BASE_URL` Testhub `/api/session-stats` 地址。空则打到本服务自带的 mock
- `EVAL_CONCURRENCY` 测试领域同时创建的克隆沙箱上限，默认 10。全局 worker 池按 run 领取任务，多个调度任务共用这个上限
- `EVAL_LOOP` 是否启用后台定时扫描，默认 true。测试里关掉
- `EVAL_TICK_SEC` 扫描到期 cron/at 的间隔，默认 15 秒
- `EVAL_MODEL_API_URL` / `EVAL_MODEL_API_KEY` 提交 EvalScope 时的兜底被测模型接口。本地在「评测模型」页登记 URL 和 Key，调度把快照写入任务；没登记时才用这两个环境变量。生产预留 `EVAL_MODEL_API_KEY` 走网关。列表接口不回传明文 Key
- `EVAL_AGENT_IMAGE` SkillsBench 的 `agent_cli_source_image`。空则记 `testagent:local`
- `EVAL_PUBLIC_URL` EvalScope 回调本服务的地址，默认 `http://127.0.0.1:8090`。会拼成 `{EVAL_PUBLIC_URL}/api/v1/eval/ingest`

测试领域沙箱并发默认 10。到期的测试领域任务会入队，全部 run 结束后才计算下一次 `next_run_at`，避免跑太久立刻重入。评测沙箱 `expiration_hours=2`，跑完仍会业务删除。

## 本阶段不做

- 中段节点 fork / continue
- 源沙箱上直接跑
- 把 prediction JSON / AgentTrace 入库
