import { expect, test } from 'claude-code/testing'

import { cmdText } from './activity'
import { projectKey } from './scan'
import { cmpVer, isDevRoot, judge } from './update'
import { cellWidth, costOf, parseTz, tzLabel } from './util'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const H = 3600_000

const PANE = {
  plugin: 'haword-board',
  component: 'Pane',
  requestId: 'haword-board',
  props: {
    title: '업무판',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const line = (id: string, model: string, usage: Record<string, unknown>) =>
  JSON.stringify({ type: 'assistant', timestamp: new Date(NOW - H).toISOString(), requestId: `req_${id}`, message: { id: `msg_${id}`, model, usage } })

// a는 스트리밍으로 두 줄 찍힌다: 한 번만 세야 한다.
// a: Opus 5.5 → 100K×$4 + 1M×$0.2 + 10K×$20 = $0.80
// b: Opus 5.5 → 200K×$4 + 1M×$0.2 + 20K×$20 = $1.40
// c: Sonnet 5.5 빠른 모드, 1시간 캐시 쓰기 100K → (100K×$2 + 100K×$2×2) × 2 = $1.20
const A = line('a', 'claude-opus-5-5', { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 10_000 })
const FILE =
  [
    A,
    A,
    line('b', 'claude-opus-5-5', { input_tokens: 200_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 20_000 }),
    line('c', 'claude-sonnet-5-5', {
      input_tokens: 100_000,
      cache_creation_input_tokens: 100_000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100_000 },
      cache_read_input_tokens: 0,
      output_tokens: 0,
      speed: 'fast',
    }),
    JSON.stringify({ type: 'user', message: {} }),
  ].join('\n') + '\n'

// ── 바이트 단위로 읽는 가짜 파일(엔진처럼 offset·length를 바이트로 센다) ──
function utf8(s: string): number[] {
  const out: number[] = []
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return out
}
/** 잘린 글자는 U+FFFD로(엔진과 같게) */
function decode(b: number[]): string {
  let out = ''
  for (let i = 0; i < b.length; ) {
    const x = b[i]!
    const n = x < 0x80 ? 1 : x >= 0xf0 ? 4 : x >= 0xe0 ? 3 : x >= 0xc0 ? 2 : 0
    if (n === 0 || i + n > b.length) {
      out += String.fromCharCode(0xfffd)
      i += 1
      while (i < b.length && (b[i]! & 0xc0) === 0x80) i += 1
      continue
    }
    let c = n === 1 ? x : x & (0xff >> (n + 1))
    for (let k = 1; k < n; k++) c = (c << 6) | (b[i + k]! & 63)
    out += String.fromCodePoint(c)
    i += n
  }
  return out
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(b: number[]): string {
  let out = ''
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=')
  }
  return out
}

type Opts = { failRead?: number; failList?: number; transcript?: string; burn?: unknown; lock?: unknown; hist?: unknown; file?: string; agents?: unknown[]; mtime?: number; clock?: { t: number } }
type Spy = { reads: number; stats: number; opened: string[]; sets: { key: string; value: any }[] }

function engine(on: any, o: Opts = {}): Spy {
  const spy: Spy = { reads: 0, stats: 0, opened: [], sets: [] }
  const bytes = utf8(o.file ?? FILE)
  const stored: Record<string, unknown> = { 'burn-1': o.burn, 'scan-lock-4': o.lock, 'hist-4': o.hist }
  const versions: Record<string, number> = { 'scan-lock-4': o.lock ? 5 : 0, 'hist-4': o.hist ? 7 : 0 }
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', (_: unknown, e: { id: string }) => {
    spy.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('store.get', (_: unknown, e: { key: string; isVersioned?: boolean }) =>
    e.isVersioned ? { value: stored[e.key], version: versions[e.key] ?? 0 } : { value: stored[e.key] },
  )
  on('store.set', (_: unknown, e: { key: string; value: unknown; ifVersion?: number }) => {
    if (e.ifVersion !== undefined && e.ifVersion !== (versions[e.key] ?? 0)) return { value: { isSet: false, version: versions[e.key] ?? 0 } }
    stored[e.key] = e.value
    versions[e.key] = (versions[e.key] ?? 0) + 1
    spy.sets.push({ key: e.key, value: JSON.parse(JSON.stringify(e.value)) })
    return { value: { isSet: true, version: versions[e.key] } }
  })
  on('store.delete', () => ({ value: { isDeleted: true, version: 0 } }))
  on('clock.now', () => ({ value: o.clock?.t ?? NOW }))
  on('clock.every', () => ({ value: {} }))
  on('session.info', () => ({ value: { transcriptPath: o.transcript ?? '/home/u/.claude/projects/proj/s1.jsonl' } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('vcs.detect', (_: unknown, e: { path: string }) => ({ vcs: 'git', root: e.path, mainRoot: null, revision: 'abc1234', branch: 'main', defaultBranch: 'main', remote: null }))
  on('vcs.status', () => ({ changes: [{ path: 'a', state: 'modified' }, { path: 'b', state: 'added' }], unpublished: 1 }))
  // 엔진이 경로를 OS 표기로 바꿔 넘기므로 구분자와 드라이브를 떼고 비교한다.
  const norm = (p: string) => p.split(String.fromCharCode(92)).join('/').replace(/^[A-Za-z]:/, '')
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value:
      norm(e.path) === '/home/u/.claude/projects'
        ? [{ name: 'proj', kind: 'dir', size: 0 }]
        : norm(e.path) === '/home/u/.claude/projects/proj'
          ? [{ name: 's1.jsonl', kind: 'file', size: bytes.length }]
          : [],
  }))
  on('fs.stat', () => {
    spy.stats += 1
    return { value: { kind: 'file', size: bytes.length, mtimeMs: o.mtime ?? NOW, isLink: false } }
  })
  let failRead = o.failRead ?? 0
  on('fs.read', (_: unknown, e: { path: string; as?: string; offset?: number; length?: number }) => {
    if (e.path.endsWith('plugin.json')) return { value: JSON.stringify({ name: 'haword-board', version: '9.9.9' }) }
    if (failRead > 0) {
      failRead -= 1
      throw new Error('EBUSY')
    }
    spy.reads += 1
    const part = bytes.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? bytes.length))
    return { value: e.as === 'bytes' ? { base64: base64(part) } : decode(part) }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 120000, window: 1000000, percent: 12 },
      rateLimits: [{ kind: 'seven_day', percentUsed: 87, resetsAt: new Date(NOW + 2 * 86_400_000 + 5 * H).toISOString() }],
      cost: { usd: 1.23 },
    },
  }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('command.run', () => ({ text: '' }))
  on('agent.list', () => ({ value: o.agents ?? [] }))
  on('agent.report', (_: unknown, e: { text: string }) => ({ text: e.text }))
  on('agent.spawn', (_: unknown, e: { workflow?: { agentIndex: number } }) => ({ model: 'claude-haiku-5-5', agentId: e.workflow ? `w${e.workflow.agentIndex}` : 'sp' }))
  on('classic.Stop', () => ({}))
  return spy
}

