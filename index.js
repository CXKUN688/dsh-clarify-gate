/**
 * dsh-clarify-gate — 方向不明确时先问，而不是埋头苦干。
 *
 * 三层：
 *   L1 提示词协议   —— 每个 Agent 一份 scoped system prompt section
 *   L2 实时状态     —— section 文本随闸门状态动态变化（待澄清 / 已放行）
 *   L3 工具硬门控   —— tools/pre-execute 拦截有副作用的动作，deny 逼模型改道去问
 *
 * 只读工具永远放行：侦察本身就是在消歧。
 */

const DEFAULTS = {
  mode: 'soft-guard',          // off | soft | soft-guard | hard
  maxBlocksPerTurn: 1,
  promptSection: true,
  sectionOrder: 917,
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
  allowPrefixes: [
    'cordis_inspect_', 'list_', 'schedule_list', 'team_task_list',
  ],
}

// ── 判定器（纯函数，可单测） ────────────────────────────────────────────────

const RE_REF = /^(这个|那个|它|这些|那些|上面|刚才|前面|接着|继续|再)/
const RE_BARE_VERB =
  /^(搞|弄|处理|优化|改|看|看下|看看|整|调|修复|完善|升级|美化|重构)(一下|下|一|个|点|吧|呗)?[。.!！~～\s]*$/
const RE_SCOPE_BOMB = /(全部|所有|整个|一键|批量|自动化|整个项目)/
const RE_EMOTION = /(不行|太丑|难看|不对劲|感觉不对|有问题|不好看|好丑|怪怪的)/

const RE_CLEAR_PATH = /[A-Za-z]:[\\/]|(?:^|\s)(?:\.{1,2}\/|\/[\w.-]+)|[\w.-]+\.(?:ts|tsx|js|jsx|json|py|go|rs|md|yml|yaml|css|html|sh)\b/
const RE_CLEAR_CMD =
  /\b(nmap|git|npm|pnpm|yarn|node|python|pip|curl|wget|docker|kubectl|ffmpeg|sqlmap|hashcat|go|cargo|java|mvn|gradle|dotnet|rg)\b/
const RE_CLEAR_ID = /`[^`]+`|\b[A-Za-z_][A-Za-z0-9_]*\(\)|@[\w/.-]+|\bv?\d+\.\d+(?:\.\d+)?\b/
const RE_CLEAR_GOAL = /(验收|标准|要求|必须|不要|禁止|输出格式|交付|返回|单测|测试用例|断言)/

/**
 * 判定一条用户消息是否给出了方向。
 * @returns {{level: 'clear'|'vague'|'very-vague', score: number, reasons: string[]}}
 */
export function assess(text) {
  const t = (text || '').trim()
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

// ── 文案 ───────────────────────────────────────────────────────────────────

const PROTOCOL = [
  '## 澄清闸门（clarify-gate 运行时生效）',
  '开工前做五要素检查：① 产物形态 ② 作用对象 ③ 验收标准 ④ 约束 ⑤ 可逆性。',
  '· 只读侦察（读 / 搜 / 查文档）：直接做，侦察就是在消歧。',
  '· 有副作用动作（写 / 跑命令 / 装包 / 改配置 / 发请求）：①或②缺失 → 先调 ask_user_question，禁止猜方向。',
  '· 不可逆动作（删除 / 覆盖 / 部署 / 对外发布 / 产生费用）：先确认落点。',
  '· 纯生成任务（文案 / 起名 / 翻译 / 片段）：用占位符推进。',
  '提问规格：一次 1–2 个问题，每题 2–4 个选项并标推荐项。',
  '豁免：用户说过"直接做 / 别问了 / 你来定" → 立即执行。',
].join('\n')

function denyText(name, gate, cfg) {
  return [
    `[clarify-gate] 已拦截「${name}」：当前任务目标不明确，不允许先猜一个方向就开工。`,
    `判定缺口：${gate.reasons.join('；') || '未分类'}`,
    gate.lastText ? `用户原话：「${gate.lastText}」` : '',
    '下一步只能做一件事：调用 ask_user_question，一次问清（1–2 个问题，每题 2–4 个选项并标出推荐项）。',
    '只读工具不受限制：可以先读文件 / 搜索 / 查文档把信息补齐，再决定问什么。',
    `本章节（第 ${gate.blocks}/${cfg.maxBlocksPerTurn} 次）拦完后会自动放行，不再重复阻断。`,
  ]
    .filter(Boolean)
    .join('\n')
}

// ── 工具分类 ───────────────────────────────────────────────────────────────

function isAllowed(name, cfg) {
  if (cfg.allowlist.includes(name)) return true
  return cfg.allowPrefixes.some((p) => name.startsWith(p))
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

  /** @type {Map<string, {armed:boolean, cleared:boolean, bypass:boolean, blocks:number, reasons:string[], lastText:string}>} */
  const gates = new Map()

  function gateOf(id) {
    let g = gates.get(id)
    if (!g) {
      g = { armed: false, cleared: false, bypass: false, blocks: 0, reasons: [], lastText: '' }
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
      /* order 冲突或该层已有同名 section：跳过这一份，协议仍由 personaPrefix 承担 */
    }
  }

  // 已存在的 Agent（插件热加载时不会补发 agent/created）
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
        return
      }
      const verdict = assess(text)
      g.lastText = text.slice(0, 240)
      g.reasons = verdict.reasons
      g.armed =
        cfg.mode === 'hard'
          ? verdict.level === 'very-vague' || verdict.level === 'vague'
          : verdict.level === 'very-vague'
      return
    }

    if (event.type === 'tool/call' && event.data && event.data.name === 'ask_user_question') {
      g.cleared = true
    }
  })

  // L3：硬门控
  ctx.on('tools/pre-execute', async (exec, next) => {
    const name = exec && exec.name
    if (typeof name !== 'string') return next()

    const sessionId = exec.agent && exec.agent.id
    const g = sessionId ? gates.get(sessionId) : undefined

    // 提问本身永远放行，并解除本回合的闸门
    if (name === 'ask_user_question') {
      if (g) g.cleared = true
      return next()
    }

    if (cfg.mode === 'soft') return next()
    if (!g || !g.armed || g.cleared || g.bypass) return next()
    if (g.blocks >= cfg.maxBlocksPerTurn) return next()
    if (isAllowed(name, cfg)) return next()

    g.blocks += 1
    return { kind: 'deny', reason: denyText(name, g, cfg) }
  })
}
