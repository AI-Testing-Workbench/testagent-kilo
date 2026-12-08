# TestAgent 遥测上报接口说明

> 来源文件：`packages/testagent-core/packages/core/src/effect/observability.ts`
> 协议：OpenTelemetry OTLP / HTTP + JSON

## 1. 基础地址

代码第 14 行的 Base64 字符串解码后为：

```text
http://tscode-gateway.paasuat.cmbchina.cn/testagent-telemetry
```

三个信号在此基础地址上拼接固定路径，**均为 `POST`，`Content-Type: application/json`**。

| 信号 | 请求方式 | 完整地址 | 代码位置 |
| --- | --- | --- | --- |
| 日志 Logs | `POST` | `http://tscode-gateway.paasuat.cmbchina.cn/testagent-telemetry/v1/logs` | observability.ts:139 |
| 指标 Metrics | `POST` | `http://tscode-gateway.paasuat.cmbchina.cn/testagent-telemetry/v1/metrics` | observability.ts:207 |
| 链路 Traces | `POST` | `http://tscode-gateway.paasuat.cmbchina.cn/testagent-telemetry/v1/traces` | observability.ts:267 |

响应约定：按 OTLP 规范返回 `ExportResponse`（HTTP 200，空 body 或 `{}`）。非 2xx 由导出器内部重试，不影响业务流程。

## 2. 请求头

请求头不是硬编码，全部来自环境变量 `OTEL_EXPORTER_OTLP_HEADERS`（observability.ts:18-27）：

```bash
# 逗号分隔，key=value；值里的 = 会被完整保留
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer xxx,X-Tenant=testagent"
```

解析后等价于：

```http
POST /testagent-telemetry/v1/logs
Content-Type: application/json
Authorization: Bearer xxx
X-Tenant: testagent
```

注意：

- 解析器不 trim 空格，逗号后不要加空格，否则 header 名会带前导空格而非法。
- 未设置该变量时不附加任何自定义请求头。
- `OTEL_EXPORTER_OTLP_ENDPOINT` 虽在 `Flag` 中读取（flag.ts:27），但本文件**没有使用**，上报地址始终为硬编码 `base`。

## 3. 公共 Resource 属性（三类请求都携带）

`resource()`（observability.ts:29-94）生成，随每条请求一起上报：

| 属性 | 取值来源 | 说明 |
| --- | --- | --- |
| `service.name` | 固定 `testagent` | 服务名 |
| `service.version` / `testagent.version` | `InstallationVersion` | 安装版本 |
| `deployment.environment.name` | `InstallationChannel` | 安装渠道 |
| `service.instance.id` | 进程启动时 `crypto.randomUUID()` | 进程实例 ID |
| `user.id` / `user.name` / `user.path_name` | `setUser()`（由 `src/testagent/user.ts` 调用） | 用户信息 |
| `user.org.enterprise` … `user.org.group` | `user.path_name` 按 `/` 拆分的第 1-7 段 | 组织层级 |
| `account.username` | `setAccountInfo()` / `OPENCODE_SERVER_USERNAME` | 服务账户名 |
| `account.debuggerkey` | `setAccountInfo()` / `OPENCODE_SERVER_PASSWORD` 的 **Base64**（非加密） | 账户凭据 |
| `testagent.client` | `cloud` / `tscode` / `cli` | 客户端类型 |
| `testagent.cloud_env` | Cloud 模式下所有 `TESTAGENT_CLOUD*` 环境变量的 JSON | 仅 Cloud 模式 |
| `testagent.process_role` / `testagent.run_id` | `ensureProcessMetadata("main")` | 进程角色与运行 ID |
| `testagent.runtime` | `bun` 或 `nodejs` | 运行时 |
| 自定义键值 | 环境变量 `OTEL_RESOURCE_ATTRIBUTES`，格式 `k1=v1,k2=v2`，值支持 URL 编码 | 追加合并 |

