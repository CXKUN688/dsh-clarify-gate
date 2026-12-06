# dsh-clarify-gate · 澄清闸门

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![test](https://github.com/CXKUN688/dsh-clarify-gate/actions/workflows/test.yml/badge.svg)](https://github.com/CXKUN688/dsh-clarify-gate/actions/workflows/test.yml)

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

## 日常怎么用

插件先结合上文和附件理解任务，允许读文件、搜代码和查资料。用途或作用对象仍不明确，或者不同方向会做出明显不同的结果时，提示 DSH 主动提一个具体问题。通常问一个就够，开放问题可以直接打字回答。

| 你说 | DSH 怎么接 |
| --- | --- |
| 帮我做个插件 | 上文没交代用途时，问「你希望它帮你解决什么问题？」 |
| 把首页优化一下 | 先看现有页面，仍分不清方向时问想改善外观还是速度 |
| 看看这个，并附上一张图 | 先看附件 |
| 把这个页面全部改蓝 | 对象和改法明确，可以继续 |
| 等等 | 暂停后续工具调用，等待新的指示 |

闸门靠提示词让 DSH 主动问。默认模式下，明显缺少方向时还会拦下有副作用的工具调用。已经提出问题时，失败、跳过、超时和反复重试都不会自动放行。已知的危险 Shell 命令另行确认，本次答复仅供同一命令和工作目录使用一次。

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

在当前 profile 中覆盖 bundle 的配置。

```yaml
- id: clarify-gate
  config:
    mode: soft-guard
    requireOnIrreversible: true
    promptSection: true
    sectionOrder: 917
```

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `mode` | `soft-guard` | `off` 关闭，`soft` 只提示，`soft-guard` 拦截明显缺方向的改动，`hard` 也拦截可能有多个方向的改动 |
| `requireOnIrreversible` | `true` | 对插件识别出的破坏性 Shell 命令逐次确认 |
| `promptSection` | `true` | 注入主动澄清协议和本轮提示 |
| `contextExemption` | `true` | 使用明确的前文、附件和编号引用 |
| `bypassRegex` | 见源码 | 匹配整句，授权当前低风险选择。用途或对象仍不明时继续澄清 |

旧版 `maxBlocksPerTurn` 配置可移除。重试不会因为次数用完而自动放行。危险 Shell 命令的识别按已知命令做，其他工具仍依赖 DSH 权限与明确确认。

## 测试

运行 `npm test`。测试覆盖日常短句、附件、DSH 事件顺序、有效答复、跳过与超时、暂停，以及按命令确认。

## 许可证

MIT © 2026 CXKUN688
