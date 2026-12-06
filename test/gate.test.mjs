/**
 * dsh-clarify-gate 测试。无框架、无依赖：node test/gate.test.mjs
 *
 * 覆盖日常输入、工具分类、提示词和宿主事件。
 */
import assert from 'node:assert/strict'
import {
  apply,
  assess,
  isDestructiveCommand,
  isReadOnlyCall,
  shellIsReadOnly,
  suggestQuestions,
} from '../index.js'

let passed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

function level(text, options) {
  return assess(text, options).level
}

console.log('\n# 放行：普通用户的日常说法（这是默认行为）')
const shouldAllow = [
  '这个页面全部改蓝',
  '把首页按钮改蓝，深浅你定',
  '帮我弄个能看股票的小工具',
  '帮我做个记账的东西',
  '你能帮我做个能自动整理下载文件夹的工具吗',
  '帮我改个 bug',
  '帮我看看为什么报错',
  '我这个页面太慢了，帮我优化下',
  '能不能把首页的按钮换个颜色',
  '我想给这个项目加个搜索功能',
  '这个插件挺有意思，能不能加个开关',
  '帮我整理一下这些文件',
]
for (const text of shouldAllow) {
  test(`放行 ${JSON.stringify(text)}`, () => {
    assert.equal(level(text), 'clear')
  })
}

console.log('\n# 放行：反馈 / 抱怨 / 提问 —— 这不是任务，不需要五要素')
const shouldAllowFeedback = [
  '你这咋啥也拦，这样不行，你要明确一点，大部分人都不是专业的，你要分别哪些拦下哪些放行',
  '这样做不对',
  '我感觉这个设计有问题',
  '你这个限制太严了',
  '为什么这里会报错',
  '这个怎么用',
]
for (const text of shouldAllowFeedback) {
  test(`放行反馈 ${JSON.stringify(text.slice(0, 18))}…`, () => {
    assert.equal(level(text), 'clear')
  })
}

console.log('\n# 放行：已经给了具体东西')
const shouldAllowExplicit = [
  'git status',
  '把 C:\\work\\a.ts 第 10 行改成 return 1',
  '跑一下 pnpm test',
  '优化下 checkPrivilege() 的性能，验收标准是 p99 < 50ms',
  '这个接口返回 500，日志是 TypeError: x is undefined',
]
for (const text of shouldAllowExplicit) {
  test(`放行 ${JSON.stringify(text)}`, () => {
    assert.equal(level(text), 'clear')
  })
}

console.log('\n# 拦截：只有这四种极窄形态')
const shouldBlock = [
  ['优化一下', '只有动作，没有对象'],
  ['弄一下', '只有动作，没有对象'],
  ['看看', '只有动作，没有对象'],
  ['这个', '只有指代，没有对象'],
  ['它', '只有指代，没有对象'],
  ['继续', '只有指代，没有对象'],
  ['太丑了', '只说了不满意，没说哪里'],
  ['不行', '只说了不满意，没说哪里'],
  ['整个项目全自动化', '只有范围，没有优先级'],
  ['全部一键搞定', '只有范围，没有优先级'],
]
for (const [text, reason] of shouldBlock) {
  test(`拦截 ${JSON.stringify(text)} → ${reason}`, () => {
    const result = assess(text)
    assert.equal(result.level, 'very-vague')
    assert.deepEqual(result.reasons, [reason])
  })
}

console.log('\n# 上下文豁免')
test('「继续」在上一轮任务明确时放行', () => {
  assert.equal(level('继续', { taskClear: true }), 'clear')
})
test('「接着做」在任务明确时放行', () => {
  assert.equal(level('接着做', { taskClear: true }), 'clear')
})
test('「那就先改123」按编号引用放行', () => {
  assert.equal(level('那就先改123'), 'clear')
  assert.equal(assess('那就先改123').exempt, 'numbered-pick')
})
test('「1和2」按编号引用放行', () => {
  assert.equal(level('1和2'), 'clear')
})
test('刚问过用户时，简短回答放行', () => {
  assert.equal(level('用 A 方案', { awaitingAnswer: true }), 'clear')
})
test('没有提问上下文时，「用 A 方案」按普通任务放行', () => {
  assert.equal(level('用 A 方案'), 'clear')
})
test('豁免可被关闭', () => {
  assert.equal(level('继续', { taskClear: true, contextExemption: false }), 'very-vague')
})

console.log('\n# 判定理由可追溯')
test('每个放行都带得出理由', () => {
  assert.equal(assess('帮我做个记账的东西').exempt, 'default-allow')
  assert.equal(assess('为什么这里报错').exempt, 'default-allow')
  assert.equal(assess('这样做不对').exempt, 'feedback')
  assert.equal(assess('这个怎么用？').exempt, 'question')
  assert.equal(assess('git status').exempt, 'explicit-detail')
})