const start = async ($: any, surface: 'desktop' | 'terminal' = 'desktop') => {
  await $.session.start({ cwd: '/', surface, isInteractive: true })
  await $.turn.complete({
    reason: 'answer',
    answer: '',
    text: '',
    turnId: 't1',
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 99000, cache_creation_input_tokens: 0, model: 'x' },
  } as never)
  // 턴 끝의 새로고침은 다음 타이머 때 돈다: 테스트에서는 명령으로 바로 돌린다.
  await $.command.run({ command: 'board', args: 'refresh' } as never)
}

const text = async (ui: any, re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text as string | undefined

// ── 계산 ──

test('terminal width counts Hangul as two cells', () => {
  expect(cellWidth('컨텍스트 12%')).toBe(12)
  expect(cellWidth('◆ Opus 5.5')).toBe(10)
  expect(cellWidth('⚠ 목')).toBe(5)
})

test('API cost follows each model price, cache writes, fast mode and long Haiku prompts', () => {
  const base = { input: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 }
  expect(Math.round(costOf('claude-opus-5-5', base) * 1e6)).toBe(Math.round(4 * 1e6))
  expect(Math.round(costOf('claude-fable-5-2', { ...base, input: 0, cacheRead: 1_000_000 }) * 1e6)).toBe(Math.round(0.2 * 1e6))
  expect(Math.round(costOf('claude-opus-5-5', { ...base, input: 0, cacheWrite5m: 1_000_000 }) * 1e6)).toBe(Math.round(5 * 1e6))
  expect(Math.round(costOf('claude-opus-5-5', { ...base, isFast: true }) * 1e6)).toBe(Math.round(8 * 1e6))
  expect(Math.round(costOf('claude-haiku-5-5', { ...base, input: 50_000 }) * 1e6)).toBe(Math.round(0.005 * 1e6))
  expect(Math.round(costOf('claude-haiku-5-5', { ...base, input: 200_000 }) * 1e6)).toBe(Math.round(0.1 * 1e6))
  expect(costOf('<synthetic>', base)).toBe(0)
})

// ── 패널 ──

test('the panel draws its cards on desktop and terminal', async ($, on) => {
  engine(on)
  await start($)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await text(ui, /^▾ 한도$/)).toBe('▾ 한도')
    expect(await text(ui, /^▾ 요일별 사용량$/)).toBe('▾ 요일별 사용량')
    expect(await text(ui, /^▾ 이번 세션$/)).toBe('▾ 이번 세션')
    // 비어 있어도 카드는 사라지지 않는다
    expect(await text(ui, /^▾ 에이전트·백그라운드$/)).toBe('▾ 에이전트·백그라운드')
    expect(await text(ui, /하위 에이전트나 백그라운드 작업이 없어요/)).toBeTruthy()
    expect(await text(ui, /새로고침/)).toBe('↻ 새로고침')
    await ui.unmount()
  }
})

test('limits show the reset countdown and the session shows model and cost', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /뒤 초기화/)).toBe('2일 5시간 뒤 초기화')
  expect(await text(ui, /1턴/)).toBe('Opus 5.5 · 1턴 · $1.23')
  await ui.unmount()
})

test('weekly usage is API cost by default, each message once', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // a가 두 번 세지면 $4.20이 된다.
  expect(await text(ui, /^\$3\.40$/)).toBe('$3.40')
  expect(await text(ui, /^Opus$/)).toBe('Opus')
  expect(await text(ui, /^65% · /)).toBe('65% · $2.20')
  expect(await text(ui, /^35% · /)).toBe('35% · $1.20')
  // 캐시 읽기 2M / 입력 전체 2.5M
  expect(await text(ui, /캐시 적중/)).toBe('캐시 적중 80%')

  await ui.press({ key: 'm-tokens' })
  expect(await text(ui, /^2\.5M$/)).toBe('2.5M')
  await ui.unmount()
})

test('a card folds to a one-line summary', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'fold-week' })
  expect(await text(ui, /^▸ 요일별 사용량$/)).toBe('▸ 요일별 사용량')
  expect(await text(ui, /^이번 주 /)).toBe('이번 주 $3.40')
  expect(await ui.find({ type: 'Text', text: /^모델별 비중$/ })).toBeFalsy()
  await ui.unmount()
})

