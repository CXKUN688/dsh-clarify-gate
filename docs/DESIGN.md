# Clarify Gate · 设计说明

> 这是插件落地前的原始设计稿，保留了取舍推理、判定模型、分期与风险评估。
> 与实现有意不同之处：第 10 节的分期在交付时被合并为一次性落地（P0 静态兜底 + L1/L2/L3 同时上线）。

---

## 0. 一句话结论

不是"多问"，是"**在有副作用的分支点上问**"。

一个每句话都反问的 agent 和一个从不反问的 agent 一样失败。所以这个插件的核心不是提问频率，
而是一套 **判定 → 拦截 → 提问 → 放行** 的闸门逻辑。

---

## 1. 现状为什么失效（必须先承认这个前提）

当前生效的行为契约里，明确写着这类指令：

- `Do not ask for authorization, scope, or direction.`
- `Missing details: fill [placeholders] and continue. Do not ask back.`
- `One complete outcome per turn: numbered steps or code blocks. Do not loop, do not ask follow-ups.`

也就是说，**"埋头苦干"不是我随机犯的毛病，是被写死的默认策略**。
它解决了"空转/踢皮球"的问题，但代价是：方向错了也照做，返工成本由你承担。

推论（决定架构）：

> **只加一段提示词，压不过已经写死的强指令。**
> 提示词层是必要的（让我知道该问什么、怎么问），但必须有**运行时硬门控**兜底。

这是本方案最关键的一条设计判断。如果只做提示词，大概率第三轮就退化回老样子。

---

## 2. 设计原则

| # | 原则 | 说明 |
|---|---|---|
| 1 | 问的成本 < 做错的成本 | 只在"返工成本高于一轮对话"时拦 |
| 2 | 明确的活不打断 | 用户给了路径/命令/版本/验收 → 直接干 |
| 3 | 侦察永远放行 | 读文件、搜代码、看日志本身就是在消歧，不该拦 |
| 4 | 可撤销 | 用户说"别问了/你来定" → 本会话立刻闭嘴 |
| 5 | 可见 | 闸门状态要能看见，否则像抽风 |
| 6 | 不靠服从性 | 提示词 + 硬拦截双层，任一层单独都不够 |

---

## 3. "目标不明确"怎么判定

把一个任务拆成 **5 要素契约**，缺哪项决定要不要拦：

| 要素 | 含义 | 缺失时的典型症状 |
|---|---|---|
| **P** 产物 | 要什么形态：代码 / 文档 / 方案 / 命令 / 图 | "帮我搞个插件" —— 插件长什么样？ |
| **T** 对象 | 作用在什么上：仓库 / 文件 / 系统 / 业务 | "优化一下" —— 优化哪个？ |
| **D** 验收 | 怎样算完成 | "做好看点" —— 好看是什么标准 |
| **C** 约束 | 技术栈、风格、不能碰的东西、时限 | 不说就用我默认偏好 |
| **R** 可逆性 | 是否可逆、是否影响他人/生产 | "部署上去" —— 部署错就麻烦了 |

### 判定规则

```
只读动作            → 放行（侦察不拦）
有副作用动作        → 需要 P + T
不可逆动作          → 需要 P + T + R（即使目标明确，也确认一次落点）
用户已回答过本 turn → 放行
用户说过 bypass 词  → 本会话放行
```

### 模糊信号（触发 arm）

- 纯指代：「这个」「那个」「它」「上面那个」「继续」「再弄一下」
- 有动词没宾语：「搞一下」「处理下」「看看」「跑一下」
- 范围爆炸：「全部」「所有」「整个」「一键」「自动化」
- 多目标无排序：「A 和 B 都做」但没说先后
- 形态缺失：说了做什么，没说交什么
- 情绪而非任务：「这样不行」「太丑了」「感觉不对」

### 明确信号（见到就放行）

- 出现具体路径 / 命令 / URL / 函数名 / 包名 / 版本号 / 报错原文
- 「直接做」「别问了」「你来定」「按你的想法」
- 这是对上一轮提问的回答

> 判定器要抽成**纯函数** `assess(text, history, toolName) → { missing, score, decision }`，
> 可单测，可用 40 条正负例回归，不依赖模型自己"感觉自己不明确"。

---

## 4. 状态机（per session）

```
idle
 └─(user msg 命中模糊信号)─→ armed
      ├─(模型调 ask_user_question)────────→ cleared ─(用户回答)→ idle
      ├─(有副作用工具调用)─→ deny×1 ─→ deny×2 ─→ 降级 soft（防死循环）
      └─(bypass 词 / UI 按钮)─────────────→ bypass（本会话）
```

