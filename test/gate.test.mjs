/**
 * dsh-clarify-gate 测试。无框架、无依赖：node test/gate.test.mjs
 */
import assert from 'node:assert/strict'
import {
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

console.log('\n# 基础判定')
const base = [
  ['优化一下', 'very-vague'],
  ['帮我搞个插件', 'very-vague'],
  ['把这个弄好看点', 'very-vague'],
  ['太丑了', 'very-vague'],
  ['整个项目全自动化', 'very-vague'],
  ['帮我改个 bug', 'very-vague'],
  ['git status', 'clear'],
  ['把 C:\\work\\a.ts 第 10 行改成 return 1', 'clear'],
  ['跑一下 pnpm test', 'clear'],
  ['nmap -sV -p 80 10.0.0.5', 'clear'],
  ['帮我写个插件，目的是让你在不明确目标时多问而不是埋头苦干，先写方案', 'clear'],
  ['优化下 checkPrivilege() 的性能，验收标准是 p99 < 50ms', 'clear'],
  ['这个接口返回 500，日志是 TypeError: x is undefined', 'clear'],
  ['帮我把这个项目的配置文件整理一下好吗', 'vague'],
]
for (const [text, expected] of base) {
  test(`assess(${JSON.stringify(text)}) === ${expected}`, () => {
    assert.equal(level(text), expected)
  })
}

console.log('\n# 上下文豁免（修正 2）')
test('「继续」在上一轮任务明确时放行', () => {
  assert.equal(level('继续', { taskClear: true }), 'clear')
})
test('「继续」在上一轮任务不明时仍然拦', () => {
  assert.equal(level('继续'), 'very-vague')
})
test('「接着做」在任务明确时放行', () => {
  assert.equal(level('接着做', { taskClear: true }), 'clear')
})
test('「那就先改123」按编号引用放行', () => {
  assert.equal(level('那就先改123'), 'clear')
})
test('「1和2」按编号引用放行', () => {
  assert.equal(level('1和2'), 'clear')
})
test('刚问过用户时，简短回答放行', () => {
  assert.equal(level('用 A 方案', { awaitingAnswer: true }), 'clear')
})
test('没有提问上下文时，简短回答仍然拦', () => {
  assert.equal(level('用 A 方案'), 'very-vague')
})
test('豁免可被关闭', () => {
  assert.equal(level('继续', { taskClear: true, contextExemption: false }), 'very-vague')
})

console.log('\n# 动作级判定（修正 1）')
const readOnlyShell = [
  'git status',
  'git log --oneline -3',
  'gh auth status',
  'gh repo view CXKUN688/dsh-clarify-gate',
  'Get-ChildItem C:\\Users\\cxk\\Documents',
  'cat package.json',
  'npm view dsh-clarify-gate version',
  'node --version',
  'whoami',
  'rg clarify-gate src',
]
for (const command of readOnlyShell) {
  test(`只读 shell: ${command}`, () => {
    assert.equal(shellIsReadOnly(command), true)
  })
}

const writeShell = [
  'rm -rf build',
  'npm install',
  'pnpm add dsh-clarify-gate',
  'git push origin main',
  'git commit -m "x"',
  'echo hi > a.txt',
  'Set-Content a.txt hi',
  'git status && npm install',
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
  assert.equal(isDestructiveCommand('git reset --hard HEAD'), true)
  assert.equal(isDestructiveCommand('git status'), false)
})

console.log('\n# 现成问题（修正 3）')
test('指代缺口 → 确认对象问题', () => {
  const payload = suggestQuestions(['只有指代没有对象'], '把这个弄好看点')
  assert.equal(payload.questions.length, 1)
  assert.equal(payload.questions[0].header, '确认对象')
  assert.ok(payload.questions[0].question.includes('把这个弄好看点'))
  assert.ok(payload.questions[0].options.length >= 2)
})
test('两个缺口 → 两个问题，且每问都有选项', () => {
  const payload = suggestQuestions(['范围过大且无优先级', '缺少上下文与验收标准'], '全都做了')
  assert.equal(payload.questions.length, 2)
  for (const q of payload.questions) {
    assert.ok(q.options.length >= 2)
    assert.ok(q.options.every((o) => typeof o.label === 'string' && o.label.length > 0))
  }
})
test('空 reasons 也有兜底问题', () => {
  const payload = suggestQuestions([], 'x')
  assert.equal(payload.questions.length, 1)
  assert.equal(payload.questions[0].header, '确认验收')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) process.exitCode = 1
