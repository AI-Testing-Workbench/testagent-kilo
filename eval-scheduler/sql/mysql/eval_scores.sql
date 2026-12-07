-- Builtin / SkillsBench 跑批结果。领域回放仍用 runs，不要把 EvalScope 分数写入 runs.metrics。
-- 五维 / 八维 / overall 不落库，查询时用 EVAL_DATASETS 和 AGENT_DOMAINS 聚合。
-- 时间戳沿用调度服务现有的 ISO-8601 字符串（含 +08:00），不要改成 DATETIME。

CREATE TABLE IF NOT EXISTS eval_executions (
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
