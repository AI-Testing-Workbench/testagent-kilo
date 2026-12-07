from app.bench import AGENTS, CASES, KIND, MODES, replay_job, slug
from app.schemas import Dataset, Job, Metrics, ModelRef, Run, Schedule
from app.store import hold, put_case, put_dataset, put_exec, put_job, put_run, put_score, wipe_cases, wipe_scores
from app.suite import SETS

ROWS: list[Dataset] = [
    Dataset(
        id="view-sort",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="3eaccf91-1602-42db-be7b-1fae87d14e3c",
        userId="mock-841jjc",
        sessionId="ses_dc4b5b746ffeKKxBOW9cf3JHBj",
        messageId="msg_24ba3d79d00134h29jLVKbS1pe",
        snapshot="19b5371eb0d8e0487260baa5ff874c61e3b7dd1e",
        directory="/app/biaobai",
        title="生成排序算法111",
        prompt="生成排序算法",
        domain="software-engineering",
        createdAt="2026-11-30T17:23:06+08:00",
        alive=True,
    ),
    Dataset(
        id="view-1",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sbx_login_cases",
        userId="u_1001",
        sessionId="ses_mock_login_cases",
        snapshot="a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        directory="/app",
        title="根据需求文档生成登录模块测试用例",
        skillName="testcase-gen",
        skillContent="# testcase-gen\n\n根据需求或接口文档生成可执行测试用例。",
        prompt="根据附件需求文档，生成登录模块的测试用例，覆盖正常登录、密码错误和验证码过期。",
        domain="software-engineering",
        createdAt="2026-11-17T09:12:00+08:00",
        alive=True,
    ),
    Dataset(
        id="view-2",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sbx_pay_regression",
        userId="u_1008",
        sessionId="ses_mock_pay_regression",
        snapshot="b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3",
        directory="/app",
        title="支付失败重试链路回归",
        skillName="api-regression",
        skillContent="# api-regression\n\n围绕已有接口做回归：补齐异常码、超时和重试路径。",
        prompt="对支付失败重试链路做回归，覆盖超时、重复支付和余额不足。",
        domain="finance-economics",
        createdAt="2026-11-16T17:40:00+08:00",
        alive=True,
    ),
    Dataset(
        id="view-3",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sbx_order_fsm",
        userId="u_1012",
        sessionId="ses_mock_plain_chat",
        snapshot="c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
        directory="/app",
        title="梳理订单状态机并列出边界场景",
        prompt="梳理订单状态机，列出取消、超时关闭和部分发货的边界场景。",
        domain="office-white-collar",
        createdAt="2026-11-15T22:05:00+08:00",
        alive=True,
    ),
    Dataset(
        id="view-no-snap",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sbx_no_snap",
        userId="u_1099",
        sessionId="ses_no_snap",
        snapshot=None,
        directory="/app",
        title="没有快照的链路，不能进调度",
        createdAt="2026-11-16T08:00:00+08:00",
        alive=True,
    ),
    Dataset(
        id="review-1",
        kind="domain",
        tab="review",
        status="pending",
        sandboxId="sbx_skill_draft",
        userId="u_1020",
        sessionId="ses_mock_skill_draft",
        snapshot="d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
        directory="/app",
        title="补齐退款申请 skill 的验收用例",
        skillName="skill-author",
        skillContent="# skill-author\n\n把一段业务说明改写成 TestAgent skill。",
        prompt="把退款申请说明改写成 skill，并补齐验收用例。",
        createdAt="2026-11-17T11:28:00+08:00",
        alive=True,
    ),
    Dataset(
        id="review-2",
        kind="domain",
        tab="review",
        status="pending",
        sandboxId="sbx_interrupted",
        userId="u_1003",
        sessionId="ses_mock_interrupted",
        snapshot=None,
        directory="/app",
        title="导入历史工单后中断的会话",
        createdAt="2026-11-14T19:18:00+08:00",
        alive=False,
    ),
    Dataset(
        id="sb-1",
        kind="skillsbench",
        tab="skillsbench",
        status="active",
        title="根据 PRD 生成登录与权限功能用例",
        domain="功能测试",
        skillName="functional-case-gen",
        skillContent="# functional-case-gen\n\n把需求拆成可执行功能用例。",
        detail="给定一段登录/权限 PRD，要求输出用例标题、步骤和预期结果。",
        createdAt="2026-11-18T10:00:00+08:00",
    ),
    Dataset(
        id="sb-2",
        kind="skillsbench",
        tab="skillsbench",
        status="active",
        title="补齐支付接口的契约与异常码用例",
        domain="接口测试",
        skillName="api-contract",
        detail="输入支付下单 OpenAPI。需要覆盖超时、重复支付、余额不足。",
        createdAt="2026-11-18T10:00:00+08:00",
    ),
    Dataset(
        id="sb-3",
        kind="skillsbench",
        tab="skillsbench",
        status="active",
        title="编写退款接口的压测计划",
        domain="性能测试",
        skillName="perf-plan",
        detail="退款接口 500 TPS 目标。要求给出阶梯加压和错误率阈值。",
        createdAt="2026-11-18T10:00:00+08:00",
    ),
    Dataset(
        id="es-1",
        kind="evalscope",
        tab="evalscope",
        status="active",
        title="MMLU",
        domain="STEM / 人文综合",
        scale="14,042 题",
        detail="多学科选择题，用来看模型的知识覆盖和选项判别。",
        createdAt="2026-11-17T16:00:00+08:00",
    ),
    Dataset(
        id="es-2",
        kind="evalscope",
        tab="evalscope",
        status="active",
        title="C-Eval",
        domain="中文综合",
        scale="1,235 题",
        detail="中文学科考试风格评测。",
        createdAt="2026-11-17T16:00:00+08:00",
    ),
    Dataset(
        id="es-3",
        kind="evalscope",
        tab="evalscope",
        status="active",
        title="GSM8K",
        domain="数学推理",
        scale="1,319 题",
        detail="小学应用题，关注分步推理是否稳定。",
        createdAt="2026-11-17T16:00:00+08:00",
    ),
]