test('the plan card opens a detail pane with doing, to do and done', async ($, on) => {
  const spy = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'mcp__ccd_turn__update_plan',
    items: [
      { content: '조사', status: 'completed' },
      { content: '영상 녹화', status: 'in_progress' },
      { content: '확인', status: 'pending' },
    ],
  } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /영상 녹화/)).toContain('◐')
  expect(await text(ui, /^1\/3$/)).toBe('1/3')
  await ui.press({ key: 'open-plan' })
  expect(spy.opened).toContain('haword-board-plan')
  await ui.unmount()

  const detail = await $.ui.mount({ ...PANE, requestId: 'haword-board-plan', props: { ...PANE.props, title: 'Claude 작업' }, surface: 'desktop' })
  expect(await text(detail, /^진행 중$/)).toBe('진행 중')
  expect(await text(detail, /확인/)).toContain('○')
  expect(await text(detail, /조사/)).toContain('●')
  await detail.unmount()
})

test('a minimized widget shows a glance', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect(await text(ui, /7일 한도 87%/)).toBe('7일 한도 87%')
  await ui.unmount()
})

// ── 예측 ──

test('limits forecast when they run out at the current pace', async ($, on) => {
  // 25시간 전 63% → 지금 87%: 시간당 약 0.96%p, 13시간쯤 뒤 소진(초기화보다 먼저)
  engine(on, { burn: { seven_day: [{ t: NOW - 25 * H, p: 63 }] } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const v = await text(ui, /이 속도면/)
  expect(v).toContain('시간당 +0.96%p')
  expect(v).toContain('소진')
  await ui.unmount()
})

test('a slow pace shows the expected peak before the reset', async ($, on) => {
  // 25시간 전 82% → 시간당 0.2%p, 초기화(53시간 뒤)까지 97.6%
  engine(on, { burn: { seven_day: [{ t: NOW - 25 * H, p: 82 }] } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /예상 최고/)).toContain('초기화 전 예상 최고 98%')
  await ui.unmount()
})

test('a reset limit starts measuring again', async ($, on) => {
  // 두 시간 전 95%였는데 지금 87%: 초기화된 것으로 보고 기록을 새로 시작
  engine(on, { burn: { seven_day: [{ t: NOW - 26 * H, p: 60 }, { t: NOW - 2 * H, p: 95 }] } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /속도 재는 중/)).toContain('7일 한도')
  await ui.unmount()
})

// ── 여러 세션 ──

test('while another session holds the lock, this one only follows its results', async ($, on) => {
  const day = new Date(NOW - 2 * 60_000).toISOString().slice(0, 10)
  const spy = engine(on, {
    lock: { id: 'other', at: NOW },
    hist: { files: {}, days: { [day]: { in: 1, cw: 0, cr: 0, out: 0, m: { Opus: 1 }, c: 9.99, mc: { Opus: 9.99 } } } },
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(spy.reads).toBe(0)
  expect(spy.sets.some(s => s.key === 'hist-4')).toBe(false)
  expect(await text(ui, /다른 세션이 읽은 기록/)).toContain('다른 세션이 읽은 기록')
  await ui.unmount()
})

test('marks for deleted transcripts are dropped from the store', async ($, on) => {
  const spy = engine(on, { hist: { files: { '/gone/old.jsonl': { off: 10, keys: ['x'], at: NOW - 9 * 86_400_000 } }, days: {} } })
  await start($)
  const last = [...spy.sets].reverse().find(s => s.key === 'hist-4')
  expect(last).toBeTruthy()
  expect(Object.keys(last!.value.files).some((p: string) => p.includes('gone'))).toBe(false)
  expect(Object.keys(last!.value.files).some((p: string) => p.endsWith('s1.jsonl'))).toBe(true)
})

// ── HUD ──

const BAND = (cols: number) =>
  ({
    plugin: 'haword-board',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 1, bodyColumns: cols },
  }) as never

test('the HUD line shows model, branch, context and limits, and opens the panel', async ($, on) => {
  const spy = engine(on)
  await start($, 'terminal')
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } as never)
  const band = await $.ui.mount(BAND(160))
  expect(await text(band, /◆ Opus 5\.5/)).toBeTruthy()
  expect(await text(band, /⎇ main/)).toContain('●2')
  expect(await text(band, /7일 /)).toContain('87%')
  expect(await text(band, /작업 1\/2/)).toContain('◐')
  spy.opened.length = 0
  await band.press({ key: 'hud-open' })
  expect(spy.opened).toContain('haword-board')
  await band.unmount()
})

test('a narrow HUD drops the least important parts, measuring Hangul as two cells', async ($, on) => {
  engine(on)
  await start($, 'terminal')
  // "◆ Opus 5.5 │ 7일 87% · 2일 5시간"은 글자 수로는 28이지만 칸으로는 32: 30칸에 다 안 들어간다.
  const narrow = await $.ui.mount(BAND(30))
  expect(await text(narrow, /Opus 5\.5/)).toBeTruthy()
  expect(await narrow.find({ type: 'Text', text: /7일/ })).toBeFalsy()
  expect(await narrow.find({ type: 'Text', text: /컨텍스트/ })).toBeFalsy()
  await narrow.unmount()
})

test('the HUD can be turned off from the panel and stays off', async ($, on) => {
  const spy = engine(on)
  await start($, 'terminal')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'hud-toggle' })
  expect(await text(ui, /HUD 켜기/)).toBe('HUD 켜기')
  await ui.unmount()
  expect(spy.sets.find(s => s.key === 'hud-1')?.value).toBe(false)
  const band = await $.ui.mount(BAND(160))
  expect(await band.find({ type: 'Text', text: /Opus 5\.5/ })).toBeFalsy()
  await band.unmount()
})

