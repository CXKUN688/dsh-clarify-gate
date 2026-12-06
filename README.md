# dsh-clarify-gate

> Stops a DSH agent from guessing when the goal is ambiguous. It asks first — and only blocks the actions that could actually cost you rework.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![DSH bundle](https://img.shields.io/badge/DSH-bundle-1f6feb)](https://github.com/CXKUN688/dsh-clarify-gate)

[中文说明](./README.zh.md) · [Design notes](./docs/DESIGN.md)

---

## The problem

Most agent harnesses ship a rule that reads roughly:

> *Do not ask for scope or direction. Missing details: fill placeholders and continue.*

That cures wheel-spinning, and trades it for something worse: when the request has no clear target, the agent **invents** one and builds the whole thing in the wrong direction. You don't lose a turn — you lose the work.

Making the agent "ask more" is not the fix either. An agent that questions every sentence is as useless as one that never asks.

The fix is narrower: **stop at the branch points where guessing costs more than a question.**

## What it does

Three layers, each one independent:

| Layer | Mechanism | Effect |
|---|---|---|
| **L1 Prompt** | `agent.ctx.systemPrompt.section('clarify-gate')` | A short protocol: five-element task check, what counts as clear, how to phrase a question |
| **L2 Live state** | the same section, dynamic text | Appends `状态：待澄清 · 缺口：… · 剩余拦截额度 N` for the current session |
| **L3 Hard gate** | `tools/pre-execute` waterfall | Returns `deny` for side-effecting calls while the goal is still vague — the deny reason is fed back to the model as the instruction to ask |

**Read-only tools are never blocked.** Reading files, searching, fetching docs and inspecting types *are* how an agent disambiguates. Blocking those would just make it dumber.

### What gets blocked

```
write · edit · pwsh · present · plugin_manager · spawn_teammate · subagent
workflow · create_goal · update_goal · schedule_create · send_message
…everything not on the read-only allowlist
```

`ask_user_question` is always allowed — and calling it immediately lifts the gate for the rest of the turn.

## Install

### As a DSH bundle (this machine)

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

Then install inside the profile directory:

```bash
pnpm install
```

Restart DSH. The row activates through the bundle patch — no other wiring.

### From a local checkout (for development)

```bash
# from the DSH side
plugin_manager action=install_bundle target=/abs/path/to/dsh-clarify-gate
```

A directory install is a link, so edits to `index.js` need a DSH restart to load a fresh module generation.

## Configure

Override the plugin row in the profile's `cordis.patch.yml`:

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

| Option | Default | Meaning |
|---|---|---|
| `mode` | `soft-guard` | `off` unloads · `soft` prompt only · `soft-guard` blocks `very-vague` · `hard` blocks `vague` too |
| `maxBlocksPerTurn` | `1` | After N denials in one turn the gate opens by itself — it can never deadlock a session |
| `requireOnIrreversible` | `true` | Destructive actions confirm the landing point even when the goal is clear |
| `sectionOrder` | `917` | Placement in the assembled prompt |
| `bypassRegex` | see above | Saying any of these lifts the gate for the session |

## How the judgment works

`assess(text)` is an exported pure function — no state, no model call, unit-testable.

**Vague signals** (+1 each): bare reference (`这个`, `继续`), verb with no object (`优化一下`), unbounded scope (`全部`, `一键`), emotion with no goal (`太丑了`), short text with no context (+2 under 15 chars).

**Clear signals** (−2 each match): a path, a command, an identifier/version, or an explicit acceptance criterion.

| Input | Verdict | Why |
|---|---|---|
| `优化一下` | very-vague (3) | verb, no object |
| `帮我搞个插件` | very-vague (2) | no context, no acceptance |
| `把这个弄好看点` | very-vague (2) | no context |
| `帮我改个 bug` | very-vague (2) | no context |
| `git status` | clear (−2) | command |
| `跑一下 pnpm test` | clear (−2) | command |
| `把 C:\work\a.ts 第 10 行改成 return 1` | clear (−2) | path |
| `优化下 checkPrivilege() 的性能，验收标准是 p99 < 50ms` | clear (−2) | identifier + acceptance |

A 15-case labeled corpus ships in the design notes; the current build scores 15/15.

## What it does not do

- **It is not a content filter.** It judges task *shape*, never task *subject*.
- **It does not make the agent smarter.** It only prevents it from committing to a direction it made up.
- **It does not ask for you.** The model still authors the question — the gate only forces it to stop and ask.

## Roadmap

- [ ] Live status badge in the composer (`conversation.composer.dock` currently renders a static note)
- [ ] `「直接做」` button that sets the bypass flag from the UI
- [ ] `/gate off|soft|hard|why` slash command
- [ ] `sessionProjections`-backed state so the gate survives restarts without refolding

## Verified

| Item | Status |
|---|---|
| Bundle install | `application: applied`, no warnings |
| L1 prompt injection | confirmed present in the assembled system prompt |
| `assess()` corpus | 15/15 |
| L3 hard gate | code path wired; live denial depends on `maxBlocksPerTurn` and turn state |
| Client badge | registered on `conversation.composer.dock`; rendering not verified in every host build |

## License

MIT © 2026 CXKUN688
