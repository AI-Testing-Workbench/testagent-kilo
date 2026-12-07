-- 已有库补评测模型登记表。明文 key 只存在调度库，接口不回传。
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
