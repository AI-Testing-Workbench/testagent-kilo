-- Builtin / SkillsBench 跑批结果。领域回放仍用 runs，不要把 EvalScope 分数写入 runs.metrics。
-- 五维 / 八维 / overall 不落库，查询时用 EVAL_DATASETS 和 AGENT_DOMAINS 聚合。

CREATE TABLE IF NOT EXISTS eval_executions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  evalscope_task_id TEXT NOT NULL UNIQUE,
  suite TEXT NOT NULL,
  status TEXT NOT NULL,
  agent_id TEXT,
  skill_mode TEXT,
  models TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);

CREATE TABLE IF NOT EXISTS eval_dataset_scores (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  dataset_id TEXT NOT NULL,
  score REAL,
  n INTEGER,
  metric TEXT,
  FOREIGN KEY(execution_id) REFERENCES eval_executions(id),
  UNIQUE(execution_id, provider, model_id, dataset_id)
);

CREATE TABLE IF NOT EXISTS eval_case_scores (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  case_id TEXT NOT NULL,
  score REAL,
  FOREIGN KEY(execution_id) REFERENCES eval_executions(id),
  UNIQUE(execution_id, provider, model_id, case_id)
);

CREATE INDEX IF NOT EXISTS idx_eval_executions_job
  ON eval_executions(job_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_eval_executions_suite
  ON eval_executions(suite, status, ended_at);
CREATE INDEX IF NOT EXISTS idx_eval_executions_agent
  ON eval_executions(agent_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_eval_dataset_scores_exec
  ON eval_dataset_scores(execution_id, model_id);
CREATE INDEX IF NOT EXISTS idx_eval_case_scores_exec
  ON eval_case_scores(execution_id, model_id);
CREATE INDEX IF NOT EXISTS idx_eval_case_scores_case
  ON eval_case_scores(case_id);
