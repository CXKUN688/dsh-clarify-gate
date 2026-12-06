/**
 * dsh-clarify-gate — 方向不明确时先问，而不是埋头苦干。
 *
 * 三层：
 *   L1 提示词协议   —— 每个 Agent 一份 scoped system prompt section
 *   L2 实时状态     —— section 文本随闸门状态动态变化（待澄清 / 已放行）
 *   L3 工具硬门控   —— tools/pre-execute 拦截，deny 逼模型改道去问
 *
 * 先用上下文和只读信息缩小疑问。明显缺方向时限制写入，可能有多种解释时提示模型先问。
 */

const DEFAULTS = {
  mode: 'soft-guard', // off | soft | soft-guard | hard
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
//
// 优先识别明显缺少的信息。可能有多种解释的请求仍需要模型结合上下文判断。

/** ① 整句只有指代 / 只有延续词，没有任何对象 */
const RE_PURE_REF =
  /^(?:这个|那个|它|这些|那些|这里|那里|这块|那块|上面那个|刚才那个|继续|接着|然后|下一步)(?:呢|吧|啊|呗|呀|么)?[?？。!！~～\s]*$/

/** ② 整句只有泛动作，没有对象 */
const RE_BARE_VERB =
  /^(?:搞|弄|处理|优化|改|看|看下|看看|整|调|修复|完善|升级|美化|重构|加|删|换|查)(?:一下|下|一|点|个|吧|呗|啊|呢)?[?？。!！~～\s]*$/

/** ③ 整句就是一句情绪，没说哪里不满意 */
const RE_EMOTION_ONLY =
  /^(?:(?:太|好|很|有点|挺|真)(?:丑|慢|大|小|多|少|乱|复杂|麻烦|难用))[了啦]?[?？。!！~～\s]*$|^(?:不行|不对|不对劲|有问题|难看|好丑)[了啦]?[?？。!！~～\s]*$/

/** ④ 只有范围，没有优先级 */
const RE_SCOPE_ONLY = /^(?:(?:全部|所有|整个|一键|批量|全|都)(?:项目|东西|文件|内容)?)+(?:自动化|搞定|处理|弄完)?[。!！]*$/
const RE_UNSPECIFIED_PRODUCT = /^(?:请)?(?:(?:你)?(?:能不能|能|可以|可不可以)?帮我|我想(?:要)?)?(?:做|弄|搞|写|开发|整)(?:一个|个|一款|款)?(?:插件|工具|脚本|程序|应用|系统|网站|小程序)(?:好吗|可以吗|吧|呗|吗)?[?？。!！]*$/
const RE_VAGUE_CHANGE = /^(?:请|帮我)?(?:把|给)?(?:这个|这里|首页|页面|这个页面|这份文档|报告|界面|样式)?(?:优化|完善|改好|美化|弄好看|弄漂亮|改好看)(?:一下|下|一点|点)?[?？。!！]*$/
const RE_REQUEST_LOOK = /^(?:帮我|请)?(?:看一下|看下|看看)(?:这个|那个|这里)?[?？。!！]*$/
const RE_PAUSE = /^(?:先)?(?:等等|等一下|暂停(?:一下)?|停一下|别做了|别做|别改了|算了|不用了|取消)[。!！]*$/
const RE_UNDECIDED = /^(?:不知道|没想好|还没想好|没决定|还没决定|先不选|跳过)[。!！]*$/

/** 出现任意一个，就说明用户已经说了「要做出什么」—— 不再拦截 */
const RE_PRODUCT_NOUN =
  /(工具|脚本|页面|网页|插件|功能|接口|文档|报告|图表|表格|清单|命令|配置|文件|代码|程序|服务|系统|模块|组件|测试|爬虫|机器人|小程序|网站|应用|项目|方案|计划|说明|模板|流程|规则|策略|设计|按钮|颜色|字体|布局|样式|图标|动画|提示|日志|数据|数据库|任务|问题|功能点)/

/** 反馈 / 抱怨 / 评价：这类话不是任务，不需要五要素 */
const RE_FEEDBACK =
  /(不行|不对|不对劲|有问题|错了|太.{0,2}(丑|慢|大|小|多|少|复杂|乱|麻烦)|应该|而不是|咋|怎么回事|是不是|能不能|可不可以|建议|我觉得|感觉)/

const RE_CLEAR_PATH =
  /[A-Za-z]:[\\/]|(?:^|\s)(?:\.{1,2}\/|\/[\w.-]+)|[\w.-]+\.(?:ts|tsx|js|jsx|json|py|go|rs|md|yml|yaml|css|html|sh)\b/
const RE_CLEAR_CMD =
  /\b(nmap|git|npm|pnpm|yarn|node|python|pip|curl|wget|docker|kubectl|ffmpeg|sqlmap|hashcat|go|cargo|java|mvn|gradle|dotnet|rg)\b/
const RE_CLEAR_ID = /`[^`]+`|\b[A-Za-z_][A-Za-z0-9_]*\(\)|@[\w/.-]+|\bv?\d+\.\d+(?:\.\d+)?\b/
const RE_CLEAR_GOAL = /(验收|标准|要求|必须|不要|禁止|输出格式|交付|返回|单测|测试用例|断言)/

/** 「继续 / 接着 / 下一步」这类纯延续指令 */
const RE_CONTINUATION =
  /^(继续|接着|然后|下一步|往下|再来一个|开始|go\s*on|continue)(做|下去|上)?(吧|啊|呢|呗|了)?[。.!！~～\s]*$/i

/** 「改123 / 1 和 2 / 就选 2」这类对上一轮编号清单的引用 */
const RE_NUMBERED_PICK =
  /^(?:(?:那就|就|先|直接|然后|还是|都)\s*)*(?:(?:改|做|上|来|执行|按|选|要)\s*)?[0-9]+(?:\s*[和,，、/]\s*[0-9]+)*\s*$/

/**
 * 判定一条用户消息是否给出了方向。
 *
 * @param {string} text
 * @param {{ taskClear?: boolean, awaitingAnswer?: boolean, contextExemption?: boolean, hasAttachment?: boolean, hard?: boolean }} [options]
 *   taskClear      上一轮是否建立了明确任务
 *   awaitingAnswer 上一轮是否刚问过用户（本轮是回答）
 * @returns {{ level: 'clear'|'vague'|'very-vague', score: number, reasons: string[], exempt?: string }}
 */
export function assess(text, options = {}) {
  const t = (text || '').trim()
  const exempt = options.contextExemption !== false

  // 0) 空消息不是任务
  if (!t) return verdict('clear', 'empty')
  if (RE_PAUSE.test(t)) return verdict('clear', 'pause')

  // 1) 上下文豁免：延续指令、「改123」、对刚提出的问题的回答
  if (exempt) {
    if (options.awaitingAnswer) return verdict('clear', 'answer-to-question')
    if (t.length <= 24 && RE_NUMBERED_PICK.test(t)) return verdict('clear', 'numbered-pick')
    if (options.taskClear && t.length <= 24 && RE_CONTINUATION.test(t)) {
      return verdict('clear', 'continuation')
    }
    if (options.hasAttachment && (RE_REQUEST_LOOK.test(t) || RE_PURE_REF.test(t))) {
      return verdict('clear', 'attachment')
    }
    if (options.taskClear && (RE_REQUEST_LOOK.test(t) || RE_PURE_REF.test(t))) {
      return verdict('clear', 'context-reference')
    }
  }

  // 2) 给了具体东西：路径 / 命令 / 标识符 / 验收词
  if (
    RE_CLEAR_PATH.test(t) ||
    RE_CLEAR_CMD.test(t) ||
    RE_CLEAR_ID.test(t) ||
    RE_CLEAR_GOAL.test(t)
  ) {
    return verdict('clear', 'explicit-detail')
  }

  // 3) 缺少任务对象或用途时主动消歧。可能有多个改进方向时先判断上下文。
  if (RE_UNSPECIFIED_PRODUCT.test(t)) {
    return options.taskClear || options.hasAttachment ? hint('产物用途尚未明确') : blocked('产物用途尚未明确')
  }
  if (RE_PURE_REF.test(t)) return blocked('只有指代，没有对象')
  if (RE_BARE_VERB.test(t) || RE_REQUEST_LOOK.test(t)) return blocked('只有动作，没有对象')
  if (RE_EMOTION_ONLY.test(t)) return blocked('只说了不满意，没说哪里')
  if (RE_SCOPE_ONLY.test(t)) {
    return blocked('只有范围，没有优先级')
  }
  if (RE_VAGUE_CHANGE.test(t)) return hint('改进方向可能不止一个')

  // 4) 反馈 / 提问：不是任务，不需要五要素
  if (RE_FEEDBACK.test(t)) return verdict('clear', 'feedback')
  if (/[?？]\s*$/.test(t)) return verdict('clear', 'question')

  // 5) 只有 hard 档才会去追很短又没有产物的句子
  if (options.hard && t.length <= 10 && !RE_PRODUCT_NOUN.test(t)) {
    return hint('太短，建议先确认一句')
  }

  // 6) 其余一律放行
  return verdict('clear', 'default-allow')
}

function verdict(level, exempt, reasons = []) {
  return { level, score: 0, reasons, exempt }
}

function blocked(why) {
  return { level: 'very-vague', score: 2, reasons: [why] }
}

function hint(why) {
  return { level: 'vague', score: 1, reasons: [why] }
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
    String.raw`>`,
  ].join('|'),
  'i',
)

const PW_READ = new RegExp(
  [
    String.raw`^git\s+(?:status|log|diff|show|rev-parse|describe|ls-files|blame|shortlog|tag\s+--list)\b`,
    String.raw`^git\s+(?:branch(?:\s+(?:-a|-r|--list|--show-current))?|remote(?:\s+(?:-v|--verbose))?)$`,
    String.raw`^gh\s+(?:auth\s+status|repo\s+view|repo\s+list|release\s+list|release\s+view|pr\s+view|pr\s+list|pr\s+diff|run\s+list|issue\s+view|issue\s+list|search|status|--version)\b`,
    String.raw`^(?:cd|Set-Location|pushd|popd)\b`,
    String.raw`^(?:ls|dir|Get-ChildItem|gci)\b`,
    String.raw`^(?:cat|type|Get-Content|gc|head|tail|more)\b`,
    String.raw`^(?:rg|grep|findstr|Select-String)\b`,
    String.raw`^(?:Get-Command|Get-Item|Get-Date|Get-Location|Get-Process|Get-Help|Select-Object|Measure-Object)\b`,
    String.raw`^(?:whoami|where|which|Test-Path|Resolve-Path|pwd|echo|Write-Output)\b`,
    String.raw`^(?:node|npm|pnpm|python|pip|git|gh|go|cargo|docker|kubectl|dotnet)\s+(?:-v|--version|view|info|outdated|why)\b`,
    String.raw`^npm\s+ls\b`,
    String.raw`^pnpm\s+list\b`,
  ].join('|'),
  'i',
)

const PW_DESTRUCTIVE =
  /(?:^|[|;&\s])(?:rm|del|erase|rmdir|rd|Remove-Item|ri|format|truncate)\b|\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*[fd])/i

/**
 * 一条 shell 命令是否只读。
 * 复合命令（&& || ;）要求每一段都只读；出现重定向或任何写操作直接判否。
 */
export function shellIsReadOnly(command) {
  if (!command || typeof command !== 'string') return false
  const cleaned = command.replace(/2>&1|>&2|2>\$null/gi, ' ').trim()
  if (!cleaned) return false
  if (PW_WRITE.test(cleaned) || /[`&{}]|\$\(/.test(cleaned.replaceAll('&&', ''))) return false
  const segments = cleaned.split(/&&|\|\|?|[;\r\n]/).map((s) => s.trim()).filter(Boolean)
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
    header: '确认对象',
    ask: () => '你希望我看哪一部分，或者帮你改什么？',
    options: [
      { label: '先看并告诉我发现', description: '先给反馈' },
      { label: '我补一句要改哪里', description: '根据你给的对象和方向继续' },
    ],
  },
  purpose: { header: '确认用途', ask: () => '你希望它帮你解决什么问题？' },
  direction: { header: '确认方向', ask: () => '你最希望改善哪一方面？' },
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
  '只有指代，没有对象': 'ref',
  '只有动作，没有对象': 'bare',
  '只说了不满意，没说哪里': 'emotion',
  '只有范围，没有优先级': 'scope',
  '产物用途尚未明确': 'purpose',
  '改进方向可能不止一个': 'direction',
  '太短，建议先确认一句': 'context',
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
      ...(TEMPLATES[k].options && { options: TEMPLATES[k].options }),
    })),
  }
}

