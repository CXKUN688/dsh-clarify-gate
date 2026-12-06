/**
 * dsh-clarify-gate — 方向不明确时先问，而不是埋头苦干。
 *
 * 三层：
 *   L1 提示词协议   —— 每个 Agent 一份 scoped system prompt section
 *   L2 实时状态     —— section 文本随闸门状态动态变化（待澄清 / 已放行）
 *   L3 工具硬门控   —— tools/pre-execute 拦截，deny 逼模型改道去问
 *
 * v0.2 三个修正：
 *   1. 按「动作」判定副作用，而不是按工具名 —— git status / ls / gh auth status 不再被误伤
 *   2. 上下文豁免 —— 延续指令、「我刚问过你在回答」、以及编号引用（改123）不算含糊
 *   3. 拦截时附带现成的提问参数 —— 模型直接照抄，不用临场编问题
 */

const DEFAULTS = {
  mode: 'soft-guard', // off | soft | soft-guard | hard
  maxBlocksPerTurn: 1,
  promptSection: true,
  sectionOrder: 917,
  contextExemption: true,
  requireOnIrreversible: true,
  bypassRegex: '直接做|别问了|别问|你来定|你决定|你看着办|按你的想法|随你|随便你|照你的想法',
  allowlist: [
    'ask_user_question',
    'read', 'glob', 'grep', 'read_image', 'modlens_read_image',
    'web_search', 'web_fetch',
    'todo_write', 'skill',
    'list_agents', 'get_goal', 'working_directory', 'wait_agent',
    'job_list', 'job_output',
    'schedule_list',
    'team_task_list', 'team_task_get',
    'cordis_inspect_list', 'cordis_inspect_query',
  ],
  allowPrefixes: ['cordis_inspect_', 'list_', 'schedule_list', 'team_task_list'],
}

// ── 判定器 ─────────────────────────────────────────────────────────────────

const RE_REF = /^(这个|那个|它|这些|那些|上面|刚才|前面|接着|继续|再)/
const RE_BARE_VERB =
  /^(搞|弄|处理|优化|改|看|看下|看看|整|调|修复|完善|升级|美化|重构)(一下|下|一|个|点|吧|呗)?[。.!！~～\s]*$/
const RE_SCOPE_BOMB = /(全部|所有|整个|一键|批量|自动化|整个项目)/
const RE_EMOTION = /(不行|太丑|难看|不对劲|感觉不对|有问题|不好看|好丑|怪怪的)/

const RE_CLEAR_PATH =
  /[A-Za-z]:[\\/]|(?:^|\s)(?:\.{1,2}\/|\/[\w.-]+)|[\w.-]+\.(?:ts|tsx|js|jsx|json|py|go|rs|md|yml|yaml|css|html|sh)\b/
const RE_CLEAR_CMD =
  /\b(nmap|git|npm|pnpm|yarn|node|python|pip|curl|wget|docker|kubectl|ffmpeg|sqlmap|hashcat|go|cargo|java|mvn|gradle|dotnet|rg)\b/
