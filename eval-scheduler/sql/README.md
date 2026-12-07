# 评测结果表

本地开发用 SQLite；生产用 MySQL 8。调度启动时会对 SQLite 执行建表，并写入 builtin / SkillsBench mock 供模型评测页和 agent 评测页展示。

| 文件 | 用途 |
| --- | --- |
| `sqlite/eval_scores.sql` | 本地 `data/eval.db` 追加结果表。 |
| `mysql/eval_scores.sql` | 生产已有 `jobs` 时，只追加结果表。 |
| `mysql/schema.sql` | 生产空库一次性建全套：`datasets` / `jobs` / `runs` + 结果表。 |
| `mysql/session_stats.sql` | 已有库只补 `session_stats`。 |
| `mysql/eval_models.sql` | 已有库只补评测模型登记表。 |

生产：

```sql
SOURCE mysql/schema.sql;
```

已有库只补结果表：

```sql
SOURCE mysql/eval_scores.sql;
```
已有库只补链路指标表：

```sql
SOURCE mysql/session_stats.sql;
```
已有库只补评测模型表：

```sql
SOURCE mysql/eval_models.sql;
```

已有库补回放节点列（TDSQL/MySQL 人工执行；SQLite 启动时 `migrate()` 自动补）：

```sql
ALTER TABLE datasets ADD COLUMN message_ids JSON NULL COMMENT '一次扫描沉淀的全部回放 messageId，空则按数据集×模型各一条 run';
ALTER TABLE runs ADD COLUMN message_id VARCHAR(64) NULL COMMENT '回放节点；空则用数据集 message_id';
```
