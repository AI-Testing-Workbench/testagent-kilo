# 配置热重载（Config Hot Reload）设计文档

> 适用范围：testagent-core（`packages/testagent-core/packages/opencode`）后端 + kilo-vscode 扩展
> 对照版本：opencode v2.5.1（`packages/core` 服务端，见第 8 节）
> 最后更新：2026-12-11

## 1. 目标与范围

服务端按已加载的实例目录处理配置变更，无需重启实例。不同变更的生效时点不同：例如，插件可以先登记变更，等该目录的会话空闲后再加载。

- JSON/JSONC（可带注释的 JSON）配置：`opencode.json(c)`、`testagent.json(c)`、`config.json`。项目监听范围从实例目录向上到工作树根，另有全局和显式配置来源。
- Markdown 配置源：`agent(s)/**/*.md`、`mode(s)/*.md`、`command(s)/**/*.md`、`skill(s)/**/SKILL.md`
- 本地服务端插件入口：`plugin(s)/*.{ts,js}` 的新增、修改和删除
- 运行时注入字段延续：`plugin_status`（插件页「已加载插件」）

明确**不在范围**（见第 7 节边界情况）：语言服务器协议（LSP）配置、`skills.urls` 远程源、插件间接依赖的源码热替换、环境变量注入。

## 2. 总体架构

```
┌──────────────────────────── 服务端（每实例一套） ────────────────────────────┐
│  roots() 监听目录集：全局(~/.config/testagent、~/.config/opencode、managed、  │
│    ~/.opencode/.testagent/.claude/.agents、OPENCODE_CONFIG(_DIR)) +          │
│    项目 directory→worktree 每层 ×（根 + 4 个 md 目录）+ skills.paths 动态目录 │
│  监听器：fs.watch(父目录+basename 白名单) → JSON；                            │
│         @parcel/watcher 递归(降级 fs.watch recursive) → md/plugin 源          │
│  文件事件合并；全局写入主动通知。两者进入同一目录的串行处理队列。             │
│    ├─ 比较各来源的快照：设置相同则跳过；语法错误不当作删除。                 │
│    ├─ 按域刷新：命令、技能等缓存失效；MCP 按服务名应用差异。                 │
│    ├─ 插件变更交给该目录的服务端调度，不销毁实例。                           │
│    └─ 发布 config.updated {directory, mcp, provider, plugin}。                │
└──────────────────────────────────────────────────────────────────────────────┘
                                      │ 服务器发送事件（SSE：/event、/global/event）
                                      ▼
┌──────────────────────────── 扩展端（KiloProvider） ──────────────────────────┐
│  config.updated → 过滤目录 → 重取配置、代理、技能和命令；                     │
│                   按 mcp/provider 标志重取服务状态或模型提供商列表。         │
│  global.config.updated（reason: "plugin-status"）→ 重取该目录的插件状态配置。 │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 3. 服务端实现细节

### 3.1 关键文件

| 文件 | 职责 |
|---|---|
| `src/testagent/config-watch.ts` | 热重载核心（监听、防抖、快照、串行化、扇出、事件） |
| `src/project/bootstrap.ts` | 每实例挂载 ConfigWatch（`testagent_change`） |
| `src/config/config.ts` | 按来源保留最近的有效配置；全局写入通知各已加载目录；缓存重建时回填 `plugin_status` |
| `src/testagent/plugin-reload.ts` | 合并插件变更，在目标目录可安全重载时刷新插件和相关缓存 |
| `src/plugin/index.ts` | 插件加载完成后登记状态 |
| `src/provider/provider.ts` | 新增 `reload()` |
| `src/command/index.ts` | 遮蔽留痕 + `command state built` 指纹日志 |
| `src/mcp/index.ts` | 模型上下文协议（MCP）服务的差量更新、强制重连，以及运行时注册和连接的生命周期 |

### 3.2 监听白名单与域映射

```ts
names   = ["opencode.json","opencode.jsonc","testagent.json","testagent.jsonc","config.json"]
          // OPENCODE_CONFIG 的 basename 动态并入