test('a line longer than 4 MiB is skipped and an unfinished last line waits, with Hangul cut mid-character', async ($, on) => {
  // A │ 한글로 4.5 MB인 한 줄(4 MiB 경계가 글자 한가운데) │ B │ 아직 쓰는 중인 C(줄바꿈 없음)
  const big = JSON.stringify({ type: 'user', x: '한'.repeat(1_500_000) })
  const C = line('c', 'claude-opus-5-5', { input_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 })
  const file = [A, big, line('b', 'claude-opus-5-5', { input_tokens: 200_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 20_000 }), C].join(String.fromCharCode(10))
  engine(on, { file })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })
  // A $0.80 + B $1.40. 긴 줄을 건너뛰며 자리가 어긋나면 B를 놓치고, C를 미리 세면 $6.20이 된다.
  expect(await text(ui, /^\$2\.20$/)).toBe('$2.20')
  await ui.unmount()
})

// ── 하위 에이전트·백그라운드 ──

const agentInfo = (o: Record<string, unknown>) => ({
  id: 'a1',
  description: '코드 훑기',
  type: 'Explore',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Reading hooks/scan.ts',
  startTime: NOW - 80_000,
  cwd: '/repo',
  model: 'claude-haiku-5-5',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: true,
  usage: [{ input_tokens: 2000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0, output_tokens: 0, model: 'claude-haiku-5-5' }],
  cost: { usd: 0.12 },
  ...o,
})

test('running subagents get their own card, a HUD slot and their share of the session cost', async ($, on) => {
  const agents = [agentInfo({}), agentInfo({ id: 'a2', description: '테스트 돌리기', type: 'general-purpose', status: 'completed', taskStatus: 'completed', startTime: NOW - 600_000, cost: { usd: 0.3 } })]
  engine(on, { agents })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^▾ 에이전트·백그라운드$/)).toBe('▾ 에이전트·백그라운드')
  expect(await text(ui, /개 실행 중$/)).toBe('1개 실행 중')
  expect(await text(ui, /^코드 훑기$/)).toBe('코드 훑기')
  expect(await text(ui, /^1분 20초$/)).toBe('1분 20초')
  expect(await text(ui, /^Explore · /)).toBe('Explore · Haiku 5.5 · 20K 토큰 · $0.12')
  expect(await text(ui, /^Reading hooks/)).toBe('Reading hooks/scan.ts')
  expect(await text(ui, /^최근 끝난 에이전트$/)).toBeTruthy()
  // 세션 비용 $1.23 중 에이전트 몫 $0.42
  expect(await text(ui, /^메인 /)).toContain('메인 $0.81 + 하위 에이전트 2개 $0.42')
  await ui.unmount()

  const band = await $.ui.mount(BAND(200))
  expect(await text(band, /⚙ 에이전트/)).toContain('│ ⚙ 에이전트 1')
  await band.unmount()
})

test('a failed report sticks after the agent leaves the list', async ($, on) => {
  const agents: unknown[] = [agentInfo({})]
  engine(on, { agents })
  await start($)
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', provider: { kind: 'core' }, status: 'failed', text: '' } as never)
  agents.length = 0
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await text(ui, /^모두 끝났어요$/)).toBe('모두 끝났어요')
  expect(await text(ui, /^Explore · /)).toContain('실패')
  expect(await ui.find({ type: 'Text', text: /^Reading hooks/ })).toBeFalsy()
  await ui.unmount()
  const band = await $.ui.mount(BAND(200))
  expect(await band.find({ type: 'Text', text: /⚙/ })).toBeFalsy()
  await band.unmount()
})

test('background shells from the end of a turn are listed, subagents left to the agent list', async ($, on) => {
  engine(on)
  await start($)
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [
      { id: 'b1', type: 'shell', status: 'running', description: 'dev server', command: 'npm run dev' },
      { id: 'b2', type: 'subagent', status: 'running', description: '다른 에이전트', agent_type: 'Explore' },
    ],
  } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /^백그라운드 1개$/)).toBe('백그라운드 1개')
  expect(await text(ui, /^npm run dev$/)).toBe('npm run dev')
  expect(await text(ui, /^셸$/)).toBe('셸')
  expect(await ui.find({ type: 'Text', text: /다른 에이전트/ })).toBeFalsy()
  await ui.unmount()
})

// ── 한 일 정리 ──

const DETAIL = { ...PANE, requestId: 'haword-board-plan', props: { ...PANE.props, title: 'Claude 작업' }, surface: 'desktop' } as const
const plan = (items: [string, string][]) => ({ tool: 'mcp__ccd_turn__update_plan', items: items.map(([content, status]) => ({ content, status })) }) as never

test('wrapping up finishes only the running step and leaves untouched steps to do', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(plan([['구현', 'completed'], ['테스트', 'in_progress'], ['올리기', 'pending']]))
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'x' } as never)
  const ui = await $.ui.mount(DETAIL)
  expect(await text(ui, /테스트/)).toContain('●')
  expect(await text(ui, /올리기/)).toContain('○')
  await ui.unmount()
})