console.log('\n# 动作级判定：只读 shell 放行')
const readOnlyShell = [
  'git status',
  'git log --oneline -3',
  'git tag --list',
  'gh auth status',
  'gh repo view CXKUN688/dsh-clarify-gate',
  'Get-ChildItem C:\\Users\\cxk\\Documents',
  'Get-Date',
  'cat package.json',
  'npm view dsh-clarify-gate version',
  'node --version',
  'whoami',
  'rg clarify-gate src',
  'cd C:\\Users\\cxk\\Documents',
  'cd repo; git log --oneline -3',
  'Set-Location repo; git status',
]
for (const command of readOnlyShell) {
  test(`只读 shell: ${command}`, () => {
    assert.equal(shellIsReadOnly(command), true)
  })
}

console.log('\n# 动作级判定：写操作仍然拦')
const writeShell = [
  'rm -rf build',
  'npm install',
  'pnpm add dsh-clarify-gate',
  'git push origin main',
  'git commit -m "x"',
  'git tag -a v1 -m x',
  'echo hi > a.txt',
  'Set-Content a.txt hi',
  'git status && npm install',
  'cd repo; rm -rf build',
  'Get-ChildItem . | Remove-Item',
  'Get-ChildItem . | Export-Csv output.csv',
  'git branch --move old new',
  'git remote set-url origin https://example.invalid/repo',
  'Write-Output hello > $output',
  'del /q *.log',
  '',
]
for (const command of writeShell) {
  test(`非只读 shell: ${command || '(空)'}`, () => {
    assert.equal(shellIsReadOnly(command), false)
  })
}

test('重定向判定不受 2>&1 干扰', () => {
  assert.equal(shellIsReadOnly('git status 2>&1'), true)
})
test('pwsh 的只读命令通过 isReadOnlyCall', () => {
  assert.equal(isReadOnlyCall('pwsh', { command: 'git status' }), true)
})
test('pwsh 的写命令不通过 isReadOnlyCall', () => {
  assert.equal(isReadOnlyCall('pwsh', { command: 'rm -rf x' }), false)
})
test('read 永远只读', () => {
  assert.equal(isReadOnlyCall('read', { file_path: 'a.ts' }), true)
})
test('不可逆动作识别', () => {
  assert.equal(isDestructiveCommand('rm -rf build'), true)
  assert.equal(isDestructiveCommand('Remove-Item build'), true)
  assert.equal(isDestructiveCommand('git reset --hard HEAD'), true)
  assert.equal(isDestructiveCommand('git status'), false)
})

console.log('\n# 现成问题')
test('指代缺口 → 确认对象问题', () => {
  const payload = suggestQuestions(['只有指代，没有对象'], '把这个弄好看点')
  assert.equal(payload.questions.length, 1)
  assert.equal(payload.questions[0].header, '确认对象')
  assert.ok(payload.questions[0].options.length >= 2)
})
test('两个缺口 → 两个问题，且每问都有选项', () => {
  const payload = suggestQuestions(['只有范围，没有优先级', '只有动作，没有对象'], '全都做了')
  assert.equal(payload.questions.length, 2)
  for (const q of payload.questions) {
    assert.ok(q.options.length >= 2)
    assert.ok(q.options.every((o) => typeof o.label === 'string' && o.label.length > 0))
  }
})
test('空 reasons 也有兜底问题', () => {
  const payload = suggestQuestions([], 'x')
  assert.equal(payload.questions.length, 1)
})

function fixture(config) {
  const hooks = new Map()
  let section
  const agent = {
    id: 'fixture',
    ctx: { systemPrompt: { section(value) { section = value; return () => {} } } },
  }
  apply({
    on(name, fn) { hooks.set(name, fn) },
    get() { return { list: () => [agent] } },
    effect() {},
  }, config)
  const session = (type, data) => hooks.get('session/event')(agent, { type, data })
  const claim = message => hooks.get('agent/inbox/claimed')?.({ agent, message })
  return {
    claim,
    session,
    user(id, content, source = { kind: 'user' }) {
      const message = { id, role: 'user', source, content }
      claim(message)
      session('user/message', message)
    },
    section: () => section.text(),
    call: (name, args = {}) => hooks.get('tools/pre-execute')({ agent, name, arguments: args }, () => ({ kind: 'allow' })),
    question(callId, questions = [{ id: 'direction' }]) {
      session('tool/call', { callId, name: 'ask_user_question', arguments: JSON.stringify({ questions }) })
    },
    result(toolCallId, value, isError = false) {
      session('tool/result', { message: { toolCallId, isError, content: [{ type: 'text', text: JSON.stringify(value) }] } })
    },
  }
}

test('未说明用途的插件有具体澄清问题，首页优化有方向提示', () => {
  const result = assess('帮我做个插件')
  assert.equal(result.level, 'very-vague')
  assert.match(suggestQuestions(result.reasons, '帮我做个插件').questions[0].question, /解决什么问题/)
  assert.equal(level('把首页优化一下'), 'vague')
})

test('宿主开始组装提示词前已收到本轮澄清提示', () => {
  const f = fixture()
  f.claim({ id: 'm1', role: 'user', source: { kind: 'user' }, content: '帮我做个插件' })
  assert.match(f.section(), /待澄清.*用途/)
  assert.match(f.section(), /在动手前主动调用 ask_user_question/)
})

