# Keep in sync with packages/kilo-vscode/src/shared/eval-suite.ts EVAL_DATASETS.

Kind = str

SETS: list[tuple[str, str, Kind]] = [
    ("mmlu", "MMLU", "knowledge"),
    ("gpqa_diamond", "GPQA-Diamond", "knowledge"),
    ("super_gpqa", "SuperGPQA", "knowledge"),
    ("qasc", "QASC", "knowledge"),
    ("sciq", "SciQ", "knowledge"),
    ("ceval", "C-Eval", "chinese"),
    ("cmmlu", "C-MMLU", "chinese"),
    ("gsm8k", "GSM8K", "math"),
    ("math_500", "MATH-500", "math"),
    ("aime24", "AIME-2024", "math"),
    ("aime25", "AIME-2025", "math"),
    ("aime26", "AIME-2026", "math"),
    ("mgsm", "MGSM", "math"),
    ("arc", "ARC", "reasoning"),
    ("commonsense_qa", "CommonsenseQA", "reasoning"),
    ("piqa", "PIQA", "reasoning"),
    ("siqa", "SIQA", "reasoning"),
    ("logi_qa", "LogiQA", "reasoning"),
    ("race", "RACE", "reasoning"),
    ("ifeval", "IFEval", "instruction"),
    ("ifbench", "IFBench", "instruction"),
    ("multi_if", "Multi-IF", "instruction"),
]

KINDS = ("knowledge", "chinese", "math", "reasoning", "instruction")
IDS = [row[0] for row in SETS]