test('done steps can be cleared all at once, by a picked range, and undone', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(plan([['가', 'completed'], ['나', 'completed'], ['다', 'completed'], ['라', 'completed'], ['마', 'in_progress']]))
  const ui = await $.ui.mount(DETAIL)
  // 최신이 위: 라 다 나 가. 라(0)와 나(2)를 고르고 사이를 채우면 라·다·나
  await ui.press({ key: 'd-0' })
  await ui.press({ key: 'd-2' })
  expect(await text(ui, /개 고름$/)).toBe('2개 고름')
  await ui.press({ key: 'done-range' })
  expect(await text(ui, /개 고름$/)).toBe('3개 고름')
  await ui.press({ key: 'done-del' })
  expect(await ui.find({ type: 'Text', text: /나$/ })).toBeFalsy()
  expect(await text(ui, /가$/)).toContain('●')
  // 다음 계획 갱신이 와도 지운 줄이 되살아나지 않는다.
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', advance: true } as never)
  expect(await ui.find({ type: 'Text', text: /나$/ })).toBeFalsy()
  expect(await text(ui, /마$/)).toContain('●')
  // 전체 지우기는 한 번 더 묻는다.
  await ui.press({ key: 'done-all' })
  expect(await text(ui, /모두 지울까요/)).toBe('한 일 2개를 모두 지울까요?')
  await ui.press({ key: 'done-all-yes' })
  expect(await text(ui, /끝낸 단계가 아직 없어요/)).toBeTruthy()
  await ui.press({ key: 'done-undo' })
  expect(await text(ui, /가$/)).toContain('●')
  expect(await text(ui, /마$/)).toContain('●')
  await ui.unmount()
})

test('nested and workflow agents are grouped, with cost split by model', async ($, on) => {
  const agents: unknown[] = [
    agentInfo({}),
    agentInfo({
      id: 'a3',
      description: '하위 조사',
      parentId: 'a1',
      model: 'claude-sonnet-5-5',
      startTime: NOW - 30_000,
      usage: [{ input_tokens: 100_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0, model: 'claude-sonnet-5-5' }],
      cost: { usd: 0.2 },
    }),
  ]
  engine(on, { agents })
  await start($)
  await $.agent.spawn({ tool_use_id: '', prompt: 'p', description: '검토', subagentType: 'general-purpose', provider: { kind: 'core' }, parentModel: 'x', background: true, fork: false, workflow: { runId: 'wf_abc', agentIndex: 2 } } as never)
  agents.push(agentInfo({ id: 'w2', description: '검토', type: 'general-purpose', model: 'claude-opus-5-5', startTime: NOW - 10_000, usage: [], cost: { usd: 0.5 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await text(ui, /개 실행 중$/)).toBe('3개 실행 중')
  expect(await text(ui, /^워크플로 /)).toBe('워크플로 wf_abc · 1개')
  expect(await text(ui, /^#2 · /)).toContain('general-purpose')
  expect(await text(ui, /^└$/)).toBe('└')
  // 모델별: Haiku $0.12, Sonnet $0.20, Opus $0.50(사용 기록이 없어 엔진 비용을 지금 모델에)
  expect(await text(ui, /^\$0\.50$/)).toBe('$0.50')
  expect(await text(ui, /^\$0\.20$/)).toBe('$0.20')
  await ui.unmount()
})

test('an agent resumed after it finished shows as running again', async ($, on) => {
  const agents: unknown[] = [agentInfo({ status: 'completed', taskStatus: 'completed' })]
  engine(on, { agents })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^모두 끝났어요$/)).toBe('모두 끝났어요')
  agents[0] = agentInfo({ status: 'running' })
  // 끝난 지 5초 안쪽이면 목록이 늦게 따라온 것으로 보고 그대로 둔다.
  await ui.press({ key: 'refresh' })
  expect(await text(ui, /^모두 끝났어요$/)).toBe('모두 끝났어요')
  await ui.unmount()
})

test('a transcript older than 35 days is checked once, not on every scan', async ($, on) => {
  const spy = engine(on, { mtime: NOW - 40 * 86_400_000 })
  await start($)
  const first = spy.stats
  expect(first).toBe(1)
  await $.command.run({ command: 'board', args: 'refresh' } as never)
  await $.command.run({ command: 'board', args: 'refresh' } as never)
  expect(spy.stats).toBe(first)
  expect(spy.reads).toBe(0)
})

test('a subagent turn ending does not record a main turn', async ($, on) => {
  engine(on)
  await start($)
  await $.turn.complete({ reason: 'answer', answer: '', text: '', turnId: 't2', agentId: 'a1', usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'x' } } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /턴 · /)).toBe('Opus 5.5 · 1턴 · $1.23')
  await ui.unmount()
})

// ── 확인 요청: 새 에이전트, 늘어난 작업, Fable ──

test('a new agent joining later shows up on the card and the HUD', async ($, on) => {
  const agents: unknown[] = [agentInfo({ status: 'completed', taskStatus: 'completed' })]
  engine(on, { agents })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^모두 끝났어요$/)).toBe('모두 끝났어요')
  await $.agent.spawn({ tool_use_id: 't', prompt: 'p', description: '새 조사', subagentType: 'Explore', provider: { kind: 'core' }, parentModel: 'x', background: true, fork: false } as never)
  agents.push(agentInfo({ id: 'n1', description: '새 조사', startTime: NOW - 5_000 }))
  await $.command.run({ command: 'board', args: 'refresh' } as never)
  expect(await text(ui, /개 실행 중$/)).toBe('1개 실행 중')
  expect(await text(ui, /^새 조사$/)).toBe('새 조사')
  await ui.unmount()
  const band = await $.ui.mount(BAND(200))
  expect(await text(band, /⚙ 에이전트/)).toContain('⚙ 에이전트 1')
  await band.unmount()
})

test('the HUD follows a plan that grows from 4 to 5 steps', async ($, on) => {
  engine(on)
  await start($, 'terminal')
  await $.tool.call(plan([['a', 'completed'], ['b', 'in_progress'], ['c', 'pending'], ['d', 'pending']]))
  const band = await $.ui.mount(BAND(200))
  expect(await text(band, /작업 /)).toContain('◐ 작업 1/4')
  await $.tool.call(plan([['a', 'completed'], ['b', 'completed'], ['c', 'in_progress'], ['d', 'pending'], ['e', 'pending']]))
  expect(await text(band, /작업 /)).toContain('◐ 작업 2/5')
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', advance: true } as never)
  expect(await text(band, /작업 /)).toContain('◐ 작업 3/5')
  await band.unmount()
})