mdRoots = [".opencode", ".testagent", ".claude", ".agents"]
域映射   agent|agents|mode|modes → agent；command|commands → command；
         skill|skills(**/SKILL.md) → skill；plugin|plugins(*.{ts,js}) → plugin
```

### 3.3 域扇出矩阵

| 变更 | reload 动作 |
|---|---|
| JSON/JSONC 设置变化，或有效配置文件增删 | 使配置缓存失效，刷新代理、命令和技能 |
| `mcp` 字段变化 | 另执行 `MCP.reconcile()`；命令缓存也要刷新，因为 MCP 提示词会列为斜杠命令 |
| `provider`、`enabled_providers`、`disabled_providers`、`model`、`small_model` | 另执行 `Provider.reload()` |
| 插件相关字段（`plugin`、`plugin_enable`、`plugin_debug`、`goal`、`langfuse`）或 `plugin(s)/*.{ts,js}` 变化 | 向该目录的服务端调度器登记变更；`plugin: true` 不代表已加载成功 |
| `agent` 或 `mode` 的 Markdown 文件 | `agent.reload()` |
| 命令 Markdown 文件 | `command.reload()` |
| 技能 Markdown 文件 | `skill.reload()` 和 `command.reload()`，使技能同时出现在斜杠命令列表中 |

自动更新 MCP 时，先用该目录通过 `MCP.add` 注册的运行时配置覆盖同名磁盘项，再按服务名比较有效配置。新增或修改的启用项建立新连接；删除项关闭连接并移除状态，禁用项关闭连接并保留 `disabled` 状态。未变项保留原客户端和工具列表。即使磁盘上的同名项被修改、禁用或删除，运行时覆盖仍然有效。

自动更新与手动强制重载按目录串行。等待中的请求可以合并，其中有强制请求就按强制处理。每个调用都等到包含自己请求的那轮处理结束，不会因为已排队就返回成功。若执行中的重载被取消，服务端释放执行权并关闭尚未交给实例管理的连接或传输，后续请求仍可继续。重载结束不代表所有外部服务都已连通，应查看各服务状态。

### 3.4 事件定义（客户端 SDK 类型 `EventConfigUpdated`）

```ts
BusEvent.define("config.updated", Schema.Struct({
  directory: Schema.String, mcp: Schema.Boolean,
  provider: Schema.Boolean, plugin: Schema.Boolean,
}))
```

### 3.5 快照与全局写入

每个目录按规范化文件路径保存上次已处理的快照。JSON/JSONC 比较解析后的对象，忽略顶层 `$schema`、注释、空白和对象键顺序；Markdown 和本地插件源比较文本。只改格式或由加载器补写 `$schema` 不触发刷新。比较的是**当前快照**，不是历史写入清单：从 A 改成 B，再改回 A，第二次修改也会生效。

**删除和语法错误是两种结果。** 文件被删除时，移除这个来源的快照，合并配置回退到其他来源或默认值。文件尚在但 JSONC 无法解析时（包括编辑中的空文件），保留该来源上次有效的设置，不因它发事件，也不阻塞同批其他有效变更。修复后再与上次有效快照比较。

`PATCH /global/config` 实际写盘后，`updateGlobal` 通知各已加载目录，并等待它们处理本次写入后才返回，无需全局销毁实例。通知和文件监听共用各目录的队列与快照，同一次保存不会因为两条路径而重复重连 MCP。若某目录的插件需等会话空闲，此处等待的是调度请求被接纳，不是插件已加载完成。

### 3.6 运行时字段延续（plugin_status）

`plugin_status` 是加载器记录的运行时结果，不是磁盘设置。`config.setPluginStatus` 按目录登记结果，配置缓存重建时回填；在下一次插件重载完成前，面板仍可显示上次结果。

### 3.7 开关

```bash
TESTAGENT_DISABLE_CONFIG_WATCH=true   # 关闭磁盘监听，不关闭全局写入通知或手动重载接口
```

## 4. 扩展端实现细节

### 4.1 事件消费

`config.updated` 是读取通知，不是重载指令。`KiloProvider` 只接受与当前面板目录匹配的事件，清除该目录的命令列表缓存，重新获取合并配置、代理、技能和命令。`mcp` 为真时再取 MCP 状态，`provider` 为真时再取模型提供商列表。此路径不调用任何重载端点，也不销毁实例。

### 4.2 插件变更与完成通知

服务端按目录合并插件变更。该目录有运行中或等待重试的会话时，只登记请求；等实际任务结束且目录空闲，再按最新配置重载。重载与新任务进入互斥，不需要终止会话或销毁实例，也不依赖扩展在线或定时轮询。

扩展不对 `plugin: true` 发起第二次重载。插件加载完成后，服务端更新 `plugin_status`，沿用 `global.config.updated` 通知（`properties` 含 `directory` 和 `reason: "plugin-status"`）。扩展据此重取该目录的配置，展示实际加载结果。

自动变更所在的批次完成后，服务端通过同一事件发送 `reason: "hot-reload-complete"`。VS Code 仅在目录匹配时弹出一次“TestAgent 配置已自动重载”，不再请求数据。等待空闲期间合并的保存共用一条通知；初始化、无实质变化的保存和单纯手动重载不产生这条通知。

### 4.3 Windows 盘符统一

- 服务端：`AppFileSystem.resolve` 规范化实例目录；Windows 上的文件快照键忽略大小写，盘符写法不同不会把同一文件当成两个来源。
- 扩展端：`KiloProvider` 按平台路径语义匹配事件目录，`trackDirectory` 也用路径比较区分工作树与根目录。其他目录的 `config.updated` 不刷新当前面板；浏览器服务也会按目录过滤 `server.instance.disposed`。

## 5. 测试与验证

### 5.1 config-watch 集成测试

`test/testagent/config-watch.test.ts` 包含配置文件增删改、代理与命令 Markdown、技能的斜杠命令投影、MCP/提供商/插件事件标志、本地插件文件新增，以及 `plugin_status` 跨缓存重建的场景。快照相关用例区分还原旧内容、删除覆盖文件、语法错误与同批有效修改，以及全局写入后的重复文件通知。

### 5.2 验收观察点

| 操作 | 应观察到的行为 |
|---|---|
| 加载两个目录后保存全局配置，再读取两个目录 | 写入返回时两者均已处理变更；随后相同的文件通知不再触发重连 |
| 自动更新一个 MCP 服务，再在其中一个目录手动重载 | 自动更新保留未变连接；手动操作只强制刷新目标目录，仍使用运行时注册的配置 |
| 会话运行时连续修改插件配置，再让该目录空闲 | 会话不因配置变更被销毁；实际加载结果通过 `plugin-status` 通知读取，而不是由 `plugin: true` 推断 |
| 手动重载遇到缺失端点、服务端错误或断开连接 | 扩展报告失败，不以销毁实例重试 |

## 6. 手动 reload 命令与自动热重载的关系

| 入口 | 行为 | 与自动链路的协同 |
|---|---|---|
| `/reload-skills`（斜杠命令或命令面板） | 只对目标目录发一次 `POST /skill/reload`，后端同时刷新技能、命令和代理 | 与文件监听使用同一份快照；没有文件变更时保留插件注册的命令，不触发新的配置保存事件 |
| `/reload-mcp`（斜杠命令或命令面板） | 对目标目录调用 `POST /mcp/reload`。后端在强制重连前确认目录空闲，重连后使服务端命令列表失效 | 配置未变时仍强制刷新连接和提示词；保留运行时注册，不调用 `instance.dispose` |
| 外部插件直接调用 | `testagent.new.reloadSkills`、`testagent.new.reloadMcp` 以及四个既有 `POST` 路径均保留；可继续单独调用 `/command/reload`、`/agent/reload` | 不要求改名、换端点，也无需在 `/skill/reload` 后再补发其他请求 |
| 自动 MCP 更新 | 服务端执行 `MCP.reconcile()` | 按服务名比较，与手动强制重载共用同一目录的队列 |

手动接口仍返回带布尔字段 `success` 的对象。成功后第一次读取命令列表就能看到该次刷新结果。对已经加载的本地配置，手动刷新也会检查 `{file:...}` 和 `{env:...}` 展开后的值，而不只比较主文件文本。目标目录有任务运行或等待重试时，强制 MCP 重连不执行；若从插件钩子重入、等待自身完成会造成阻塞，则不报告成功。外部调用方应检查 `success`，不要只检查 HTTP 状态。定向接口不存在或不支持该方法（HTTP 404/405）时扩展提示升级服务端；不回退到 `instance.dispose`。

## 7. 边界情况与已知限制

| 场景 | 行为 | 说明 |
|---|---|---|
| 面板保存 MCP 配置 | 项目直接写盘仅确认保存，实际状态由该目录的 `config.updated` 刷新；全局写入等待已加载目录处理 | 两条保存路径都不额外调用 `POST /mcp/reload` |
| 修改本地插件入口或间接依赖 | 监听目录内的 `.ts`、`.js` 入口内容变化会触发调度；服务端按入口内容摘要导入 | 只改入口所导入的其他文件，不保证触发更新或绕过其模块缓存 |
| LSP 配置 | 不在本次热重载范围 | `config.updated` 不要求重启语言服务器 |
| `skills.urls` 远程源 | 不监听 | 网络源按原机制 |
| `OPENCODE_CONFIG_CONTENT` | 不监听 | 进程级注入 |
| 工作树根之上的祖先目录 | 不作为项目目录监听 | 单独配置的全局或显式来源按各自的根处理 |
| 非法 JSONC 中间态 | 保留该来源最近的有效值；其他来源仍可更新 | 不把解析失败当作文件已删除，见第 3.5 节 |
| 同一修改经 `fs.watch` 和 Parcel 重复上报 | 在同一目录内按规范路径和快照去重 | 不跨实例吞掉通知 |
| `skills.paths` 移除 | 原目录可能仍被监听，直到实例释放 | 当前只增补新目录的监听 |
| 多实例共享全局配置 | 每个已加载目录处理自己的变更并按需发事件 | 扩展只重取匹配目录的视图 |
| 正在执行工具调用的 MCP 连接被替换 | 未变服务保留连接；被替换服务的在途调用可能失败 | 重连不会自动重放已发出的工具调用 |
| 事件粒度 | `config.updated` 的布尔标志表示变更域，插件加载结果另行通知 | 客户端读取服务端状态，不反向触发重载 |
| 新增事件字段 | 需用 `./script/generate.ts` 重新生成 SDK | 本次插件完成通知沿用已有事件 |
| 启动与挂载监听 | 先建立快照，挂载时补扫 | 监听的是配置状态，不是每次中间写入的流水记录 |

## 8. 与 opencode v2 的差异

### 8.1 配置与监听

对照的是 [opencode v2.5.1 的服务端源码](https://github.com/anomalyco/opencode/tree/v2.5.1/packages/core/src)（提交 `d98c6c18`），不是所有 v2 客户端或后续版本。

| 维度 | opencode v2 | testagent 当前 |
|---|---|---|
| 配置载体 | `Location`（目录上下文）持有按优先级排列的配置条目 | 每个实例通过 `ScopedCache` 缓存合并配置，失效后按需重建 |
| 变更检测 | 重新发现并加载来源，深比较条目和兼容目录列表，并非只比较一个合并对象 | 先比较该目录各来源的快照；JSON/JSONC 比设置值，再按变化的字段刷新服务 |
| 并发控制 | 滑动队列合并文件事件，用信号量串行重载 | 文件事件在 150 毫秒窗口内合并，与主动写入通知共用目录队列；该窗口不是生效时限 |
| 监听拓扑 | `RcMap` 按引用共享相同订阅，并按监听计划增删 | 各实例独立监听；可增补 `skills.paths`，移除时不立即撤销监听 |
| 事件与消费 | 配置事件载荷为空，目录在事件上下文中；各域可订阅配置或文件变化 | `config.updated` 带 `directory` 和三个布尔标志；扩展按第 4 节重取视图 |
| 远程配置 | `WellKnown` 来源参与重新加载，可定期刷新 | 此处的文件监听只覆盖本地来源 |

### 8.2 功能覆盖

| 能力 | v2 | testagent |
|---|---|---|
| 代理、命令、技能、提供商 | 由各域的配置观察器刷新，不等于每项都只按值差量更新 | 由第 3.3 节的对应缓存处理；技能或 MCP 提示词变化也刷新斜杠命令列表 |
| MCP 服务 | [上游 MCP 用例](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/test/mcp/config.test.ts)区分按名重连与运行时增删 | 自动按名比较并保留运行时覆盖；手动命令强制刷新目标目录 |
| 本地指令文件 | 有指令配置观察器 | 构建提示词时读取本地指令内容，不靠 `config.updated` 通知 |
| 其他配置域 | 格式化、网页搜索、会话压缩、Shell 和策略等有各自的配置处理入口 | 这些域、运行时标志和 LSP 不属于本次定向重载范围，不能据此推断都需要重启 |
| 服务端插件 | [插件注册表](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin.ts)按有序插件的标识和修订保留未变前缀，逆序清理旧后缀，再按顺序激活新后缀 | 在该目录空闲时重新加载插件及相关缓存，不销毁实例；不是 v2 的按修订切换 |
| 插件源码 | [上游插件用例](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/test/plugin/supervisor-reload.test.ts)包含仅修改被导入文件后的重载 | 本地服务端入口按内容摘要导入，不跟踪完整的传递依赖图 |

### 8.3 结论

v2.5.1 提供 `awaitActivation` 让使用方等待插件激活；testagent 则等目录空闲后才重载插件，以 `plugin-status` 通知完成。两者都不靠重启实例来应用变更，但这不等于插件可以逐个原子替换，也不保证已发出的工具调用不受连接替换影响。

## 9. 变更文件索引

```
packages/testagent-core/packages/opencode/
├── src/testagent/config-watch.ts        # 新增：热重载核心
├── src/testagent/plugin-reload.ts       # 按目录合并插件请求，等待会话空闲
├── src/project/bootstrap.ts             # 挂载（testagent_change）
├── src/config/config.ts                 # 有效配置回退、全局写入通知与 plugin_status 延续
├── src/plugin/index.ts                  # 插件作用域重载与状态登记
├── src/plugin/loader.ts                 # 本地服务端入口按内容摘要导入
├── src/provider/provider.ts             # Provider.reload
├── src/command/index.ts                 # 诊断日志
├── src/mcp/index.ts                     # 按服务名更新、目录内强制重载与取消清理
├── test/fixture/config.ts               # TestConfig mock 补齐
├── test/testagent/config-watch.test.ts  # 配置监听与全局写入集成用例
└── test/testagent/mcp-reload.test.ts    # MCP 连接生命周期与并发用例

packages/kilo-vscode/src/
├── KiloProvider.ts                      # 同目录事件只读刷新、定向手动重载与错误反馈
└── services/...                         # 2 处 disposed 过滤盘符修复

packages/sdk/js/src/v2/gen/              # SDK regen（EventConfigUpdated）
.changeset/config-hot-reload.md          # minor changeset
```
