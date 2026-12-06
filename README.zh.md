# dsh-clarify-gate · 澄清闸门

> 让 DSH 的 agent 在目标不明确时先问，而不是脑补一个方向埋头做完。
> 只拦真正会让你返工的那一类动作。

[English](./README.md) · [设计说明](./docs/DESIGN.md)

---

## 它解决什么问题

多数 agent harness 里都写着这条规则：

> *不要索取范围或方向。缺细节就填占位符继续。*

它治好了"空转踢皮球"，代价是另一种更贵的病：请求里没有明确目标时，agent 会**自己造一个**，然后朝错误方向把整个活儿干完。你失去的不是一轮对话，是这一轮的全部工作。

那"多问"就是解药吗？不是。每句话都反问的 agent，和从不反问的 agent 一样没法用。

真正的解药范围很窄：**只在"猜错比问一句更贵"的分叉点上停下来。**

## 三层机制

| 层 | 实现 | 作用 |
|---|---|---|
| **L1 提示词** | `agent.ctx.systemPrompt.section('clarify-gate')` | 一段短协议：五要素检查、什么算"清楚"、提问怎么措辞 |
| **L2 实时状态** | 同一个 section，文本动态 | 追加 `状态：待澄清 · 缺口：… · 剩余拦截额度 N` |
| **L3 硬门控** | `tools/pre-execute` 瀑布 | 目标含糊时对有副作用的调用返回 `deny`，拒绝理由当作指令回灌给模型 |

**只读工具永远不拦。** 读文件、搜索、抓文档、查类型 —— 这些本来就是 agent 用来消歧的手段，拦掉只会让它更蠢。

### 会被拦的动作

```
write · edit · pwsh · present · plugin_manager · spawn_teammate · subagent
workflow · create_goal · update_goal · schedule_create · send_message
……以及一切不在只读白名单里的工具
```

`ask_user_question` 永远放行 —— 而且一旦调用，本回合剩下的动作立刻全部解锁。

## 安装

### 作为 DSH bundle 安装

```jsonc
// <profile>/package.json
{
  "dependencies": {
    "dsh-clarify-gate": "github:CXKUN688/dsh-clarify-gate"
  },
  "dsh": {
    "profile": { "bundles": [ "dsh-clarify-gate" ] }
  }
}
```

在 profile 目录里执行 `pnpm install`，重启 DSH 即可。加载由 bundle 自带的 patch 完成，不需要别的接线。

### 从本地目录安装（开发态）

```bash
plugin_manager action=install_bundle target=/abs/path/to/dsh-clarify-gate
```

目录安装是软链接，改完 `index.js` 需要重启 DSH 才会加载新的模块代。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖插件行：

```yaml
- id: clarify-gate
  name: dsh-clarify-gate
  config:
    mode: soft-guard        # off | soft | soft-guard | hard
    maxBlocksPerTurn: 1
    requireOnIrreversible: true
    promptSection: true
    sectionOrder: 917
    bypassRegex: '直接做|别问了|你来定|你看着办|按你的想法'
```

| 选项 | 默认 | 含义 |
|---|---|---|
| `mode` | `soft-guard` | `off` 不加载 · `soft` 只提示 · `soft-guard` 拦 `very-vague` · `hard` 连 `vague` 也拦 |
| `maxBlocksPerTurn` | `1` | 每回合拦满 N 次后自动放行，插件的设计上不可能把会话锁死 |
| `requireOnIrreversible` | `true` | 破坏性动作即使目标清楚也先确认落点 |
| `sectionOrder` | `917` | 在组装后提示词中的位置 |
| `bypassRegex` | 见上 | 命中任意一句，本会话立即解除闸门 |

## 判定逻辑

`assess(text)` 是导出的纯函数：无状态、不调模型、可单测。

**模糊信号**（各 +1）：只有指代（`这个`/`继续`）、有动词没宾语（`优化一下`）、范围爆炸（`全部`/`一键`）、只有情绪没有目标（`太丑了`）、15 字以内又没有任何上下文（+2）。

**明确信号**（命中 −2）：路径、命令、标识符或版本号、明确的验收标准。

### 上下文豁免

短回复不等于含糊。三种情况直接绕过全部信号：

- **answer-to-question** —— 上一轮刚问过用户，这一轮是回答
- **numbered-pick** —— `改123`、`1和2`，引用 agent 刚列出的编号清单
- **continuation** —— `继续`、`接着做`，但只在上一轮确实建立了明确任务时成立

没有这三条，`继续` 会被永久拦住，而且闸门会在自己每次提问后反问用户 —— 那比不加还糟。

### 动作级放行

`pwsh` / `bash` 不再整体拉黑。一条命令只有在 `&&` / `||` / `;` 的**每一段**都匹配只读模式、且全文没有写操作或重定向时，才算只读：

```
git status · gh auth status · Get-ChildItem · cat · rg
npm view X · node --version · whoami
```

被拦的：`rm`、`npm install`、`git push`、`Set-Content`、`> file`，以及 `git status && npm install`（一段有写操作就毒化整条链）。重定向判定前会先剥掉 `2>&1`，所以它不算写。

| 输入 | 判定 | 原因 |
|---|---|---|
| `优化一下` | very-vague (3) | 有动词没宾语 |
| `帮我搞个插件` | very-vague (2) | 无上下文、无验收 |
| `把这个弄好看点` | very-vague (2) | 无上下文 |
| `帮我改个 bug` | very-vague (2) | 无上下文 |
| `git status` | clear (−2) | 命令 |
| `跑一下 pnpm test` | clear (−2) | 命令 |
| `把 C:\work\a.ts 第 10 行改成 return 1` | clear (−2) | 路径 |
| `优化下 checkPrivilege() 的性能，验收标准是 p99 < 50ms` | clear (−2) | 标识符 + 验收 |

设计文档里附了 15 条带标签的语料，当前版本 15/15 通过。

## 它不做什么

- **它不是内容过滤。** 只判断任务的**形状**，从不判断任务的**主题**。
- **它不让 agent 变聪明。** 只阻止它对自己编造的方向一路做到底。
- **它不替你提问。** 问题仍然由模型写 —— 闸门只强制它停下来问。

## 路线图

- [ ] 输入框下方的实时状态灯（当前是静态提示条）
- [ ] UI 上的「直接做」按钮，直接置 bypass 标志
- [ ] `/gate off|soft|hard|why` 斜杠命令
- [ ] 用 `sessionProjections` 承载状态，重启后免重放

## 测试

```bash
npm test
```

50 条断言，不用测试框架 —— 原生 `node:assert`。覆盖基础语料、三条上下文豁免、只读 shell 分类器（含复合命令与重定向）、以及生成的提问参数。

## 已验证

| 项 | 状态 |
|---|---|
| bundle 安装 | `application: applied`，无 warning |
| L1 提示词注入 | 已确认出现在组装后的 system prompt 中 |
| L3 硬门控 | **已实测** —— 开发过程中它拦下了 agent 自己的 `write` 调用 |
| `assess()` + 分类器 | 50/50 断言（`npm test`） |
| 前端提示条 | 已注册到 `conversation.composer.dock`；并非所有宿主版本都验证过渲染 |

## 许可证

MIT © 2026 CXKUN688