const RE_CLEAR_ID = /`[^`]+`|\b[A-Za-z_][A-Za-z0-9_]*\(\)|@[\w/.-]+|\bv?\d+\.\d+(?:\.\d+)?\b/
const RE_CLEAR_GOAL = /(验收|标准|要求|必须|不要|禁止|输出格式|交付|返回|单测|测试用例|断言)/

/** 「继续 / 接着 / 下一步」这类纯延续指令 */
const RE_CONTINUATION =
  /^(继续|接着|然后|下一步|往下|开始|go\s*on|continue)(做|下去|上)?(吧|啊|呢|呗|了)?[。.!！~～\s]*$/i

/** 「改123 / 1 和 2 / 就选 2」这类对上一轮编号清单的引用 */
const RE_NUMBERED_PICK =
  /^(?:(?:那就|就|先|直接|然后|还是|都)\s*)*(?:(?:改|做|上|来|执行|按|选|要)\s*)?[0-9]+(?:\s*[和,，、/]\s*[0-9]+)*\s*$/

/**
 * 判定一条用户消息是否给出了方向。
 *
 * @param {string} text
 * @param {{ taskClear?: boolean, awaitingAnswer?: boolean, contextExemption?: boolean }} [options]
 *   taskClear      上一轮是否建立了明确任务
 *   awaitingAnswer 上一轮是否刚问过用户（本轮是回答）
 * @returns {{ level: 'clear'|'vague'|'very-vague', score: number, reasons: string[], exempt?: string }}
 */
export function assess(text, options = {}) {
  const t = (text || '').trim()
  const exempt = options.contextExemption !== false

  // 上下文豁免优先于一切信号：这几类「短句」在语义上并不含糊
  if (exempt) {
    if (options.awaitingAnswer) {
      return { level: 'clear', score: -3, reasons: [], exempt: 'answer-to-question' }
    }
    if (t.length <= 24 && RE_NUMBERED_PICK.test(t)) {
      return { level: 'clear', score: -3, reasons: [], exempt: 'numbered-pick' }
    }
    if (options.taskClear && t.length <= 24 && RE_CONTINUATION.test(t)) {
      return { level: 'clear', score: -3, reasons: [], exempt: 'continuation' }
    }
  }

  if (!t) return { level: 'vague', score: 1, reasons: ['空消息'] }

  const reasons = []
  const hasClear =
    RE_CLEAR_PATH.test(t) || RE_CLEAR_CMD.test(t) || RE_CLEAR_ID.test(t) || RE_CLEAR_GOAL.test(t)

  let score = 0
  const add = (w, why) => {
    reasons.push(why)
    score += w
  }

  if (RE_REF.test(t) && !hasClear) add(1, '只有指代没有对象')
  if (RE_BARE_VERB.test(t)) add(1, '只有动词没有宾语')
  if (RE_SCOPE_BOMB.test(t) && !hasClear) add(1, '范围过大且无优先级')
  if (RE_EMOTION.test(t) && t.length <= 30) add(1, '只表达结论或不满，没给目标')
  if (!hasClear) {
    if (t.length <= 15) add(2, '缺少上下文与验收标准')
    else if (t.length <= 25) add(1, '细节不足，需确认')
  }
  if (hasClear) score -= 2
  if (t.length > 60) score -= 1

  const level = score >= 2 ? 'very-vague' : score >= 1 ? 'vague' : 'clear'
  return { level, score, reasons }
}

// ── 动作级判定（修正 1） ────────────────────────────────────────────────────

const PW_WRITE = new RegExp(
  [
    String.raw`(?:^|[|;&\s])(?:rm|del|erase|rmdir|rd|mv|move|cp|copy|mkdir|md|touch|chmod|chown|tee|kill|taskkill|shutdown|format|truncate)\b`,
    String.raw`\b(?:npm|pnpm|yarn)\s+(?:i|install|add|remove|uninstall|update|up|publish|link|exec)\b`,
    String.raw`\bgit\s+(?:push|commit|checkout|reset|clean|merge|rebase|clone|init|apply|am|restore|stash)\b`,
    String.raw`\bgit\s+tag\s+(?:-a|-s|-d|-f)\b`,
    String.raw`\bgh\s+\S+\s+(?:create|delete|edit|close|merge|comment|rename|transfer)\b`,
    String.raw`\b(?:Set-Content|Out-File|Add-Content|New-Item|Remove-Item|Rename-Item|Move-Item|Copy-Item|Clear-Content|Set-ItemProperty)\b`,
    String.raw`\bcurl\b[^|]*\s(?:-X|--data|-d|-F|--upload-file)\b`,
    String.raw`\bInvoke-WebRequest\b[^|]*-Method\s*(?:Post|Put|Delete|Patch)`,
    String.raw`(?<![0-9])(?<![&>])>(?!&)(?!\s*\$)`,
  ].join('|'),
  'i',
)

const PW_READ = new RegExp(
  [
    String.raw`^git\s+(?:status|log|diff|show|branch|remote|rev-parse|describe|ls-files|blame|shortlog)\b`,
    String.raw`^gh\s+(?:auth\s+status|repo\s+view|repo\s+list|release\s+list|release\s+view|api|pr\s+view|pr\s+list|pr\s+diff|run\s+list|issue\s+view|issue\s+list|search|status|--version)\b`,
    String.raw`^(?:ls|dir|Get-ChildItem|gci)\b`,
    String.raw`^(?:cat|type|Get-Content|gc|head|tail|more)\b`,
    String.raw`^(?:rg|grep|findstr|Select-String)\b`,
    String.raw`^(?:whoami|where|which|Get-Command|Get-Item|Test-Path|Resolve-Path|Get-Location|pwd)\b`,
    String.raw`^(?:node|npm|pnpm|python|pip|git|gh|go|cargo|docker|kubectl|dotnet)\s+(?:-v|--version|view|info|outdated|why)\b`,
    String.raw`^npm\s+ls\b`,
    String.raw`^pnpm\s+list\b`,
  ].join('|'),
  'i',
)

const PW_DESTRUCTIVE =
  /(?:^|[|;&\s])(?:rm|del|erase|rmdir|rd|format|truncate)\b|\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*[fd])/i

/**
 * 一条 shell 命令是否只读。
 * 复合命令（&& || ;）要求每一段都只读；出现重定向或任何写操作直接判否。
 */
export function shellIsReadOnly(command) {
  if (!command || typeof command !== 'string') return false
  const cleaned = command.replace(/2>&1|>&2|2>\$null/gi, ' ').trim()
  if (!cleaned) return false
  if (PW_WRITE.test(cleaned)) return false
  const segments = cleaned.split(/&&|\|\||;/).map((s) => s.trim()).filter(Boolean)
  if (!segments.length) return false
  return segments.every((seg) => PW_READ.test(seg))
}

export function isDestructiveCommand(command) {
  if (!command || typeof command !== 'string') return false
  return PW_DESTRUCTIVE.test(command)
}

/** 工具调用是否无需澄清即可放行（只读、或只读型 shell） */
export function isReadOnlyCall(name, args, cfg) {
  const conf = cfg || DEFAULTS
  if (conf.allowlist.includes(name)) return true
  if (conf.allowPrefixes.some((p) => name.startsWith(p))) return true
  if (name === 'pwsh' || name === 'bash') {
    const command = args && typeof args === 'object' ? args.command : undefined
    return shellIsReadOnly(command)
  }
  return false
}

// ── 现成问题（修正 3） ──────────────────────────────────────────────────────

const TEMPLATES = {
  ref: {
    header: '确认对象',
    ask: (s) => `你说的「${s}」具体指哪一个？`,
    options: [
      { label: '当前会话刚提到的那一块（推荐）', description: '按最近上下文继续，不重新确认' },
      { label: '这个项目里的另一个位置', description: '需要你补一句路径或模块名' },
      { label: '整个项目都算', description: '范围最大，耗时也最长' },
    ],
  },
  bare: {
    header: '确认动作',
    ask: () => '要做具体哪一类？',
    options: [
      { label: '改现有实现（推荐）', description: '在已有代码上动刀' },
      { label: '新写一份', description: '从零开始，与现有实现并存' },
      { label: '只出方案不动代码', description: '先看思路再决定' },
    ],
  },
  scope: {
    header: '确认范围',
    ask: () => '先做哪一块？',
    options: [
      { label: '先做最小可用的一小块（推荐）', description: '跑通后再扩，返工成本最低' },
      { label: '按模块分步来', description: '你定一个顺序' },
      { label: '整块一次做完', description: '耗时最长，中途不便调整' },
    ],
  },
  emotion: {
    header: '确认问题',
    ask: () => '具体是哪里不对？',
    options: [
      { label: '功能不对（该有的没有）', description: '先对齐需求' },
      { label: '效果不对（有了但不对）', description: '先对齐预期' },
      { label: '外观不对（能用但难看）', description: '只调表现层' },
    ],
  },
  context: {
    header: '确认验收',
    ask: () => '怎样算完成？',
    options: [
      { label: '能跑通即可（推荐）', description: '最小验收' },
      { label: '要有测试覆盖', description: '多花时间，后面改动更稳' },
      { label: '要能直接交付给别人', description: '含文档与说明' },
    ],
  },
}

const REASON_TO_TEMPLATE = {
  '只有指代没有对象': 'ref',
  '只有动词没有宾语': 'bare',
  '范围过大且无优先级': 'scope',
  '只表达结论或不满，没给目标': 'emotion',
  '缺少上下文与验收标准': 'context',
  '细节不足，需确认': 'context',
  '空消息': 'context',
}

/** 按命中的缺口挑 1–2 个现成问题，输出可直接传给 ask_user_question 的参数 */
export function suggestQuestions(reasons, snippet) {
  const keys = []
  for (const r of reasons || []) {
    const k = REASON_TO_TEMPLATE[r]
    if (k && !keys.includes(k)) keys.push(k)
  }
  if (!keys.length) keys.push('context')
  const s = (snippet || '这个').slice(0, 20)
  return {
    questions: keys.slice(0, 2).map((k) => ({
      id: `gate_${k}`,
      header: TEMPLATES[k].header,
      question: TEMPLATES[k].ask(s),
      options: TEMPLATES[k].options,
    })),
  }
}

// ── 文案 ───────────────────────────────────────────────────────────────────

const PROTOCOL = [
  '## 澄清闸门（clarify-gate 运行时生效）',
  '开工前做五要素检查：① 产物形态 ② 作用对象 ③ 验收标准 ④ 约束 ⑤ 可逆性。',
  '· 只读侦察（读 / 搜 / 查文档 / 只读 shell）：直接做，侦察就是在消歧。',
  '· 有副作用动作（写 / 跑命令 / 装包 / 改配置 / 发请求）：①或②缺失 → 先调 ask_user_question，禁止猜方向。',
  '· 不可逆动作（删除 / 覆盖 / 部署 / 对外发布 / 产生费用）：先确认落点。',
  '· 纯生成任务（文案 / 起名 / 翻译 / 片段）：用占位符推进。',
  '· 被拦截时，拦截信息里已给出可直接使用的 ask_user_question 参数 —— 照抄，不要自己另编问题。',
  '提问规格：一次 1–2 个问题，每题 2–4 个选项并标推荐项。',
  '豁免：用户说过"直接做 / 别问了 / 你来定" → 立即执行。',
].join('\n')

function denyText(name, gate, cfg) {
  const payload = suggestQuestions(gate.reasons, gate.snippet)
  return [
    `[clarify-gate] 已拦截「${name}」：当前任务目标不明确，不允许先猜一个方向就开工。`,
    `判定缺口：${gate.reasons.join('；') || '未分类'}`,
    gate.lastText ? `用户原话：「${gate.lastText}」` : '',
    '',
    '下一步只能做一件事：调用 ask_user_question。参数已经给你了，直接传，不要自己另编：',
    JSON.stringify(payload),
    '',
    '只读工具不受限制（read / glob / grep / web / 只读 shell 命令），可以先补齐信息再问。',
    `本回合拦截额度 ${gate.blocks}/${cfg.maxBlocksPerTurn}，用完自动放行。`,
  ]
    .filter(Boolean)
    .join('\n')
}

function irreversibleText(name, gate) {
  return [
    `[clarify-gate] 已拦截「${name}」：这是不可逆动作。`,
    gate.lastText ? `用户原话：「${gate.lastText}」` : '',
    '执行前必须确认落点：要删/覆盖哪个路径，是否有备份，失败了怎么回滚。',
    '用 ask_user_question 问清落点后再执行；本会话不会再次拦截同一类动作。',
  ]
    .filter(Boolean)
    .join('\n')
}

// ── 插件 ───────────────────────────────────────────────────────────────────

export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config || {}) }
  if (cfg.mode === 'off') return

  let bypassRe
  try {
    bypassRe = new RegExp(cfg.bypassRegex)
  } catch {
    bypassRe = new RegExp(DEFAULTS.bypassRegex)
  }

  /** @type {Map<string, any>} */
  const gates = new Map()

  function gateOf(id) {
    let g = gates.get(id)
    if (!g) {
      g = {
        armed: false,
        cleared: false,
        bypass: false,
        blocks: 0,
        reasons: [],
        lastText: '',
        snippet: '',
        taskClear: false,       // 上一轮建立了明确任务
        awaitingAnswer: false,  // 上一轮刚问过用户
        destructiveAcked: false,
      }
      gates.set(id, g)
    }
    return g
  }

  function sectionText(id) {
    const g = gates.get(id)
    if (!g) return PROTOCOL
    if (g.bypass) return `${PROTOCOL}\n[clarify-gate] 本会话已放行：用户授权自行决定方向，直接执行。`
    if (!g.armed) return PROTOCOL
    const left = Math.max(0, cfg.maxBlocksPerTurn - g.blocks)
    return (
      `${PROTOCOL}\n[clarify-gate] 状态：待澄清 · 缺口：${g.reasons.join('；') || '未分类'} · ` +
      `本回合剩余拦截额度 ${left}`
    )
  }

  function attach(agent) {
    if (!agent || !agent.id) return
    gateOf(agent.id)
    if (!cfg.promptSection) return
    const owner = agent.ctx
    if (!owner || !owner.systemPrompt) return
    try {
      const dispose = owner.systemPrompt.section({
        name: 'clarify-gate',
        order: cfg.sectionOrder,
        text: () => sectionText(agent.id),
      })
      ctx.effect(() => () => {
        try {
          dispose()
        } catch {
          /* agent 已释放 */
        }
      })
    } catch {
      /* order 冲突或该层已有同名 section：协议仍由 personaPrefix 承担 */
    }
  }

  try {
    const agentsService = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const live = agentsService && typeof agentsService.list === 'function' ? agentsService.list() : []
    for (const a of live || []) attach(a)
  } catch {
    /* 可选服务缺失 */
  }

  ctx.on('agent/created', (payload) => attach(payload && payload.agent))
  ctx.on('agent/disposed', (payload) => {
    const id = payload && payload.agent && payload.agent.id
    if (id) gates.delete(id)
  })

  // L2：状态推进
  ctx.on('session/event', (session, event) => {
    if (!session || !event) return
    const g = gateOf(session.id)

    if (event.type === 'turn/start') {
      g.cleared = false
      g.blocks = 0
      return
    }

    if (event.type === 'user/message') {
      const msg = event.data
      if (msg && msg.source && msg.source.kind && msg.source.kind !== 'user') return
      const text = textOf(msg)
      if (!text) return

      if (bypassRe.test(text)) {
        g.bypass = true
        g.armed = false
        g.reasons = []
        g.awaitingAnswer = false
        return
      }

      const verdict = assess(text, {
        taskClear: g.taskClear,
        awaitingAnswer: g.awaitingAnswer,
        contextExemption: cfg.contextExemption,
      })

      g.lastText = text.slice(0, 240)
      g.snippet = text.trim().slice(0, 20)
      g.reasons = verdict.reasons
      g.awaitingAnswer = false

      if (verdict.level === 'clear') {
        // 明确任务 → 记住，供下一轮「继续」豁免
        g.taskClear = true
        g.armed = false
      } else {
        g.taskClear = false
        g.armed = cfg.mode === 'hard' ? true : verdict.level === 'very-vague'
      }
      return
    }

    if (event.type === 'tool/call' && event.data && event.data.name === 'ask_user_question') {
      g.cleared = true
      g.awaitingAnswer = true
    }
  })

  // L3：硬门控
  ctx.on('tools/pre-execute', async (exec, next) => {
    const name = exec && exec.name
    if (typeof name !== 'string') return next()

    const sessionId = exec.agent && exec.agent.id
    const g = sessionId ? gates.get(sessionId) : undefined
    const args = normalizeArgs(exec.arguments)

    // 提问本身永远放行，并解除本回合的闸门
    if (name === 'ask_user_question') {
      if (g) {
        g.cleared = true
        g.awaitingAnswer = true
      }
      return next()
    }

    if (cfg.mode === 'soft') return next()
    if (!g || g.bypass) return next()

    // 修正 1：只读动作（含只读 shell）直接放行，与目标是否明确无关
    if (isReadOnlyCall(name, args, cfg)) return next()

    // 不可逆动作：即使目标明确，落点也要确认一次（每会话一次）
    if (cfg.requireOnIrreversible && !g.destructiveAcked && isDestructiveCall(name, args)) {
      g.destructiveAcked = true
      return { kind: 'deny', reason: irreversibleText(name, g) }
    }

    if (!g.armed || g.cleared) return next()
    if (g.blocks >= cfg.maxBlocksPerTurn) return next()

    g.blocks += 1
    return { kind: 'deny', reason: denyText(name, g, cfg) }
  })
}

// ── 小工具 ─────────────────────────────────────────────────────────────────

function normalizeArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return { command: raw }
    }
  }
  return {}
}

function isDestructiveCall(name, args) {
  if (name !== 'pwsh' && name !== 'bash') return false
  const command = args && args.command
  return typeof command === 'string' && isDestructiveCommand(command)
}

function textOf(message) {
  const c = message && message.content
  if (typeof c === 'string') return c.trim()
  if (Array.isArray(c)) {
    const out = []
    for (const b of c) {
      if (b && b.type === 'text' && typeof b.text === 'string') out.push(b.text)
    }
    const joined = out.join('\n').trim()
    if (joined) return joined
  }
  if (message && typeof message.text === 'string') return message.text.trim()
  return ''
}