async function asyncTest(name, fn) {
  await fn().then(() => {
    passed += 1
    console.log(`  ok   ${name}`)
  }, error => {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error.stack}`)
  })
}

console.log('\n# DSH 事件与完整交互')
await asyncTest('从收到请求、探索、提问到有效答复与切换请求', async () => {
  const f = fixture()
  f.user('m1', '这个')
  assert.equal((await f.call('read')).kind, 'allow')
  assert.equal((await f.call('write')).kind, 'deny')
  assert.equal((await f.call('write')).kind, 'deny')
  f.question('q1')
  assert.equal((await f.call('ask_user_question')).kind, 'allow')
  f.result('q1', {}, true)
  assert.equal((await f.call('write')).kind, 'deny')
  f.question('q2')
  f.result('q2', { answers: [{ id: 'direction', selected: [] }] })
  assert.equal((await f.call('write')).kind, 'deny')
  f.question('q3')
  f.result('q3', { pending: true })
  assert.equal((await f.call('write')).kind, 'deny')
  f.user('m2', JSON.stringify({ answers: [{ id: 'direction', selected: ['首页'] }] }), { kind: 'user-question-reply', callId: 'q3' })
  assert.equal((await f.call('write')).kind, 'allow')
  f.user('m3', '看看')
  f.user('m4', [{ type: 'image' }])
  assert.doesNotMatch(f.section(), /状态：待澄清/)
  assert.equal((await f.call('write')).kind, 'allow')
  f.user('m5', '“直接做”是什么意思？')
  f.user('m6', '帮我做个插件')
  assert.match(f.section(), /待澄清/)
  f.question('q4')
  f.result('q4', { answers: [{ id: 'direction', selected: [], custom: '做一个截图识字插件' }] })
  assert.equal((await f.call('write')).kind, 'allow')
})

await asyncTest('暂停阻止后续动作，日常明确消息可继续', async () => {
  const f = fixture()
  f.user('m1', '把首页按钮改蓝')
  f.user('m2', '等等')
  assert.match(f.section(), /用户已要求暂停/)
  assert.equal((await f.call('write')).kind, 'deny')
  f.user('m3', '把首页按钮改绿')
  assert.equal((await f.call('write')).kind, 'allow')
})

await asyncTest('重复正文的新消息仍结合当前任务判断，旧事件不覆盖它', async () => {
  const f = fixture()
  const first = { id: 'm1', role: 'user', source: { kind: 'user' }, content: '继续' }
  f.claim(first)
  assert.equal((await f.call('write')).kind, 'deny')
  f.user('m2', '把首页按钮改绿')
  f.user('m3', '继续')
  f.session('user/message', first)
  assert.equal((await f.call('write')).kind, 'allow')
})

await asyncTest('无效答案和已作废问题的迟到答复不能解除拦截', async () => {
  const f = fixture()
  f.user('m1', '帮我做个插件')
  f.question('q1')
  f.session('turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } })
  f.user('m2', '帮我做个插件')
  f.question('q2')
  f.user('m3', JSON.stringify({ answers: [{ id: 'direction', selected: ['做识字工具'] }] }), { kind: 'user-question-reply', callId: 'q1' })
  f.result('q2', { answers: [{ id: 'direction', selected: [], custom: '没想好' }] })
  assert.equal((await f.call('write')).kind, 'deny')
})

await asyncTest('普通模式对多种方向先提示，严格模式限制写入', async () => {
  const ordinary = fixture()
  const hard = fixture({ mode: 'hard' })
  ordinary.user('m1', '把首页优化一下')
  hard.user('m1', '把首页优化一下')
  assert.match(ordinary.section(), /改进方向可能不止一个/)
  assert.equal((await ordinary.call('write')).kind, 'allow')
  assert.equal((await hard.call('write')).kind, 'deny')
})

await asyncTest('删除需明确确认同一动作，只放行一次', async () => {
  const f = fixture()
  f.user('m1', '看看 build 和 dist，有问题告诉我')
  const command = { command: 'Remove-Item build' }
  const first = await f.call('pwsh', command)
  assert.equal(first.kind, 'deny')
  const { questions } = JSON.parse(first.reason.split('\n').find(line => line.startsWith('{')))
  assert.match(questions[0].question, /Remove-Item build/)
  assert.equal((await f.call('pwsh', command)).kind, 'deny')
  f.question('q1', questions)
  f.result('q1', { answers: [{ id: questions[0].id, selected: ['暂不执行'] }] })
  assert.equal((await f.call('pwsh', command)).kind, 'deny')
  f.question('q2', questions)
  f.result('q2', { answers: [{ id: questions[0].id, selected: ['确认执行'] }] })
  assert.equal((await f.call('pwsh', command)).kind, 'allow')
  assert.equal((await f.call('pwsh', { command: 'Remove-Item dist' })).kind, 'deny')
  assert.equal((await f.call('pwsh', command)).kind, 'deny')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exitCode = 1