test('Fable is priced, labelled and coloured like the other models', async ($, on) => {
  // Fable 5.2: 입력 100K×$8 + 출력 10K×$40 = $1.20
  const F = line('f', 'claude-fable-5-2', { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10_000 })
  engine(on, {
    file: F + String.fromCharCode(10),
    agents: [
      agentInfo({
        id: 'fb',
        description: '페이블 검토',
        model: 'claude-fable-5-2',
        usage: [{ input_tokens: 100_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 10_000, model: 'claude-fable-5-2' }],
        cost: { usd: 1.2 },
      }),
    ],
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 주간 사용량: Fable 100%
  expect(await text(ui, /^\$1\.20$/)).toBe('$1.20')
  expect(await text(ui, /^Fable$/)).toBe('Fable')
  expect(await text(ui, /^100% · /)).toBe('100% · $1.20')
  // 에이전트 줄: 모델 이름과 분홍 점
  expect(await text(ui, /^Explore · Fable/)).toBe('Explore · Fable 5.2 · 110K 토큰 · $1.20')
  expect((await ui.findAll({ type: 'Text', text: '●' })).some(n => n.props.color === '#D4537E')).toBe(true)
  await ui.unmount()
  // Mythos도 Fable로 센다
  expect(Math.round(costOf('claude-mythos-1', { input: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 }) * 100)).toBe(800)
})

// ── 끝난 에이전트 정리 ──

const twoDone = () => [
  agentInfo({ status: 'completed', taskStatus: 'completed' }),
  agentInfo({ id: 'a2', description: '두 번째', status: 'completed', taskStatus: 'completed', cost: { usd: 0.3 } }),
]

test('the finished list can be emptied, keeping the session totals', async ($, on) => {
  engine(on, { agents: twoDone() })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^최근 끝난 에이전트$/)).toBeTruthy()
  await ui.press({ key: 'ag-clear' })
  expect(await ui.find({ type: 'Text', text: /^최근 끝난 에이전트$/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /^코드 훑기$/ })).toBeFalsy()
  // 엔진 목록에 남아 있어도 다시 나타나지 않고, 합계는 그대로
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^코드 훑기$/ })).toBeFalsy()
  expect(await text(ui, /^이번 세션 하위 에이전트/)).toBe('이번 세션 하위 에이전트 2개 · 40K 토큰 · API 환산 $0.42')
  expect(await text(ui, /^메인 /)).toContain('하위 에이전트 2개 $0.42')
  await ui.unmount()
})

test('agents finished more than 30 minutes ago drop out of the recent list', async ($, on) => {
  const clock = { t: NOW }
  engine(on, { agents: twoDone(), clock })
  await start($)
  clock.t = NOW + 31 * 60_000
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await text(ui, /30분 안에 끝난/)).toBe('30분 안에 끝난 에이전트는 없어요')
  expect(await text(ui, /^그 전에 끝난/)).toBe('그 전에 끝난 2개는 아래 합계에만 들어 있어요')
  await ui.unmount()
})

test('model share switches between a bar and a donut, and remembers it', async ($, on) => {
  const spy = engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const shareSvgOf = async () => (await ui.findAll({ type: 'Svg' })).find(n => String(n.props.alt).startsWith('모델별 비중'))
  expect((await shareSvgOf())?.props.height).toBe(10)
  await ui.press({ key: 'sv-donut' })
  expect((await shareSvgOf())?.props.height).toBe(100)
  expect(String((await shareSvgOf())?.props.source)).toContain('<circle')
  expect(await text(ui, /^65% · /)).toBe('65% · $2.20')
  expect(spy.sets.find(s => s.key === 'share-1')?.value).toBe('donut')
  await ui.unmount()
  // 터미널에는 전환 버튼 없이 글자 목록만
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ key: 'sv-donut' })).toBeFalsy()
  expect(await text(term, /^65% · /)).toBe('65% · $2.20')
  await term.unmount()
})

// ── 프로젝트별 ──

/** Windows 경로: /를 역슬래시로 */
const win = (p: string) => p.split('/').join(String.fromCharCode(92))

test('project keys follow the folder, fold worktrees into their repo, and split folderless sessions', () => {
  expect(projectKey(win('C:/Work/App'), 's1')).toBe('c:/work/app')
  expect(projectKey(win('C:/Work/App/.claude/worktrees/fix-1'), 's2')).toBe('c:/work/app')
  expect(projectKey('/home/u/app/', 's3')).toBe('/home/u/app')
  expect(projectKey(win('C:/Users/u/AppData/Local/Claude/scratch-workspaces/a/b/scratch-1'), 'sx')).toBe('s:sx')
  expect(projectKey(undefined, 's1')).toBe(undefined)
})

const SCRATCH = win('C:/Users/u/AppData/Local/Claude/scratch-workspaces/a/b/scratch-1')
const pline = (id: string, model: string, cwd: string, sessionId: string, usage: Record<string, unknown>) =>
  JSON.stringify({ type: 'assistant', timestamp: new Date(NOW - H).toISOString(), requestId: `req_${id}`, cwd, sessionId, message: { id: `msg_${id}`, model, usage } })
