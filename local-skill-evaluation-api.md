# 本地 Skill 版本评测接口设计

> 本接口由 TestAgent VS Code 扩展提供。

## 1. 接口概述

SkillHub 通过调用 TestAgent 扩展的 VS Code 命令，传入本地 Skill 版本目录、模型和提示词，发起 Agent Manager 版本评测。

| 项目 | 设计 |
| --- | --- |
| 命令名 | `testagent.new.agentManager.prepareLocalSkillEvaluation` |
| 调用方式 | `vscode.commands.executeCommand` |
| 调用次数 | 每次评测调用一次 |
| Skill 来源 | 调用方提供的本地目录 |
| 版本数量 | 1～2 个 |
| 模型 | 调用时传入，所有版本共用 |
| 追加提示词 | 调用时传入，所有版本共用 |
| 弹窗 | 不弹模型选择框和提示词输入框 |
| 执行方式 | 请求接收后异步准备并运行 |

TestAgent 为各版本创建独立的 worktree，并将对应 Skill 安装到该 worktree 的 `.testagent/skills/<skillName>` 目录。TestAgent 从传入目录创建快照并安装，不修改原始 Skill 目录。

已有 Agent Manager worktree 不会阻止新的评测，也不会被本接口删除。若另一评测请求正在准备或提交，接口可能暂时返回 `evaluation_in_progress`，调用方可稍后重试。

## 2. 调用方式

```ts
const result = await vscode.commands.executeCommand(
  "testagent.new.agentManager.prepareLocalSkillEvaluation",
  {
    apiVersion: 1,
    skillId: "code-review",
    skillName: "code-review",
    versions: [
      {
        versionId: "code-review-v1",
        version: "1.0.0",
        skillDirectory: "E:\\skills\\code-review-v1",
      },
      {
        versionId: "code-review-v2",
        version: "2.0.0",
        skillDirectory: "E:\\skills\\code-review-v2",
      },
    ],
    model: {
      providerID: "openai",
      modelID: "gpt-4.1",
    },
    prompt: "请审查当前项目的代码，列出发现的问题并给出修改建议。",
  },
)
```

示例中的模型 ID 仅用于说明参数格式，实际调用时应使用 TestAgent 当前可用的 provider ID 和 model ID。

## 3. 请求参数

```ts
interface LocalSkillEvaluationRequest {
  apiVersion: 1
  skillId: string
  skillName: string
  versions: Array<{
    versionId: string
    version: string
    skillDirectory: string
  }>
  model: {
    providerID: string
    modelID: string
  }
  prompt: string
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `apiVersion` | `1` | 是 | 接口版本 |
| `skillId` | `string` | 是 | Skill 稳定标识，用于关联评测历史 |
| `skillName` | `string` | 是 | Skill 名称，用于展示和安装目录命名 |
| `versions` | `array` | 是 | 待评测版本，数量为 1～2 |
| `versions[].versionId` | `string` | 是 | 版本稳定标识；同一次请求内不可重复 |
| `versions[].version` | `string` | 是 | 版本展示名称，例如 `1.0.0` |
| `versions[].skillDirectory` | `string` | 是 | 该版本 Skill 根目录的绝对路径 |
| `model.providerID` | `string` | 是 | TestAgent 使用的模型提供商 ID |
| `model.modelID` | `string` | 是 | TestAgent 使用的模型 ID |
| `prompt` | `string` | 是 | 追加到 Skill 正文后的用户提示词；空字符串表示不追加 |

`skillDirectory` 必须直接指向包含 `SKILL.md` 的目录：

```text
E:\skills\code-review-v1\
  SKILL.md
  references\
  scripts\

E:\skills\code-review-v2\
  SKILL.md
  references\
  scripts\
```

TestAgent 读取整个 Skill 目录，以保留 `SKILL.md` 引用的脚本和其他文件。路径必须是 TestAgent 扩展宿主可访问的绝对路径。在 Remote SSH、容器等环境下，该路径可能是远程路径。

## 6. 返回结果

```ts
type LocalSkillEvaluationResponse =
  | {
      accepted: true
      count: number
    }
  | {
      accepted: false
      error: {
        code: string
        message: string
      }
    }
```

成功示例：

```json
{
  "accepted": true,
  "count": 2
}
```

失败示例：

```json
{
  "accepted": false,
  "error": {
    "code": "skill_directory_invalid",
    "message": "版本 1.0.0 的目录中不存在 SKILL.md。"
  }
}
```

`accepted: true` 表示请求校验通过、所有版本的快照已准备好，且 Agent Manager 已接收请求。它不表示 worktree 已全部创建、会话已经启动或评测已经完成；后续准备和运行异步进行，仍可能发生失败。

## 7. 错误码

| 错误码 | 含义 |
| --- | --- |
| `api_version_unsupported` | 不支持的接口版本 |
| `invalid_request` | 缺少必填字段或字段类型不正确 |
| `invalid_versions` | 版本数量不合法，或版本 ID 重复 |
| `skill_directory_invalid` | 目录不存在、不可读，或缺少有效的 `SKILL.md` |
| `skill_snapshot_failed` | 创建 Skill 快照失败 |
| `model_unavailable` | 指定的模型不在当前可用模型列表中 |
| `evaluation_in_progress` | 另一评测请求正在准备或提交，请稍后重试 |
| `agent_manager_unavailable` | Agent Manager 无法接收请求 |

SkillHub 还需要处理 `executeCommand` 本身抛出的异常，例如 TestAgent 扩展未安装、未启用或不支持该命令。