DEMO_JOB = "job-builtin-demo"
DEMO_EXEC = "exec-builtin-demo"
DEMO_TASK = "task-builtin-demo"
DEMO_AT = "2026-12-01T09:00:00+08:00"
DEMO_END = "2026-12-01T11:00:00+08:00"

MODELS = [
    ("qwen3-32b", "Qwen3-32B", "openai"),
    ("deepseek-v3", "DeepSeek-V3", "openai"),
    ("glm-4.6", "GLM-4.6", "openai"),
]

DIMS = {
    "qwen3-32b": {
        "knowledge": 72.0,
        "chinese": 81.0,
        "math": 64.0,
        "reasoning": 70.0,
        "instruction": 68.0,
    },
    "deepseek-v3": {
        "knowledge": 78.0,
        "chinese": 74.0,
        "math": 86.0,
        "reasoning": 80.0,
    },
    "glm-4.6": {
        "knowledge": 69.0,
        "chinese": 84.0,
        "math": 71.0,
        "reasoning": 66.0,
        "instruction": 73.0,
    },
}

SKIP = {("qwen3-32b", "aime26")}


def demo() -> None:
    refs = [ModelRef(id=mid, name=name, provider=prov) for mid, name, prov in MODELS]
    put_job(
        Job(
            id=DEMO_JOB,
            suite="builtin",
            datasetIds=[row[0] for row in SETS],
            datasetNames=[row[0] for row in SETS],
            models=refs,
            modelId=refs[0].id,
            modelName="、".join(item.name for item in refs),
            modelIds=[item.id for item in refs],
            modelNames=[item.name for item in refs],
            schedule=Schedule(kind="cron", cron="0 0 * * *", zone="Asia/Shanghai"),
            mode="later",
            cron="0 0 * * *",
            status="done",
            createdAt=DEMO_AT,
        )
    )
    put_exec(
        eid=DEMO_EXEC,
        jid=DEMO_JOB,
        task=DEMO_TASK,
        suite="builtin",
        status="done",
        models=[item.model_dump() for item in refs],
        created=DEMO_AT,
        started=DEMO_AT,
        ended=DEMO_END,
    )
    wipe_scores(DEMO_EXEC)
    for mid, name, prov in MODELS:
        dims = DIMS[mid]
        for sid, _title, kind in SETS:
            if (mid, sid) in SKIP:
                continue
            score = dims.get(kind)
            if score is None:
                continue
            put_score(
                sid=f"ds-{mid}-{sid}",
                eid=DEMO_EXEC,
                mid=mid,
                name=name,
                provider=prov,
                did=sid,
                score=score,
                n=100,
            )


def seed() -> None:
    hold(True)
    try:
        for row in ROWS:
            put_dataset(row)
        demo()
        bench()
        replay_demo()
    finally:
        hold(False)


SB_JOB = "job-skillsbench-demo"
SB_AT = "2026-12-01T13:00:00+08:00"
SB_END = "2026-12-01T15:00:00+08:00"
RP_AT = "2026-12-01T16:00:00+08:00"
RP_END = "2026-12-01T16:20:00+08:00"
RP_SETS = ["view-sort", "view-1", "view-2", "view-3"]