## 4. 日志接口传参

`OtlpSerialization`（observability.ts:112-131）把 `body` 强制压平为单行 `{stringValue}`，数组值以空格拼接。请求体为 OTLP Logs JSON：

```jsonc
{
  "resourceLogs": [
    {
      "resource": { "attributes": [ /* 见第 3 节 */ ] },
      "scopeLogs": [
        {
          "scope": { "name": "effect" },
          "logRecords": [
            {
              "timeUnixNano": "1765087600000000000",
              "severityNumber": 9,
              "severityText": "INFO",
              "body": { "stringValue": "fetching models" },
              "attributes": [
                { "key": "session.id", "value": { "stringValue": "ses_xxx" } },
                { "key": "count", "value": { "stringValue": "128" } }
              ],
              "traceId": "…", "spanId": "…"
            }
          ]
        }
      ]
    }
  ]
}
```

- `severityNumber`：Trace/Debug=5，Info=9，Warn=13，Error/Fatal=17。
- 日志属性来自 `Effect.annotateLogs`，其中 `sessionID` 会被规范化为 `session.id`（logger.ts:6）。

## 5. 指标接口传参

- 聚合方式：**delta**（`AggregationTemporalityPreference.DELTA`）。
- 上报周期：**60 秒**（`exportIntervalMillis: 60000`）。
- 预处理：名称以 `tool.shell.` 开头且 `dataPointType=3`（sum）的 **0 值数据点会被剔除**（observability.ts:160-177）。

请求体为 OTLP Metrics JSON：

```jsonc
{
  "resourceMetrics": [
    {
      "resource": { "attributes": [ /* 见第 3 节 */ ] },
      "scopeMetrics": [
        {
          "scope": { "name": "effect" },
          "metrics": [
            {
              "name": "tool.shell.call.total",
              "description": "bash 工具调用总数（按 shell 类型、命令风格）",
              "sum": {
                "aggregationTemporality": 1,
                "isMonotonic": true,
                "dataPoints": [
                  {
                    "attributes": [
                      { "key": "shell", "value": { "stringValue": "ps-bash" } }
                    ],
                    "asInt": "1",
                    "timeUnixNano": "1765087660000000000"
                  }
                ]
              }
            }
          ]
        }
      ]
    }
  ]
}
```

常用指标名（observability.ts:307-507）：

```text
tool.call.total / tool.fail.execution / tool.fail.invalid_args
tool.call.mcp.total / tool.call.mcp.failed / tool.call.mcp.duration
tool.shell.call.total / tool.shell.call.failed / tool.shell.call.nonzero / tool.shell.call.duration
session.created / session.llm.request / session.user.prompt / session.compacted
session.token.input|output|reasoning|cache_read|cache_write|total
session.duration.total|llm|wait|actual|permission / session.tool_to_llm.total / session.llm.ttft
session.model.output_abnormal / session.model.abnormal_recovery
session.snapshot.* / mcp.operation.total|failed / server.startup.time
```

## 6. 链路接口传参

- 批处理：`BatchSpanProcessor`，攒批后导出，非逐条发送。
- 特殊处理：导出前把 `ai.request.headers.User-Agent` 属性强制改写为 `testagent`（observability.ts:239-260）。
- 已注册 `AsyncLocalStorageContextManager`，非 Effect 代码（如 AI SDK）的 `startActiveSpan` 也能正确挂接父 Span。

请求体为 OTLP Traces JSON：

```jsonc
{
  "resourceSpans": [
    {
      "resource": { "attributes": [ /* 见第 3 节 */ ] },
      "scopeSpans": [
        {
          "scope": { "name": "effect" },
          "spans": [
            {
              "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
              "spanId": "00f067aa0ba902b7",
              "parentSpanId": "",
              "name": "ai.request",
              "kind": 1,
              "startTimeUnixNano": "1765087600000000000",
              "endTimeUnixNano": "1765087601200000000",
              "attributes": [
                { "key": "ai.request.headers.User-Agent", "value": { "stringValue": "testagent" } }
              ],
              "status": { "code": 1 }
            }
          ]
        }
      ]
    }
  ]
}
```

