from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    host: str = Field(default="0.0.0.0", alias="EVAL_HOST")
    port: int = Field(default=8090, alias="EVAL_PORT")
    db: Path = Field(default=ROOT / "data" / "eval.db", alias="EVAL_DB")
    logs: Path = Field(default=ROOT / "data" / "logs", alias="EVAL_LOG_DIR")
    zone: str = Field(default="Asia/Shanghai", alias="EVAL_TIMEZONE")
    concurrency: int = Field(default=10, alias="EVAL_CONCURRENCY")
    clone_timeout: int = Field(default=300, alias="EVAL_CLONE_TIMEOUT_SEC")
    ready_timeout: int = Field(default=180, alias="EVAL_READY_TIMEOUT_SEC")
    run_timeout: int = Field(default=1800, alias="EVAL_RUN_TIMEOUT_SEC")
    poll: float = Field(default=2.0, alias="EVAL_POLL_SEC")
    expiration: int = Field(default=2, alias="EVAL_CLONE_EXPIRATION_HOURS")
    provider: str = Field(default="openai", alias="EVAL_DEFAULT_PROVIDER")
    sandbox: str = Field(default="http://127.0.0.1:8080", alias="SANDBOX_BASE_URL")
    manage: str = Field(default="http://127.0.0.1:8091", alias="MANAGE_BASE_URL")
    evalscope: str = Field(default="http://127.0.0.1:9000", alias="EVALSCOPE_BASE_URL")
    skills: str = Field(default="", alias="SKILLSBENCH_TASKS_DIR")
    operator: str = Field(default="mock-841jjc", alias="SANDBOX_OPERATOR_USER_ID")
    basic_user: str = Field(default="", alias="SANDBOX_BASIC_USER")
    basic_password: str = Field(default="", alias="SANDBOX_BASIC_PASSWORD")
    enable_loop: bool = Field(default=True, alias="EVAL_LOOP")
    tick: int = Field(default=15, alias="EVAL_TICK_SEC")
    metrics: str = Field(default="", alias="EVAL_METRICS_BASE_URL")
    metrics_tries: int = Field(default=3, alias="EVAL_METRICS_TRIES")
    metrics_wait: float = Field(default=1.0, alias="EVAL_METRICS_WAIT_SEC")
    model_url: str = Field(default="", alias="EVAL_MODEL_API_URL")
    model_key: str = Field(default="", alias="EVAL_MODEL_API_KEY")
    image: str = Field(default="", alias="EVAL_AGENT_IMAGE")
    public: str = Field(default="http://127.0.0.1:8090", alias="EVAL_PUBLIC_URL")


@lru_cache
def settings() -> Settings:
    return Settings()