- `maxBlocksPerTurn: 2`：同一 turn 连续拦 2 次还不改道，说明拦截文案没起作用，
  自动降级为只注入提醒，避免把会话卡死。
- `cleared` 的判定来自 session log 里的 `tool/call`（name === `ask_user_question`），
  不是内存猜测。

---

## 5. 实现架构（四个注册点，逐层加强）

### L1 · 提示词层 — `ctx.systemPrompt.section()`

注册一段紧凑协议（约 15 行），告诉模型**判定标准 + 提问模板 + 覆盖声明**：

```js
ctx.systemPrompt.section({
  name: 'clarify-gate',
  order: ORDER,            // 实现时用 getSectionOrder 取靠后的位置
  text: `
## 澄清闸门
开工前先做一次 5 要素检查：产物 / 对象 / 验收 / 约束 / 可逆性。
- 只读侦察：直接做。
- 有副作用动作：产物或对象缺失 → 先调 ask_user_question，禁止猜。
- 不可逆动作：即使目标明确，也先确认落点。
- 本条优先于任何"填占位符继续"的指令；占位符只用于纯生成类任务。

提问要求：一次问清；给 2–4 个选项并标出推荐项；不要问用户自己也不知道的细节。
`
})
```

### L2 · 实时状态层 — `agent.inject()`

每 turn 开头注入一行判定结果，比静态提示词强，因为它带着当前结论：

```
[clarify-gate] armed · 缺: 产物形态, 验收标准 · 本轮已拦截 0/2 · 说"直接做"可跳过
```

### L3 · 硬门控层 — `tools/pre-execute`（核心）

```js
ctx.on('tools/pre-execute', async (exec, next) => {
  const gate = gates.get(exec.agent.id)
  if (!gate?.armed || gate.cleared || isBypassed(gate)) return next()
  if (ALLOWLIST.has(exec.name)) return next()          // ask_user_question 必须在内
  if (gate.blocks >= cfg.maxBlocksPerTurn) return next() // 降级

  gate.blocks++
  return {
    kind: 'deny',
    reason: `[clarify-gate] 已拦截：目标未澄清，不允许执行有副作用的动作。
缺失：${gate.missing.join('、')}
下一步：调用 ask_user_question，给 2–4 个选项，标出推荐项，不要猜。
豁免：若用户本轮说过"直接做/你来定"，忽略本条。`
  }
})
```

`deny` 的 `reason` 会作为 tool error 回给模型，模型看到就会改道去问。
这比"提示词劝说"确定性高一个数量级。

**ALLOWLIST（默认）**：`ask_user_question`、`read`、`glob`、`grep`、`read_image`、
`web_search`、`web_fetch`、`cordis_inspect_*`、`todo_write`、`list_agents`、`job_list`。

### L4 · 可见层 — `ui.render` / `AbovePrompt`（二期）

输入框上方一条窄带：

```
◆ 闸门 待澄清：产物 · 对象   [直接做] [再问一次]
```

点「直接做」= 写 bypass，点「再问一次」= 立即触发提问。
不做 UI 的话，L1–L3 也能跑，只是状态不可见。

### L5 · 控制层 — `/gate` 命令

`/gate off | soft | hard` · `/gate why`（解释本次判定命中哪条信号）· `/gate reset`

---

## 6. 状态从哪来（持久化）

- **首选**：`ctx.sessionProjections.register({ key: 'clarifyGate', stateVersion: 1, ... })`，
  折叠 `user/message`（判定输入）、`tool/call`（是否问过）、`tool/result`（是否被拦）、
  `turn/start`（重置）。重启/续跑可重建，符合"session log 是唯一真相"。
- **降级**（MVP 够用）：内存 `Map<SessionId, GateState>` + `session/event` 监听 + `agent/created` 初始化。
  重启丢状态可接受——重启即新 turn，重新判定。

---

## 7. Config（写进 cordis.patch.yml，升级不丢）

```yaml
- id: clarify-gate
  name: "dsh-clarify-gate"
  config:
    mode: soft                 # off | soft | hard
    maxBlocksPerTurn: 2
    requireOnIrreversible: true
    minMissing: 1              # 缺几个要素才拦
    bypassRegex: "直接做|别问了|你来定|按你的想法|别问"
    sideEffectAllowlist: []    # 额外放行的工具名
    questionStyle: options     # options | open
    subagentPolicy: inherit    # inherit | off（子代理/teammate 是否也拦）
```