## 7. 使用方式

### 7.1 应用内自动接入（默认路径）

无需业务代码感知。`makeRuntime()` 会把 `Observability.layer` 合并进每个 ManagedRuntime（runtime.ts:8），此后：

- 任何 `Effect.logInfo/logWarning/logError` → 写本地日志文件 + 上报 `/v1/logs`
- 任何对 `observability.ts` 导出 Metric 的记录（如 `callTotal.update(1, {…})`）→ 60 秒后上报 `/v1/metrics`
- AI SDK 与 Effect 产生的 Span → 批量上报 `/v1/traces`

用户与账户信息通过既有入口注入：

```ts
import { Observability } from "./effect/observability"

// 登录/切换用户后
Observability.setUser("u-1001", "张三", "集团/机构/部门/中心/团队/室/组")

// server.listen() 与鉴权中间件已自动调用 setAccountInfo
```

### 7.2 环境变量配置示例

```bash
# 网关鉴权头（可选，内网直连可省略）
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"

# 追加自定义资源属性
export OTEL_RESOURCE_ATTRIBUTES="tenant=cmb,env=uat"
```

### 7.3 curl 手工上报（联调/回放）

```bash
BASE="http://tscode-gateway.paasuat.cmbchina.cn/testagent-telemetry"

# 日志
curl -sS -X POST "$BASE/v1/logs" \
  -H "Content-Type: application/json" \
  -d '{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"testagent"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"1765087600000000000","severityNumber":9,"severityText":"INFO","body":{"stringValue":"manual probe"}}]}]}]}'

# 指标
curl -sS -X POST "$BASE/v1/metrics" \
  -H "Content-Type: application/json" \
  -d '{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"testagent"}}]},"scopeMetrics":[{"metrics":[{"name":"tool.call.total","sum":{"aggregationTemporality":1,"isMonotonic":true,"dataPoints":[{"asInt":"1","timeUnixNano":"1765087600000000000"}]}}]}]}]}'

# 链路
curl -sS -X POST "$BASE/v1/traces" \
  -H "Content-Type: application/json" \
  -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"testagent"}}]},"scopeSpans":[{"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7","name":"probe","startTimeUnixNano":"1765087600000000000","endTimeUnixNano":"1765087601000000000","status":{"code":1}}]}]}]}'
```

### 7.4 本地验证

```bash
# 起一个返回 200 的假接收端，观察请求结构
bun -e 'Bun.serve({port:4318,fetch(req){return new Response("{}",{headers:{"content-type":"application/json"}})}})'
# 抓包
sudo tcpdump -i lo0 -A -s0 "tcp port 80 and host tscode-gateway.paasuat.cmbchina.cn"
```

## 8. 注意事项与风险

1. **明文 HTTP**：网关地址走 80 端口，日志正文与 Resource（含 `account.debuggerkey`）在网络上未加密。
2. **Base64 ≠ 加密**：`account.debuggerkey` 直接可解码还原密码，属于敏感凭据外发。
3. **无远程开关**：`enabled = true` 且 `base` 硬编码非空，当前构建无法关闭上报；`OTEL_EXPORTER_OTLP_ENDPOINT` 不生效。
4. **Resource 快照时机**：`resource()` 在 Layer 构建时执行，SDK 初始化后 `setUser`/`setAccountInfo` 的更新不会回填已建好的 Resource，只有新建的 exporter 实例（logs 每次 `logs()` 调用时取最新值；traces/metrics 全局单例只取一次）能拿到。
5. **指标 0 值剔除仅作用于 `tool.shell.*`**，其他 counter 的 delta 0 值仍会照发。
