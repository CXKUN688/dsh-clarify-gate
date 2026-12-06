# dsh-clarify-gate

> Stops a DSH agent from guessing when the goal is ambiguous. It asks first — and only blocks the actions that could actually cost you rework.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![DSH bundle](https://img.shields.io/badge/DSH-bundle-1f6feb)](https://github.com/CXKUN688/dsh-clarify-gate)
[![test](https://github.com/CXKUN688/dsh-clarify-gate/actions/workflows/test.yml/badge.svg)](https://github.com/CXKUN688/dsh-clarify-gate/actions/workflows/test.yml)

[中文说明](./README.zh.md) · [Design notes](./docs/DESIGN.md)

---

## The problem

Most agent harnesses ship a rule that reads roughly:

> *Do not ask for scope or direction. Missing details: fill placeholders and continue.*

That cures wheel-spinning, and trades it for something worse: when the request has no clear target, the agent **invents** one and builds the whole thing in the wrong direction. You don't lose a turn — you lose the work.

Making the agent "ask more" is not the fix either. An agent that questions every sentence is as useless as one that never asks.

The fix is narrower: **stop at the branch points where guessing costs more than a question.**

## What it does

DSH first reads the conversation, attachments, and available materials. If the purpose or target is still unclear, or reasonable interpretations would lead to substantially different results, the prompt asks DSH to raise a specific question before acting. One question is usually enough. Open-ended questions can take a typed answer.

| Request | Expected behavior |
| --- | --- |
| Build me a plugin | Ask what it should help with when the conversation gives no purpose |
| Improve the homepage | Inspect it first, then ask about design or speed if the direction remains unclear |
| Take a look at this, with an image attached | Inspect the image |
| Make all of this page blue | Proceed with the stated target and change |
| Wait | Pause further tool calls until the next instruction |

The default gate permits read-only investigation and denies changes when the task clearly lacks direction. A failed, skipped, or timed-out question does not release the gate. Detected destructive shell commands have their own confirmation, valid for one attempt at the same command and working directory.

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

Override the bundle row in the profile configuration.

```yaml
- id: clarify-gate
  config:
    mode: soft-guard
    requireOnIrreversible: true
    promptSection: true
    sectionOrder: 917
```

| Option | Default | Effect |
| --- | --- | --- |
| `mode` | `soft-guard` | `off` disables the plugin, `soft` gives prompt guidance only, `soft-guard` blocks changes when direction is missing, and `hard` also blocks changes when the direction may be ambiguous |
| `requireOnIrreversible` | `true` | Ask for approval of each detected destructive shell command |
| `promptSection` | `true` | Add clarification guidance and its current state to the prompt |
| `contextExemption` | `true` | Use prior context, attachments, and numbered choices |
| `bypassRegex` | See source | Match an entire message that delegates a low-risk choice for the current task |

The legacy `maxBlocksPerTurn` setting can be removed. A retry cannot exhaust the gate. Destructive shell detection is heuristic and works alongside DSH permissions.

## Testing

Run `npm test` for everyday messages, attachment handling, DSH event sequences, valid answers, skipped and timed-out questions, pausing, and command-specific approval.

## License

MIT © 2026 CXKUN688