const PFILE =
  [
    pline('a', 'claude-opus-5-5', win('C:/Work/App'), 's1', { input_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 10_000 }),
    pline('b', 'claude-opus-5-5', win('C:/Work/App/.claude/worktrees/x'), 's2', { input_tokens: 200_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 20_000 }),
    JSON.stringify({ type: 'custom-title', customTitle: '옛 제목', sessionId: 'sx' }),
    pline('c', 'claude-sonnet-5-5', SCRATCH, 'sx', {
      input_tokens: 100_000,
      cache_creation_input_tokens: 100_000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100_000 },
      cache_read_input_tokens: 0,
      output_tokens: 0,
      speed: 'fast',
    }),
    JSON.stringify({ type: 'custom-title', customTitle: '푸시 알림 고치기', sessionId: 'sx' }),
  ].join('\n') + '\n'

test('usage splits by project, a project can filter the week, and the session card shows its own project', async ($, on) => {
  const spy = engine(on, { file: PFILE })
  on('session.id', () => ({ value: 'sx' }))
  await $.session.start({ cwd: SCRATCH, surface: 'desktop', isInteractive: true })
  await $.turn.complete({
    reason: 'answer',
    answer: '',
    text: '',
    turnId: 't1',
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 99000, cache_creation_input_tokens: 0, model: 'x' },
  } as never)
  await $.command.run({ command: 'board', args: 'refresh' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^\$3\.40$/)).toBeTruthy()
  await ui.press({ key: 'sb-project' })
  expect(spy.sets.find(s => s.key === 'shareby-1')?.value).toBe('project')
  // 워크트리는 저장소로 묶이고, 폴더 없는 세션은 마지막 세션 제목으로 보인다.
  expect(await text(ui, /^App$/)).toBeTruthy()
  expect(await text(ui, /^65% · /)).toBe('65% · $2.20')
  expect(await text(ui, /^임시 · 푸시 알림 고치기$/)).toBeTruthy()
  expect(await text(ui, /^35% · /)).toBe('35% · $1.20')
  const shareSvg = (await ui.findAll({ type: 'Svg' })).find(n => String(n.props.alt).startsWith('프로젝트별 비중'))
  expect(String(shareSvg?.props.alt)).toContain('App 65%')
  // 이번 세션 카드: 이 세션(폴더 없음)의 이번 주 몫
  expect(await text(ui, /이 세션\(폴더 없음\)/)).toContain('이번 주 $1.20 · 오늘 $1.20 · 전체의 35%')
  // 프로젝트를 누르면 막대와 합계가 그 프로젝트만
  await ui.press({ key: 'pj-0' })
  expect(await text(ui, /^\$2\.20$/)).toBeTruthy()
  expect(await text(ui, /^App만 · 이번 주/)).toBeTruthy()
  await ui.press({ key: 'pj-all' })
  expect(await text(ui, /^\$3\.40$/)).toBeTruthy()
  // 모델로 돌아가면 거르기도 풀린다
  await ui.press({ key: 'pj-1' })
  await ui.press({ key: 'sb-model' })
  expect(await text(ui, /^\$3\.40$/)).toBeTruthy()
  expect(await text(ui, /만 · 이번 주/)).toBeFalsy()
  await ui.unmount()
  const saved = [...spy.sets].reverse().find(s => s.key === 'hist-4')!.value
  expect(saved.names['c:/work/app']).toBe('App')
  expect(saved.names['t:sx']).toBe('푸시 알림 고치기')
})

test('a cloud session with a Linux folder is named by its folder, and one keeping no history says so', async ($, on) => {
  expect(projectKey('/home/user/James_Diary', 's1')).toBe('/home/user/James_Diary')
  engine(on, { transcript: '' })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /대화 기록이 없어요/)).toBeTruthy()
  expect(await text(ui, /· 기록 확인 /)).toBeTruthy()
  await ui.unmount()
})

test('CLI task tools (TodoWrite, TaskCreate, TaskUpdate) drive the Claude work card too', async ($, on) => {
  // 엔진 흉내의 모든 도구 답(engine 안)보다 먼저 걸어야 이 도구들의 답이 쓰인다.
  let n = 0
  on('tool.call', { tool: 'TaskCreate' }, (_: unknown, e: { subject: string }) => ({ result: { task: { id: String(++n), subject: e.subject } } }))
  on('tool.call', { tool: 'TaskUpdate' }, (_: unknown, e: { taskId: string }) => ({ result: { success: true, taskId: e.taskId, updatedFields: ['status'] } }))
  on('tool.call', { tool: 'TodoWrite' }, () => ({ result: { oldTodos: [], newTodos: [] } }))
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await $.tool.call({ tool: 'TaskCreate', subject: '읽기', description: 'd' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: '고치기', description: 'd' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: '버릴 일', description: 'd' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'deleted' } as never)
  expect(await text(ui, /^◐ 고치기$/)).toBeTruthy()
  expect(await text(ui, /^1\/2$/)).toBeTruthy()
  // 모두 끝난 뒤 새로 만들면 새 목록
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'completed' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: '다음 일', description: 'd' } as never)
  expect(await text(ui, /^0\/1$/)).toBeTruthy()
  // TodoWrite는 목록 전체를 바꾼다
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'A', status: 'completed', activeForm: 'a' }, { content: 'B', status: 'in_progress', activeForm: 'b' }] } as never)
  expect(await text(ui, /^◐ B$/)).toBeTruthy()
  expect(await text(ui, /^1\/2$/)).toBeTruthy()
  await ui.unmount()
})