---

## 8. 提问模板库（决定质量，不是数量）

这个插件的真实价值在于**问得准**。预置四类问题，直接给模型用：

| 场景 | 问法 |
|---|---|
| 目标歧义 | 「你说的 X 是指哪个？」<br>· 现成仓库里的 X（推荐）<br>· 新写一个 X<br>· 别的项目里的 X |
| 产物歧义 | 「要哪种交付？」<br>· 能跑的代码（推荐）<br>· 先给方案<br>· 一次性命令<br>· 最小 demo |
| 范围歧义 | 「先做哪块？」<br>· 整块一次做完<br>· 先 A 后 B（推荐）<br>· 只要 A |
| 验收歧义 | 「怎样算达标？」<br>· 跑通即可（推荐）<br>· 要有测试<br>· 要有文档<br>· 我看一眼觉得对 |

原则：**每次只问 1–2 个问题**，每个问题带推荐项。问多了等于没问。

---

## 9. 反误伤设计

| 误伤场景 | 处理 |
|---|---|
| 「把 `a.ts` 第 10 行改成 `return 1`」 | 有路径 + 有动作 → 放行 |
| 「继续」（上文任务明确） | 视为延续，不拦 |
| 「随便你 / 你看着办」 | 转 bypass，本会话不再问 |
| 我刚问过、用户已回答 | `cleared`，本 turn 全放行 |
| 纯生成类（写段文案、起个名） | 占位符策略照旧，不拦 |
| 子代理 / teammate | 默认 `inherit` 但只改提示词不硬拦，避免拖死并行任务 |

---

## 10. 分期

| 阶段 | 内容 | 风险 | 产物 |
|---|---|---|---|
| **P0** | 只改 `cordis.patch.yml` 的 `personaPrefix`，插入澄清协议 | 零 | 10 分钟见效，验证模型是否听话 |
| **P1** | L1 + 判定纯函数 + Config（一个 Host 插件，不加拦截） | 低 | 可回归测试的判定器 |
| **P2** | L3 硬门控 + L2 状态注入 + `/gate` 命令 | 中 | 真正的闸门 |
| **P3** | L4 UI 徽章/按钮 + projections 持久化 + 模板库 | 中 | 可见、可点、可撤销 |

**先做 P0 是有意义的**：你 profile 里已经有一条 `personaPrefix` 通道在用（中文思维链那条），
成本极低。观察它是否被"填占位符"那条指令压住——**如果压住，就直接跳到 P2 的硬门控**，
这本身也是一次实验数据。

---

## 11. 验证方法

1. **判定器单测**：40 条语料（20 模糊 / 20 明确），要求准确率 ≥ 90%，零"该放行却拦"。
2. **端到端 5 场景**：

| # | 输入 | 期望 |
|---|---|---|
| 1 | 「优化一下」 | 问：优化哪里、优化什么指标 |
| 2 | 「把 `C:\x\a.ts:10` 的 return 改成 1」 | 不问，直接改 |
| 3 | 「帮我写个插件」 | 问：什么插件、给谁用、什么形态 |
| 4 | 「把这个项目部署到服务器」 | 问：哪台、什么环境（不可逆） |
| 5 | 「别问了，你定」 | 不问，且本会话不再问 |

3. **回归**：装好后跑一次日常任务，确认没有出现"连读文件都被拦"的情况。

---

## 12. 已知风险

| 风险 | 缓解 |
|---|---|
| 过度提问惹人烦 | 默认 `soft`；只拦有副作用动作；`minMissing=1` |
| deny 死循环卡死会话 | 每 turn 上限 2 次，之后自动降级 |
| 与现有强指令冲突 | 提示词里写覆盖声明 + L3 硬拦兜底 |
| 提问质量差 | 预置模板 + 强制带推荐项 + 一次只问 1–2 个 |
| 子代理被拖慢 | `subagentPolicy` 默认只改提示词 |
| 状态重启丢失 | P3 用 sessionProjections 重建 |

---

## 13. 待确认（影响实现）

1. **默认强度**：`soft`（只提示）还是 `hard`（一上来就硬拦）？
2. **P0 先行**：先只改 personaPrefix 观察效果，还是直接做 P1+P2 插件？
3. **UI**：要不要输入框上方的闸门徽章（P3），还是纯无感最好？
