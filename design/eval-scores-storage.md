# 评测结果入库与展示改造

状态：**builtin / SkillsBench 查询已接上。EvalScope 结束后 POST ingest，调度按 `evalscope_task_id` 投影分数。** 调度从 `eval_dataset_scores` 聚五维，从 `eval_case_scores` 聚八维。插件走 `GET /api/v1/eval/results` 和 `GET /api/v1/eval/agent/compare`。

DDL：

- 本地：`eval-scheduler/sql/sqlite/eval_scores.sql`（启动时对 `data/eval.db` 执行，并写入假数据）
- 生产：`eval-scheduler/sql/mysql/schema.sql`（空库）或 `eval-scheduler/sql/mysql/eval_scores.sql`（已有 `jobs`）

领域回放设计仍见 `design/eval-scheduler-domain.md`。本文只覆盖 **模型评测（EvalScope builtin）** 和 **agent 评测（SkillsBench）** 的分数怎么进库、怎么给插件。

---

## 1. 结论

EvalScope 磁盘仍是原文仓（reports / predictions / logs）。调度 SQLite / MySQL 存的是 **查询投影**：

| 表 | 一行是什么 | 谁读 |
| --- | --- | --- |
| `jobs` | 调度定义（可 cron） | 调度页 |
| `eval_executions` | 一次 `invoke/async`，一个 `task_id` | 两页都要先定位这次跑 |
| `eval_dataset_scores` | 执行 × 模型 × 数据集 | 模型评测 |
| `eval_case_scores` | 执行 × 模型 × SkillsBench 任务 | agent 评测雷达 / `tasks[]` |
| `runs` | 领域回放 session-stats | agent `view=replay` |

不要只建「任务 + 数据集结果」。SkillsBench 的 `report/json` 只有一条 `dataset_name=skillsbench` 总分，撑不起 8 个 `AGENT_DOMAINS`，也撑不起按 case 下发的 `tasks[]`。

五维、八维、`overall` **不落库**。目录改了，库里的总分会立刻过期。查询时用插件已有的 `EVAL_DATASETS`、`AGENT_DOMAINS`。

---

## 2. 现有缺口

插件不直连 EvalScope `:9000`。调度拥有这一跳。当前：

- builtin / skillsbench **可以建 job，也会提交 EvalScope**。任务结束后 EvalScope POST `/api/v1/eval/ingest`
- `GET /api/v1/eval/results` 对 builtin 返回五维；对 skillsbench job 仍是 501（agent 页走独立 compare 接口）
- `eval_executions.evalscope_task_id` 对应请求头 `EvalScope-Task-Id`
- `runs` 只服务领域回放和 `view=replay`
- 模型页契约是 `EvalReport`，agent 页是 `AgentReport` + `AgentChoices`

不要去轮询 `GET /api/v1/eval/report/json` 再入库。cron 会有多个 `task_id`，对不上「这一次 job」。EvalScope 自己在 `_run_task` 的 `finally` 里把 `report_list` / `cases` 推过来。没有对应 execution 行则 ingest **404**，不建幽灵记录。`GET /api/v1/tasks/active` 只在内存里，不能当产品路径。

---

## 3. 表怎么用

### 3.1 `eval_executions`

提交 `POST /api/v1/eval/invoke/async` 时插入，头里的 `EvalScope-Task-Id` 必须唯一（EvalScope 复用会 409）。

| 列 | 来源 |
| --- | --- |
| `job_id` | 当前调度任务 |
| `evalscope_task_id` | 调度生成，写入请求头 |
| `suite` | `builtin` 或 `skillsbench` |
| `agent_id` | `task_config.dataset_args.agent_cli_source_image`；模型评测为空 |
| `skill_mode` | `no-skill` / `with-skill` |
| `models` | 提交时快照 `[{id,name,provider}]`，不要事后改 `jobs.models` 再反推 |
| `status` | `running` → ingest 后 `done` / `failed` |

