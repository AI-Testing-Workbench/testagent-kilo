-- 已有库补链路指标表。空库请用 schema.sql。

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
