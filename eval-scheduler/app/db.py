import sqlite3
from pathlib import Path

from app.config import settings

SQL_DIR = Path(__file__).resolve().parent.parent / "sql" / "sqlite"

SCHEMA = """
CREATE TABLE IF NOT EXISTS datasets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  tab TEXT NOT NULL,
  status TEXT NOT NULL,
  sandbox_id TEXT,
  user_id TEXT,
  session_id TEXT,
  message_id TEXT,
  message_ids TEXT,
  snapshot TEXT,
  directory TEXT,
  skill_name TEXT,
  skill_content TEXT,
  title TEXT,
  prompt TEXT,
  domain TEXT,
  scale TEXT,
  detail TEXT,
  alive INTEGER,
  provider_pack TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  suite TEXT NOT NULL,
  dataset_ids TEXT NOT NULL,
  dataset_names TEXT NOT NULL,
  models TEXT NOT NULL,
  schedule_kind TEXT NOT NULL,
  schedule_at TEXT,
  schedule_cron TEXT,
  schedule_zone TEXT NOT NULL,
  status TEXT NOT NULL,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  error TEXT,
  play TEXT NOT NULL DEFAULT 'call'
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  dataset_id TEXT NOT NULL,
  message_id TEXT,
  model TEXT NOT NULL,
  suite TEXT NOT NULL,
  status TEXT NOT NULL,
  clone_sandbox_id TEXT,
  session_id TEXT,
  started_at TEXT,
  ended_at TEXT,
  error TEXT,
  metrics TEXT,
  FOREIGN KEY(job_id) REFERENCES jobs(id)
);
CREATE TABLE IF NOT EXISTS session_stats (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  job_id TEXT NOT NULL,
  dataset_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  model_id TEXT,
  provider TEXT,
  tool_call_count INTEGER,
  tool_error_count INTEGER,
  subagent_count INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  total_duration_seconds REAL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(run_id) REFERENCES runs(id)
);
CREATE TABLE IF NOT EXISTS eval_models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  model_id TEXT NOT NULL,
  api_url TEXT NOT NULL,
  api_key TEXT,
  created_at TEXT NOT NULL
);
"""


def connect(path: Path | None = None) -> sqlite3.Connection:
    target = path or settings().db
    target.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(target, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(SCHEMA)
    scores = SQL_DIR / "eval_scores.sql"
    db.executescript(scores.read_text(encoding="utf-8"))
    migrate(db)
    db.commit()
    return db


def migrate(db: sqlite3.Connection) -> None:
    cols = {row[1] for row in db.execute("PRAGMA table_info(datasets)").fetchall()}
    if "message_id" not in cols:
        db.execute("ALTER TABLE datasets ADD COLUMN message_id TEXT")
    if "message_ids" not in cols:
        db.execute("ALTER TABLE datasets ADD COLUMN message_ids TEXT")
    if "provider_pack" not in cols:
        db.execute("ALTER TABLE datasets ADD COLUMN provider_pack TEXT")
    jobs = {row[1] for row in db.execute("PRAGMA table_info(jobs)").fetchall()}
    if "play" not in jobs:
        db.execute("ALTER TABLE jobs ADD COLUMN play TEXT NOT NULL DEFAULT 'call'")
    runs = {row[1] for row in db.execute("PRAGMA table_info(runs)").fetchall()}
    if "message_id" not in runs:
        db.execute("ALTER TABLE runs ADD COLUMN message_id TEXT")