同一 `job_id` 可以有多行（cron / 手动重跑）。展示默认取该过滤条件下 **最近一次 `status=done`**。

### 3.2 `eval_dataset_scores`

任务结束后由 EvalScope POST `report_list`。

`report_list` 一行写入一行。分数取 `primary_metric_identity`，**不要** `metrics[0]`。再乘 `semantics.display_multiplier`，存 0–100。缺分保持 `NULL`，禁止写成 `0`。`dataset_name=skillsbench` **不是** `EVAL_DATASETS` 的 id，不要插入 `eval_dataset_scores`。

`dataset_id` 与 `EVAL_DATASETS.id` 对齐（`mmlu`、`ceval`、`gsm8k` …）。报告里没有的数据集不要插空行，查询时左连目录即可显示 `—`。

### 3.3 `eval_case_scores`

仅 `suite=skillsbench`。EvalScope 从预测表抽出 case 行一并 POST：

- `case_id` ← `Score.metadata.task_id`
- `score` ← `NScore * 100`（`NScore` 为空则省略该行；**0 是有效分**）

**不要存 `domain`。** `case_id → AGENT_DOMAINS` 是应用常量。客观指标（工具错误、token、耗时）不在这张表，仍来自领域 `runs.metrics`。

### 3.4 不要做的

- 把 EvalScope 分数写入 `runs.metrics`
- 落雷达总分 / 五维 / 八维
- 把 `report_list` 整段 JSON、预测原文、AgentTrace 塞进库
- 用数据集结果表单独撑 agent 页

EvalScope 磁盘留下钻和重算。库坏了可以按 `evalscope_task_id` 再 ingest 一遍（UNIQUE 键保证幂等）。

---

## 4. 写入路径（push，不是 poll）

EvalScope 保持笨：只 POST `task_id` + 原始 `report_list` + SkillsBench case 行。调度按 `eval_executions.evalscope_task_id` 投影进分数表，标 `done|failed`。五维 / 八维 / `overall` 仍是查询时聚合。不要把 prediction JSON / AgentTrace 塞进库。

```text
插件 POST /api/v1/eval/jobs
  └─ jobs 行（已有）

调度 start/tick（builtin | skillsbench）
  ├─ 每个模型一行 eval_executions（EvalScope TaskConfig.model 是单数）
  ├─ 生成 evalscope_task_id
  ├─ INSERT eval_executions status=running，models=[该模型]
  ├─ POST EvalScope /api/v1/eval/invoke/async
  │     Header EvalScope-Task-Id
  │     Body: model, datasets, api_url, alias, callback_url={EVAL_PUBLIC_URL}/api/v1/eval/ingest
  │     SkillsBench 额外：dataset_args.skillsbench.extra_params
  │       { tasks_dir, task_ids, skill_mode=with-skill, agent_cli_source_image? }
  └─ 等待 execution done|failed，或 EVAL_RUN_TIMEOUT_SEC → "ingest timeout"

EvalScope _run_task finally（失败也要推，且不影响 eval 终态）：
  POST {callback_url or EVAL_SCHEDULER_BASE_URL}/api/v1/eval/ingest
    { task_id, status: completed|error|stopped, error, report_list, cases }

调度 POST /api/v1/eval/ingest
  ├─ 按 evalscope_task_id 查找 execution；没有 → 404
  ├─ UPSERT eval_dataset_scores（dataset_name ∈ EVAL_DATASETS，命中 primary_metric）
  ├─ 若有 cases：UPSERT eval_case_scores
  └─ UPDATE eval_executions status=done|failed
```

EvalScope `TaskConfig.model` 是单数，所以一次 invoke 只对应一个模型、一行 `eval_executions`。分数表按模型拆行。

领域 job **不走**这两张分数表，继续 `ensure_runs` + `domain.execute`。

失败策略：`error` / `stopped` → `eval_executions.status=failed`，已到达的 report / case 仍可 ingest；缺的数据集/case 保持不出现，前端当 `null`。回调失败不能把 EvalScope 任务打成 error。

---

