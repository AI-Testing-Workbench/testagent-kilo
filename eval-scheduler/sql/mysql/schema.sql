-- 评测调度服务生产库。MySQL 8 + InnoDB + utf8mb4。
-- 空库执行本文件即可。已有库只补结果表时改用 eval_scores.sql。

CREATE DATABASE IF NOT EXISTS eval_scheduler
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE eval_scheduler;

CREATE TABLE IF NOT EXISTS datasets (
  id VARCHAR(64) NOT NULL,
  kind VARCHAR(32) NOT NULL COMMENT 'domain | skillsbench | evalscope',
  tab VARCHAR(32) NOT NULL COMMENT 'view | review | skillsbench | evalscope',
  status VARCHAR(32) NOT NULL COMMENT 'active | pending | rejected',
  sandbox_id VARCHAR(64) NULL,
  user_id VARCHAR(64) NULL,
  session_id VARCHAR(64) NULL,
  message_id VARCHAR(64) NULL,
  message_ids JSON NULL COMMENT '一次扫描沉淀的全部回放 messageId，空则按数据集×模型各一条 run',
  snapshot VARCHAR(255) NULL,
  directory VARCHAR(255) NULL,
  skill_name VARCHAR(255) NULL,
  skill_content MEDIUMTEXT NULL,
  title VARCHAR(255) NULL,
  prompt MEDIUMTEXT NULL,
  domain VARCHAR(128) NULL,
  scale VARCHAR(64) NULL,
  detail TEXT NULL,
  alive TINYINT NULL,
  provider_pack JSON NULL COMMENT '固化的模型配置 {providers,keys,capturedAt}，不含项目快照',
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_datasets_kind_status (kind, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='测评集。domain 回放用沙箱字段；公开集只作目录';

CREATE TABLE IF NOT EXISTS jobs (
  id VARCHAR(64) NOT NULL,
  suite VARCHAR(32) NOT NULL COMMENT 'domain | builtin | skillsbench',
  dataset_ids JSON NOT NULL,
  dataset_names JSON NOT NULL,
  models JSON NOT NULL COMMENT '[{id,name,provider,apiUrl,apiKey}] 提交时快照，接口不回传 apiKey',
  schedule_kind VARCHAR(16) NOT NULL COMMENT 'now | at | cron',
  schedule_at VARCHAR(40) NULL,
  schedule_cron VARCHAR(64) NULL,
  schedule_zone VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL COMMENT 'pending | scheduled | running | done | failed | cancelled',
  next_run_at VARCHAR(40) NULL,
  created_at VARCHAR(40) NOT NULL,
  error TEXT NULL,
  play VARCHAR(16) NOT NULL DEFAULT 'call' COMMENT 'call | node',
  PRIMARY KEY (id),
  KEY idx_jobs_due (status, next_run_at),
  KEY idx_jobs_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='调度定义。cron 会对应多次 eval_executions';

CREATE TABLE IF NOT EXISTS runs (
  id VARCHAR(64) NOT NULL,
  job_id VARCHAR(64) NOT NULL,
  dataset_id VARCHAR(64) NOT NULL,
  message_id VARCHAR(64) NULL COMMENT '回放节点；空则用数据集 message_id',
  model JSON NOT NULL COMMENT '{id,name,provider}',
  suite VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL COMMENT 'queued | cloning | restoring | running | done | failed | skipped',
  clone_sandbox_id VARCHAR(64) NULL,
  session_id VARCHAR(64) NULL,
  started_at VARCHAR(40) NULL,
  ended_at VARCHAR(40) NULL,
  error TEXT NULL,
  metrics JSON NULL COMMENT '领域回放的 session-stats，不是 EvalScope 分数',
  PRIMARY KEY (id),
  KEY idx_runs_job (job_id, started_at, id),
  CONSTRAINT fk_runs_job
    FOREIGN KEY (job_id) REFERENCES jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='领域回放 run。builtin / skillsbench 不要往这里写分数';

CREATE TABLE IF NOT EXISTS session_stats (
  id VARCHAR(64) NOT NULL,
  run_id VARCHAR(64) NOT NULL,
  job_id VARCHAR(64) NOT NULL,
  dataset_id VARCHAR(64) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  model_id VARCHAR(128) NULL,
  provider VARCHAR(64) NULL,
  tool_call_count INT NULL,
  tool_error_count INT NULL,
  subagent_count INT NULL,
  input_tokens INT NULL,
  output_tokens INT NULL,
  total_tokens INT NULL,
  total_duration_seconds DOUBLE NULL,
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_session_stats_run (run_id),
  KEY idx_session_stats_session (session_id),
  KEY idx_session_stats_job (job_id),
  CONSTRAINT fk_session_stats_run
    FOREIGN KEY (run_id) REFERENCES runs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='领域回放结束后从 /api/session-stats 拉取的链路指标';

CREATE TABLE IF NOT EXISTS eval_models (
  id VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  model_id VARCHAR(255) NOT NULL COMMENT '发给 EvalScope 的 model 字段',
  api_url VARCHAR(512) NOT NULL,
  api_key TEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_eval_models_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='用户登记的被测模型。列表只回 hasKey';
\nCREATE TABLE IF NOT EXISTS eval_executions (
  id VARCHAR(64) NOT NULL,
  job_id VARCHAR(64) NOT NULL,
  evalscope_task_id VARCHAR(128) NOT NULL,
  suite VARCHAR(32) NOT NULL COMMENT 'builtin | skillsbench',
  status VARCHAR(32) NOT NULL COMMENT 'running | done | failed',
  agent_id VARCHAR(255) NULL COMMENT 'agent_cli_source_image，模型评测为空',
  skill_mode VARCHAR(32) NULL COMMENT 'no-skill | with-skill',
  models JSON NOT NULL COMMENT '[{id,name,provider}] 提交时快照',
  started_at VARCHAR(40) NULL,
  ended_at VARCHAR(40) NULL,
  error TEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_eval_executions_task (evalscope_task_id),
  KEY idx_eval_executions_job (job_id, ended_at),
  KEY idx_eval_executions_suite (suite, status, ended_at),
  KEY idx_eval_executions_agent (agent_id, ended_at),
  CONSTRAINT fk_eval_executions_job
    FOREIGN KEY (job_id) REFERENCES jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='一次 EvalScope invoke，对应一个 task_id';

CREATE TABLE IF NOT EXISTS eval_dataset_scores (
  id VARCHAR(64) NOT NULL,
  execution_id VARCHAR(64) NOT NULL,
  model_id VARCHAR(128) NOT NULL,
  model_name VARCHAR(255) NOT NULL,
  provider VARCHAR(64) NOT NULL,
  dataset_id VARCHAR(64) NOT NULL COMMENT '与 EVAL_DATASETS.id 对齐，如 mmlu',
  score DOUBLE NULL COMMENT '已乘 display_multiplier，0-100；缺分必须 NULL',
  n INT NULL,
  metric VARCHAR(64) NULL COMMENT 'primary_metric 名，如 accuracy',
  PRIMARY KEY (id),
  UNIQUE KEY uk_eval_dataset_scores (execution_id, provider, model_id, dataset_id),
  KEY idx_eval_dataset_scores_exec (execution_id, model_id),
  CONSTRAINT fk_eval_dataset_scores_exec
    FOREIGN KEY (execution_id) REFERENCES eval_executions(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='模型评测：一次执行 × 一个模型 × 一个数据集';

CREATE TABLE IF NOT EXISTS eval_case_scores (
  id VARCHAR(64) NOT NULL,
  execution_id VARCHAR(64) NOT NULL,
  model_id VARCHAR(128) NOT NULL,
  model_name VARCHAR(255) NOT NULL,
  provider VARCHAR(64) NOT NULL,
  case_id VARCHAR(128) NOT NULL COMMENT 'SkillsBench Score.metadata.task_id',
  score DOUBLE NULL COMMENT 'normalized_score * 100；缺分必须 NULL',
  PRIMARY KEY (id),
  UNIQUE KEY uk_eval_case_scores (execution_id, provider, model_id, case_id),
  KEY idx_eval_case_scores_exec (execution_id, model_id),
  KEY idx_eval_case_scores_case (case_id),
  CONSTRAINT fk_eval_case_scores_exec
    FOREIGN KEY (execution_id) REFERENCES eval_executions(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='agent 评测：一次执行 × 一个模型 × 一个 SkillsBench 任务';