BASE = {
    "testagent:1.0": {
        "software-engineering": 78.0,
        "industrial-physical-systems": 71.0,
        "natural-science": 66.0,
        "office-white-collar": 80.0,
        "finance-economics": 73.0,
        "mathematics-or-formal-reasoning": 69.0,
        "cybersecurity": 75.0,
        "media-content-production": 82.0,
    },
    "testagent:0.9": {
        "software-engineering": 70.0,
        "industrial-physical-systems": 63.0,
        "natural-science": 58.0,
        "office-white-collar": 72.0,
        "finance-economics": 65.0,
        "mathematics-or-formal-reasoning": 61.0,
        "cybersecurity": 67.0,
    },
}

SHIFT = {
    "qwen3-32b": 0.0,
    "deepseek-v3": 5.0,
    "glm-4.6": -4.0,
}

CASE_SHIFT = {
    "se-api": -6.0,
}

SKIP_CASES = {("testagent:1.0", "qwen3-32b", "math-opt")}

RP_ERRORS = {
    ("testagent:0.9", "view-1"): 3,
    ("testagent:1.0", "view-1"): 1,
    ("testagent:1.0", "view-sort"): 0,
    ("testagent:0.9", "view-sort"): 2,
    ("testagent:0.9", "view-2"): 1,
    ("testagent:0.9", "view-3"): 2,
    ("testagent:1.0", "view-2"): 0,
}

RP_OMIT = {("testagent:1.0", "view-3")}


def clamp(n: float) -> float:
    if n < 0:
        return 0.0
    if n > 100:
        return 100.0
    return n


def score_of(aid: str, mid: str, cid: str, mode: str) -> float | None:
    if (aid, mid, cid) in SKIP_CASES:
        return None
    dim = KIND.get(cid)
    base = BASE.get(aid, {}).get(dim) if dim else None
    if base is None:
        return None
    n = base + SHIFT.get(mid, 0.0) + CASE_SHIFT.get(cid, 0.0)
    if mode == "no-skill":
        n -= 8.0
    return clamp(n)


def bench() -> None:
    refs = [ModelRef(id=mid, name=name, provider=prov) for mid, name, prov in MODELS]
    put_job(
        Job(
            id=SB_JOB,
            suite="skillsbench",
            datasetIds=[cid for cid, _title, _dim in CASES],
            datasetNames=[title for _cid, title, _dim in CASES],
            models=refs,
            modelId=refs[0].id,
            modelName="、".join(item.name for item in refs),
            modelIds=[item.id for item in refs],
            modelNames=[item.name for item in refs],
            schedule=Schedule(kind="cron", cron="0 0 * * *", zone="Asia/Shanghai"),
            mode="later",
            cron="0 0 * * *",
            status="done",
            createdAt=SB_AT,
        )
    )
    for aid, _aname in AGENTS:
        for mid, name, prov in MODELS:
            for mode, _mname in MODES:
                eid = f"exec-sb-{slug(aid)}-{mid}-{mode}"
                put_exec(
                    eid=eid,
                    jid=SB_JOB,
                    task=f"task-sb-{slug(aid)}-{mid}-{mode}",
                    suite="skillsbench",
                    status="done",
                    models=[{"id": mid, "name": name, "provider": prov}],
                    created=SB_AT,
                    started=SB_AT,
                    ended=SB_END,
                    agent=aid,
                    mode=mode,
                )
                wipe_cases(eid)
                for cid, _title, _dim in CASES:
                    score = score_of(aid, mid, cid, mode)
                    if score is None:
                        continue
                    put_case(
                        sid=f"cs-{slug(aid)}-{mid}-{mode}-{cid}",
                        eid=eid,
                        mid=mid,
                        name=name,
                        provider=prov,
                        cid=cid,
                        score=score,
                    )


def replay_demo() -> None:
    refs = [ModelRef(id=mid, name=name, provider=prov) for mid, name, prov in MODELS]
    names = {row.id: row.title or row.id for row in ROWS}
    for aid, _aname in AGENTS:
        jid = replay_job(aid)
        put_job(
            Job(
                id=jid,
                suite="domain",
                datasetIds=list(RP_SETS),
                datasetNames=[names.get(did, did) for did in RP_SETS],
                models=refs,
                modelId=refs[0].id,
                modelName="、".join(item.name for item in refs),
                modelIds=[item.id for item in refs],
                modelNames=[item.name for item in refs],
                schedule=Schedule(kind="now"),
                mode="now",
                status="done",
                createdAt=RP_AT,
            )
        )
        for mid, name, prov in MODELS:
            model = ModelRef(id=mid, name=name, provider=prov)
            for did in RP_SETS:
                key = (aid, did)
                n = None if key in RP_OMIT else RP_ERRORS.get(key)
                metrics = None if n is None else Metrics(toolErrorCount=n)
                put_run(
                    Run(
                        id=f"run-rp-{slug(aid)}-{mid}-{did}",
                        jobId=jid,
                        datasetId=did,
                        model=model,
                        suite="domain",
                        status="done",
                        startedAt=RP_AT,
                        endedAt=RP_END,
                        metrics=metrics,
                    )
                )