## 5. 读取路径

插件契约不要改：`EvalReport` / `AgentReport`。调度在查询时投影。

### 5.1 模型评测

现有 `GET /api/v1/eval/results?jobId=` 对 builtin 不再 501。

1. 取该 job 最近一次 `suite=builtin AND status=done` 的 execution（无 `jobId` 则取全局最近一次）
2. 读 `eval_dataset_scores`
3. 按 `EVAL_DATASETS.kind` 聚五维（该维已完成数据集的等权均值）
4. `overall` = 五维等权均值，**不是** EvalScope 总分
5. 返回 `{ report: EvalReport }`

### 5.2 agent 评测

新接口（插件注释已写好）：

`GET /api/v1/eval/agent/compare?view=models|agents|replay&agentId=&modelId=&suiteId=`

| view | 过滤 | 行 |
| --- | --- | --- |
| `models` | 同一 `agent_id` | 每个 `model_id` 取该 agent 最近一次 done execution |
| `agents` | 同一 `model_id` | 每个 `agent_id` 取该模型最近一次 done execution |
| `replay` | 忽略 agentId | **不读**分数表，读领域 `runs`，只比 `toolErrorCount` |

雷达：`case_id` 映射到 8 个领域后，领域分 = 该领域已完成 case 的均值；缺领域为 `null`。`overall` = 八维等权。

`view=agents` 的 `tasks[]`：**按 case 原样下发**，服务端不要先平均。前端自己对选中领域做均值。

`choices` 从 `eval_executions` 的 distinct `agent_id` / `models` 来，不要扫 EvalScope 目录。

两套雷达不要混：SkillsBench 分数 ≠ 领域回放工具错误。

---

## 6. 责任切分

| 层 | 做 | 不做 |
| --- | --- | --- |
| EvalScope | 跑批、落盘、结束时 POST ingest | 不知道 TestAgent 的 job / 五维目录 |
| 调度 | 记 `task_id`、ingest 投影、聚合 `EvalReport` / `AgentReport` | 不让插件连 `:9000` |
| 插件 | 展示、`EVAL_DATASETS` / `AGENT_DOMAINS` | 不读本地 outputs、不算 primary metric |

`case_id → domain` 放调度侧一份与插件相同的常量，避免 webview 自己拼。目录变更只改常量，不改表。

---

## 7. 改造顺序

1. **EvalScope 客户端**（调度进程内）  
   `invoke/async` + `callback_url`。不再轮询 `report/json` / predictions。

2. **builtin 真执行**  
   `start`/`tick` 不再对 builtin 501。EvalScope 回调 ingest `eval_dataset_scores`。`GET /api/v1/eval/results` 投影 `EvalReport`。

3. **skillsbench 真执行**  
   提交时带上 `agent_cli_source_image`、`skill_mode`。回调 ingest `eval_case_scores`。compare 接口给插件。`GET /api/v1/eval/results?jobId=` 对 skillsbench 仍 501。

4. **幂等与重算**  
   已有 `evalscope_task_id` 的 execution 允许「只 ingest 不重跑」。EvalScope outputs 还在就能补库。

5. **生产切 MySQL**  
   用 `sql/mysql/schema.sql`。应用层用同一套列名；SQLite / MySQL 差异限制在连接层。时间戳继续存 ISO 字符串，避免这次顺手改时钟。

不要把 2、3 和领域回放重构绑在一起。`runs` 表语义不变。EvalScope 不要默认 `EVAL_SCHEDULER_BASE_URL`（测试会误 POST）。

---

## 8. 验收

- 生产空库执行 `mysql/schema.sql` 能建出 6 张表
- 本地启动调度后 `eval.db` 有 `eval_executions` / `eval_dataset_scores` / `eval_case_scores`
- 同一 `task_id` 重复 ingest 不复制行
- 模型页：缺的数据集是 `—`，不是 0
- agent 页：8 维来自 case 均值；`tasks[]` 条数 = case 数
- `view=replay` 仍只碰 `runs`
