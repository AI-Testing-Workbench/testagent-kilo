from typing import Any, Literal

from pydantic import BaseModel, Field, field_serializer

Kind = Literal["view", "review", "skillsbench", "evalscope"]
Suite = Literal["domain", "builtin", "skillsbench"]
SetKind = Literal["domain", "skillsbench", "evalscope"]
SetStatus = Literal["active", "pending", "rejected"]
JobStatus = Literal["pending", "scheduled", "running", "done", "failed", "cancelled"]
RunStatus = Literal["queued", "cloning", "restoring", "running", "done", "failed", "skipped"]
Mode = Literal["now", "later"]
ScheduleKind = Literal["now", "at", "cron"]
Play = Literal["call", "node"]


class ModelRef(BaseModel):
    id: str
    name: str
    provider: str = ""
    apiUrl: str | None = None
    apiKey: str | None = None

    @field_serializer("apiKey", when_used="json")
    def hide(self, value: str | None) -> None:
        return None


class ModelCfg(BaseModel):
    id: str
    name: str
    modelId: str
    apiUrl: str
    hasKey: bool = False
    createdAt: str


class ModelCfgIn(BaseModel):
    name: str
    modelId: str
    apiUrl: str
    apiKey: str | None = None


class ModelCfgPatch(BaseModel):
    name: str | None = None
    modelId: str | None = None
    apiUrl: str | None = None
    apiKey: str | None = None


class ModelCfgList(BaseModel):
    items: list[ModelCfg]


class ModelCfgOne(BaseModel):
    item: ModelCfg


class Schedule(BaseModel):
    kind: ScheduleKind
    at: str | None = None
    cron: str | None = None
    zone: str = "Asia/Shanghai"


class Dataset(BaseModel):
    id: str
    kind: SetKind
    tab: Kind
    status: SetStatus
    sandboxId: str | None = None
    userId: str | None = None
    sessionId: str | None = None
    messageId: str | None = None
    messageIds: list[str] = Field(default_factory=list)
    snapshot: str | None = None
    directory: str | None = "/app"
    skillName: str | None = None
    skillContent: str | None = None
    title: str | None = None
    prompt: str | None = None
    domain: str | None = None
    scale: str | None = None
    detail: str | None = None
    alive: bool | None = None
    hasProviders: bool = False
    providerIds: list[str] = Field(default_factory=list)
    createdAt: str


class JobCreate(BaseModel):
    suite: Suite | None = None
    datasetIds: list[str] = Field(default_factory=list)
    datasets: list[str] = Field(default_factory=list)
    models: list[ModelRef] = Field(default_factory=list)
    modelId: str | None = None
    modelIds: list[str] = Field(default_factory=list)
    modelNames: list[str] = Field(default_factory=list)
    evalModelIds: list[str] = Field(default_factory=list)
    schedule: Schedule | None = None
    mode: Mode | None = None
    at: str | None = None
    cron: str | None = None
    play: Play | None = None


class Job(BaseModel):
    id: str
    suite: Suite
    datasetIds: list[str]
    datasetNames: list[str]
    models: list[ModelRef]
    modelId: str
    modelName: str
    modelIds: list[str]
    modelNames: list[str]
    schedule: Schedule
    mode: Mode
    at: str | None = None
    cron: str | None = None
    status: JobStatus
    createdAt: str
    error: str | None = None
    play: Play = "call"


class Metrics(BaseModel):
    toolCalls: int | None = None
    toolErrorCount: int | None = None
    subagentCount: int | None = None
    compactedCount: int | None = None
    userPromptCount: int | None = None
    inputTokens: int | None = None
    outputTokens: int | None = None
    totalTokens: int | None = None
    elapsedMs: int | None = None
    completed: bool | None = None
    hitlCount: int | None = None


class Run(BaseModel):
    id: str
    jobId: str
    datasetId: str
    messageId: str | None = None
    datasetName: str | None = None
    datasetKind: SetKind | None = None
    model: ModelRef
    suite: Suite
    status: RunStatus
    cloneSandboxId: str | None = None
    sessionId: str | None = None
    startedAt: str | None = None
    endedAt: str | None = None
    error: str | None = None
    metrics: Metrics | None = None


class Stat(BaseModel):
    id: str
    runId: str
    jobId: str
    datasetId: str
    sessionId: str
    modelId: str | None = None
    provider: str | None = None
    toolCallCount: int | None = None
    toolErrorCount: int | None = None
    subagentCount: int | None = None
    inputTokens: int | None = None
    outputTokens: int | None = None
    totalTokens: int | None = None
    totalDurationSeconds: float | None = None
    createdAt: str


class Ok(BaseModel):
    ok: bool = True
    message: str | None = None


class JobResult(Ok):
    job: Job | None = None


class DatasetList(BaseModel):
    items: list[Dataset]


class JobList(BaseModel):
    items: list[Job]


class RunList(BaseModel):
    items: list[Run]
    total: int = 0
    page: int = 1
    limit: int = 20
    kind: SetKind | None = None


class JobOne(BaseModel):
    job: Job


class JobLog(BaseModel):
    jobId: str
    text: str = ""


class ReviewBody(BaseModel):
    action: Literal["approve", "reject"]


class Result(BaseModel):
    jobId: str | None = None
    suite: Suite
    createdAt: str | None = None
    runs: list[Run] = Field(default_factory=list)
    report: dict[str, Any] | None = None


class AgentOut(BaseModel):
    report: dict[str, Any] | None = None
    choices: dict[str, Any]


class IngestOut(Ok):
    executionId: str
    suite: str
    datasets: int = 0
    cases: int = 0