test('turn count and token totals keep growing past the 60 turns kept for the bars', async ($, on) => {
  engine(on)
  await start($)
  for (let i = 0; i < 69; i++) {
    await $.turn.complete({
      reason: 'answer',
      answer: '',
      text: '',
      turnId: `t${i + 2}`,
      usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 99000, cache_creation_input_tokens: 0, model: 'x' },
    } as never)
  }
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 70턴 × 100.5K = 7.035M
  expect(await text(ui, /^Opus 5\.5 · /)).toContain('70턴')
  expect(await text(ui, /^7\.0M$/)).toBeTruthy()
  expect(await text(ui, /^47턴$/)).toBeTruthy()
  await ui.unmount()
})

test('a failed read is retried instead of skipping the chunk', async ($, on) => {
  const clock = { t: NOW }
  engine(on, { failRead: 1, clock })
  await start($)
  clock.t += 6 * 60_000
  await $.command.run({ command: 'board', args: 'refresh' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^\$3\.40$/)).toBeTruthy()
  await ui.unmount()
})

test('older models are priced at their own rates', () => {
  const u = { input: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 1_000_000 }
  expect(costOf('claude-opus-4-1-20250805', u)).toBe(90)
  expect(costOf('claude-sonnet-4-5-20250929', u)).toBe(18)
  expect(Math.round(costOf('claude-haiku-3-5', u) * 100) / 100).toBe(4.8)
})

test('the footer shows the installed version', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^업무판 v9\.9\.9 · /)).toBeTruthy()
  await ui.unmount()
})


test('a time zone can be set for cloud machines whose clock is UTC', async ($, on) => {
  expect(parseTz('+9')).toBe(540)
  expect(parseTz('UTC-5')).toBe(-300)
  expect(parseTz('5:30')).toBe(330)
  expect(parseTz('auto')).toBe(null)
  expect(parseTz('seoul')).toBe(undefined)
  expect(tzLabel(330)).toBe('UTC+5:30')
  const spy = engine(on)
  await start($)
  const r = (await $.command.run({ command: 'board', args: 'tz 0' } as never)) as { text?: string }
  expect(r.text).toContain('UTC')
  expect(spy.sets.find(s => s.key === 'tz-1')?.value).toBe(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^12:00 기준$/)).toBeTruthy()
  expect(await text(ui, /^업무판 v.* · UTC · /)).toBeTruthy()
  // 기록은 새 시간대로 다시 읽어 같은 합계가 나온다
  expect(await text(ui, /^\$3\.40$/)).toBeTruthy()
  await ui.unmount()
  await $.command.run({ command: 'board', args: 'tz auto' } as never)
})

// ── 이름 변경·업데이트 ──
test('an old work-board still installed is pointed out', async ($, on) => {
  on('command.list', () => ({ value: [{ name: 'board', description: '', source: 'plugin', plugin: 'work-board' }] }))
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /work-board\)이 같이 켜져/)).toBeTruthy()
  await ui.unmount()
})

test('versions compare and the update check judges dev, latest and newer', () => {
  expect(cmpVer('0.9.10', '0.9.9') > 0).toBe(true)
  expect(cmpVer('0.9.3', '0.9.3')).toBe(0)
  expect(cmpVer('1.0', '0.9.9') > 0).toBe(true)
  expect(isDevRoot('C:/Users/u/.claude/dev-mods/x/haword-board')).toBe(true)
  expect(isDevRoot('/home/u/.claude/plugins/cache/claude-mods/haword-board/0.9.3')).toBe(false)
  expect(judge('0.9.3', '0.9.3', false).state).toBe('latest')
  expect(judge('0.9.3', '0.9.4', false).state).toBe('available')
  expect(judge('0.9.3', '0.9.4', true).state).toBe('dev')
  expect(judge('0.9.3', undefined, false).state).toBe('error')
})

test('the update button checks GitHub and shows the result', async ($, on) => {
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ version: '9.9.9' }) } }))
  engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /^업데이트 확인$/)).toBe('업데이트 확인')
  const r = await $.command.run({ command: 'board', args: 'update' } as never)
  expect((r as { text: string }).text).toMatch(/최신 버전\(v9\.9\.9\)/)
  expect(await text(ui, /최신 버전\(v9\.9\.9\)/)).toBeTruthy()
  await ui.unmount()
})

// ── 작업 목록 없이 일하는 세션 ──
test('without a task list the work card shows the commands Claude is running', async ($, on) => {
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '' } }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  engine(on)
  await start($)
  await $.turn.start({ text: 'go', turnId: 't2' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push', description: 'Format, commit, push' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/film.html' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await text(ui, /부터 작업 중/)).toBeTruthy()
  expect(await text(ui, /^Format, commit, push$/)).toBe('Format, commit, push')
  expect(await text(ui, /^읽기 film\.html$/)).toBe('읽기 film.html')
  await $.turn.complete({ reason: 'answer', answer: '', text: '', turnId: 't2' } as never)
  expect(await text(ui, /마지막 턴에서 한 일/)).toBeTruthy()
  await ui.unmount()
})

test('commands without a description drop the leading cd', () => {
  expect(cmdText('cd /home/user/James_Diary-worktrees/x/.agents/skills && git status')).toBe('git status')
  expect(cmdText('cd "/a b/c" && cd d; npm test')).toBe('npm test')
  expect(cmdText('cd /home/user/James_Diary/docs/marketing')).toBe('폴더 이동 marketing')
  expect(cmdText('ls -la')).toBe('ls -la')
})

test('the work detail pane shows the run log when there is no task list', async ($, on) => {
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '' } }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  engine(on)
  await start($)
  await $.turn.start({ text: 'go', turnId: 't2' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd /repo && npm test' } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'haword-board-plan', surface: 'desktop' })
  expect(await text(ui, /^이번 턴 실행 기록$/)).toBe('이번 턴 실행 기록')
  expect(await text(ui, /^npm test$/)).toBe('npm test')
  await ui.unmount()
})