// ── 文案 ───────────────────────────────────────────────────────────────────

const PROTOCOL = [
  '## 澄清需求',
  '· 先看对话、附件和已有材料，允许只读调查。用户的简短回复和指代应结合当前话题理解。',
  '· 如果仍不知道用户想达成什么、要处理哪个对象，或几种合理理解会产生明显不同的结果，在动手前主动调用 ask_user_question。这个原则也适用于可撤回但返工大的任务。',
  '· 默认只问一个会改变下一步的问题。已有具体选项时给 2–3 个，答案开放时允许自由输入。避免要求用户先给出完整需求。',
  '· 用户只说要做一个插件、工具或脚本时，先单独问它要解决什么问题。用途明确之后，再考虑安装位置、实现形式和验收等细节。',
  '· 有效答复前继续独立的只读工作，暂停依赖该答案的改动。跳过、超时、失败均不能替用户作出决定。',
  '· 目标已经明确时直接继续。用户把次要选择交给你时，可说明采用的低风险默认做法。用户要求暂停时停止相关工作。',
  '· 删除、覆盖原件、部署、对外发布或产生费用，需要对本次动作及目标取得明确确认。',
].join('\n')

function denyText(name, gate) {
  const payload = suggestQuestions(gate.reasons, gate.snippet)
  return [
    `[clarify-gate] 已拦截「${name}」：当前任务目标不明确，不允许先猜一个方向就开工。`,
    `判定缺口：${gate.reasons.join('；') || '未分类'}`,
    gate.question ? '已有问题等待回答。需要该答案的改动暂缓，避免重复提问。' : '先使用上下文和只读材料，仍不明确时主动调用 ask_user_question。围绕下面列出的首要缺口提一个问题：',
    gate.question ? '' : JSON.stringify(payload),
    '',
    '只读工具不受限制（read / glob / grep / web / 只读 shell 命令），可以先补齐信息再问。',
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
    bypassRe = new RegExp(`^(?:${cfg.bypassRegex})[。!！]*$`)
  } catch {
    bypassRe = new RegExp(`^(?:${DEFAULTS.bypassRegex})[。!！]*$`)
  }

  /** @type {Map<string, any>} */
  const gates = new Map()
  let nextConfirmation = 0

  function gateOf(id) {
    let g = gates.get(id)
    if (!g) {
      g = {
        armed: false,
        reasons: [],
        snippet: '',
        seenMessages: new Set(),
        taskClear: false,
        paused: false,
        question: null,
        action: null,
        cwd: null,
      }
      gates.set(id, g)
    }
    return g
  }

  function sectionText(id) {
    const g = gates.get(id)
    if (!g) return PROTOCOL
    if (g.paused) return `${PROTOCOL}\n[clarify-gate] 用户已要求暂停或结束，停止相关工作并简要说明进度。`
    if (g.question) return `${PROTOCOL}\n[clarify-gate] 等待已提出的问题得到有效答复，依赖该答复的工作先暂停。`
    if (!g.reasons.length) return PROTOCOL
    const status = g.armed ? '待澄清' : '请结合上下文判断是否需要澄清'
    const example = JSON.stringify(suggestQuestions(g.reasons, g.snippet))
    return `${PROTOCOL}\n[clarify-gate] 状态：${status} · 缺口：${g.reasons.join('；')} · 可调整的提问示例：${example}`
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

  function settleQuestion(g, callId, value, failed = false) {
    const question = g.question
    if (!question || question.callId !== callId) return
    if (!failed && value?.pending) return
    g.question = null
    if (failed || !Array.isArray(value?.answers) || !question.ids.length) return
    if (question.actionId) {
      if (g.action?.id === question.actionId) {
        g.action.approved = value.answers.some(answer => answer?.id === question.actionId &&
          answer.selected?.length === 1 && answer.selected[0] === '确认执行')
      }
      return
    }
    if (question.ids.every(id => value.answers.some(answer => answer?.id === id && hasAnswer(answer)))) {
      g.armed = false
      g.reasons = []
      g.taskClear = true
    }
  }

  function receive(g, message) {
    const kind = message?.source?.kind
    if (!message || (kind && kind !== 'user' && kind !== 'user-question-reply')) return
    const identity = message.id ?? message
    if (g.seenMessages.has(identity)) return
    g.seenMessages.add(identity)
    if (g.seenMessages.size > 64) g.seenMessages.delete(g.seenMessages.values().next().value)

    const text = textOf(message)
    if (kind === 'user-question-reply') {
      settleQuestion(g, message.source.callId, parseResult(text))
      return
    }
    const hasAttachment = Array.isArray(message.content) && message.content.some(block => block && block.type !== 'text')
    if (!text && !hasAttachment) return
    g.action = null
    if (g.question?.actionId) g.question = null
    if (RE_PAUSE.test(text)) {
      g.paused = true
      g.taskClear = false
      g.question = null
      g.armed = false
      g.reasons = []
      return
    }
    if (g.reasons.length && RE_UNDECIDED.test(text)) return
    if (bypassRe.test(text) || /^(?:都行|随便|都可以)[。!！]*$/.test(text)) {
      if (g.armed && !g.taskClear) return
      if (g.reasons.length) {
        g.armed = false
        g.reasons = []
        g.question = null
        return
      }
    }

    const result = assess(text, {
      taskClear: g.taskClear,
      contextExemption: cfg.contextExemption,
      hasAttachment,
      hard: cfg.mode === 'hard',
    })

    g.paused = false
    g.snippet = text.slice(0, 20)
    g.reasons = result.reasons
    g.question = null
    g.armed = result.level === 'very-vague' || (cfg.mode === 'hard' && result.level === 'vague')
    g.taskClear = result.level === 'clear' && !['question', 'feedback'].includes(result.exempt)
  }

  // 宿主先领取消息，再组装提示词。pre-step 和消息事件用于替代入口。
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (agent?.id) receive(gateOf(agent.id), message)
  }, { global: true })
  ctx.on('agent/pre-step', async (payload, next) => {
    if (payload?.agent?.id && Array.isArray(payload.messages)) {
      const g = gateOf(payload.agent.id)
      for (const message of payload.messages) {
        if (message?.role === 'user') receive(g, message)
      }
    }
    return next()
  })

  ctx.on('session/event', (session, event) => {
    if (!session?.id || !event) return
    const g = gateOf(session.id)
    if (event.type === 'user/message') {
      receive(g, event.data)
    } else if (event.type === 'tool/call' && event.data?.name === 'ask_user_question') {
      const questions = normalizeArgs(event.data.arguments)?.questions
      if (Array.isArray(questions) && typeof event.data.callId === 'string') {
        const action = g.action
        const ids = questions.map(item => item?.id).filter(id => typeof id === 'string')
        const actionId = action && questions.some(item => item?.id === action.id && item.question === action.prompt) ? action.id : null
        if (actionId || g.reasons.length) g.question = { callId: event.data.callId, ids, actionId }
      }
    } else if (event.type === 'tool/result') {
      const result = event.data?.message
      if (result) settleQuestion(g, result.toolCallId, parseResult(textOf(result)), result.isError || Boolean(event.data.error))
    } else if (event.type === 'turn/end' && event.data?.reason?.kind === 'aborted') {
      g.question = null
      g.action = null
    } else if (event.type === 'working-directory/change') {
      g.cwd = event.data?.cwd ?? null
      g.action = null
      if (g.question?.actionId) g.question = null
    }
  }, { global: true })

  // L3：硬门控
  ctx.on('tools/pre-execute', async (exec, next) => {
    const name = exec && exec.name
    if (typeof name !== 'string') return next()

    const sessionId = exec.agent && exec.agent.id
    const g = sessionId ? gateOf(sessionId) : undefined
    const args = normalizeArgs(exec.arguments)

    if (name === 'ask_user_question' || cfg.mode === 'soft' || !g) return next()
    if (g.paused) return { kind: 'deny', reason: '[clarify-gate] 用户已要求暂停，等待新的指示。' }

    const needsConfirmation = cfg.requireOnIrreversible && isDestructiveCall(name, args)
    if (g.armed && (needsConfirmation || !isReadOnlyCall(name, args, cfg))) {
      return { kind: 'deny', reason: denyText(name, g) }
    }
    if (!needsConfirmation) return next()

    const command = args.command.trim()
    const workdir = args.workdir || g.cwd || '当前工作目录'
    const key = JSON.stringify([name, g.cwd, workdir, command])
    if (g.action?.key === key && g.action.approved) {
      g.action = null
      return next()
    }
    if (g.action?.key !== key) {
      const id = `gate_action_${++nextConfirmation}`
      g.action = { id, key, prompt: `确认在「${workdir}」执行以下命令吗？\n${command}`, approved: false }
      if (g.question?.actionId) g.question = null
    }
    const questions = [{
      id: g.action.id,
      header: '确认执行',
      question: g.action.prompt,
      options: [{ label: '暂不执行' }, { label: '确认执行' }],
    }]
    return { kind: 'deny', reason: [
      '[clarify-gate] 这条命令可能造成不可逆的改动。调用 ask_user_question 原样确认本次命令，收到「确认执行」后才可重试。',
      JSON.stringify({ questions }),
    ].join('\n') }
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
  const command = args?.command
  return typeof command === 'string' && isDestructiveCommand(command)
}

function parseResult(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function hasAnswer(answer) {
  return (Array.isArray(answer.selected) && answer.selected.some(value => typeof value === 'string' && value.trim())) ||
    (typeof answer.custom === 'string' && Boolean(answer.custom.trim()) && !RE_UNDECIDED.test(answer.custom.trim()))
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
