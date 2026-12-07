# Keep in sync with packages/kilo-vscode/src/shared/eval-agent.ts AGENT_DOMAINS.

DOMAINS: list[tuple[str, str]] = [
    ("software-engineering", "软件工程"),
    ("industrial-physical-systems", "工业与物理系统"),
    ("natural-science", "自然科学"),
    ("office-white-collar", "办公白领"),
    ("finance-economics", "金融经济"),
    ("mathematics-or-formal-reasoning", "数学与形式推理"),
    ("cybersecurity", "网络安全"),
    ("media-content-production", "媒体内容"),
]

CASES: list[tuple[str, str, str]] = [
    ("se-login", "登录权限用例生成", "software-engineering"),
    ("se-api", "支付接口契约补齐", "software-engineering"),
    ("ind-plc", "PLC 联锁回归", "industrial-physical-systems"),
    ("ind-scada", "SCADA 告警处理", "industrial-physical-systems"),
    ("sci-lab", "实验记录整理", "natural-science"),
    ("sci-sim", "物理仿真脚本", "natural-science"),
    ("off-mail", "周报邮件起草", "office-white-collar"),
    ("off-sheet", "报销表清洗", "office-white-collar"),
    ("fin-recon", "对账差异分析", "finance-economics"),
    ("fin-risk", "授信规则回归", "finance-economics"),
    ("math-proof", "证明步骤检查", "mathematics-or-formal-reasoning"),
    ("math-opt", "规划模型求解", "mathematics-or-formal-reasoning"),
    ("cy-scan", "依赖漏洞扫描", "cybersecurity"),
    ("cy-iam", "权限越权检查", "cybersecurity"),
    ("media-copy", "活动文案改写", "media-content-production"),
]

AGENTS: list[tuple[str, str]] = [
    ("testagent:1.0", "TestAgent 1.0"),
    ("testagent:0.9", "TestAgent 0.9"),
]

MODES: list[tuple[str, str]] = [
    ("with-skill", "SkillsBench · 带 Skill"),
    ("no-skill", "SkillsBench · 无 Skill"),
]

KIND = {cid: dim for cid, _title, dim in CASES}
AGENT_NAME = {aid: name for aid, name in AGENTS}
MODE_NAME = {mid: name for mid, name in MODES}
DOMAIN_NAME = {did: name for did, name in DOMAINS}


def slug(text: str) -> str:
    return text.replace(":", "-").replace("/", "-")


def replay_job(aid: str) -> str:
    return f"job-replay-{slug(aid)}"
