import { expect, test } from 'claude-code/testing'

const NOW = Date.parse('2026-12-09T12:00:00Z')

const PANE = {
  plugin: 'work-board',
  component: 'Pane',
  requestId: 'work-board',
  props: {
    title: '업무판',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const line = (id: string, input: number, out: number) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(NOW - 3600_000).toISOString(),
    requestId: `req_${id}`,
    message: { id: `msg_${id}`, model: 'claude-opus-5-5', usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: out } },
  })
// msg a는 스트리밍으로 두 줄 찍힌다: 한 번만 세야 한다.
const FILE = [line('a', 100, 10), line('a', 100, 10), line('b', 200, 20), JSON.stringify({ type: 'user', message: {} })].join('\n') + '\n'

function engine(on: any, burn?: unknown) {
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('store.get', (_: unknown, e: { key: string }) => ({ value: e.key === 'burn-1' ? burn : undefined }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('vcs.detect', (_: unknown, e: { path: string }) => ({ vcs: 'git', root: e.path, mainRoot: null, revision: 'abc1234', branch: 'main', defaultBranch: 'main', remote: null }))
  on('vcs.status', () => ({ changes: [{ path: 'a', state: 'modified' }, { path: 'b', state: 'added' }], unpublished: 1 }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: {} }))
  on('session.info', () => ({ value: { transcriptPath: '/home/u/.claude/projects/proj/s1.jsonl' } }))
  // 엔진이 경로를 OS 표기로 바꿔 넘기므로 구분자와 드라이브를 떼고 비교한다.
  const norm = (p: string) => p.split(String.fromCharCode(92)).join('/').replace(/^[A-Za-z]:/, '')
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value:
      norm(e.path) === '/home/u/.claude/projects'
        ? [{ name: 'proj', kind: 'dir', size: 0 }]
        : norm(e.path) === '/home/u/.claude/projects/proj'
          ? [{ name: 's1.jsonl', kind: 'file', size: FILE.length }]
          : [],
  }))
  on('fs.stat', () => ({ value: { kind: 'file', size: FILE.length, mtimeMs: NOW, isLink: false } }))
  on('fs.read', (_: unknown, e: { offset?: number; length?: number }) => ({ value: FILE.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? FILE.length)) }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 120000, window: 1000000, percent: 12 },
      rateLimits: [{ kind: 'seven_day', percentUsed: 87, resetsAt: new Date(NOW + 2 * 86_400_000 + 5 * 3600_000).toISOString() }],
      cost: { usd: 1.23 },
    },
  }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
}

const finishTurn = ($: any) =>
  $.turn.complete({
    reason: 'answer',
    answer: '',
    text: '',
    turnId: 't1',
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 99000, cache_creation_input_tokens: 0, model: 'x' },
  } as never)

test('the panel draws limits and weekly usage on desktop and terminal, with no task board', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^▾ 한도$/ }))?.text).toBe('▾ 한도')
    expect((await ui.find({ type: 'Text', text: /^▾ 요일별 사용량$/ }))?.text).toBe('▾ 요일별 사용량')
    expect(await ui.find({ type: 'Text', text: /^업무$/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('limits show the reset countdown and the session cost', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /뒤 초기화/ }))?.text).toBe('2일 5시간 뒤 초기화')
  expect((await ui.find({ type: 'Text', text: /API 환산/ }))?.text).toContain('$1.23')
  expect((await ui.find({ type: 'Text', text: /1턴/ }))?.text).toContain('Opus 5.5')
  await ui.unmount()
})

test('transcripts are summed by day, each message once', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // a(100+1000+10) + b(200+1000+20) = 2330
  expect((await ui.find({ type: 'Text', text: /^2\.3K$/ }))?.text).toBe('2.3K')
  await ui.unmount()
})

test('the plan card opens a detail pane with doing, to do and done', async ($, on) => {
  engine(on)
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
  expect((await ui.find({ type: 'Text', text: /영상 녹화/ }))?.text).toContain('◐')
  expect((await ui.find({ type: 'Text', text: /^1\/3$/ }))?.text).toBe('1/3')
  expect((await ui.find({ type: 'Button', text: /자세히 보기/ }))?.text).toContain('자세히 보기')
  await ui.unmount()

  const detail = await $.ui.mount({ ...PANE, requestId: 'work-board-plan', props: { ...PANE.props, title: 'Claude 작업' }, surface: 'desktop' })
  expect((await detail.find({ type: 'Text', text: /^진행 중$/ }))?.text).toBe('진행 중')
  expect((await detail.find({ type: 'Text', text: /확인/ }))?.text).toContain('○')
  expect((await detail.find({ type: 'Text', text: /조사/ }))?.text).toContain('●')
  await detail.unmount()
})

test('a minimized widget shows a glance', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect((await ui.find({ type: 'Text', text: /7일 한도 87%/ }))?.text).toBe('7일 한도 87%')
  await ui.unmount()
})

test('limits forecast when they run out at the current pace', async ($, on) => {
  // 25시간 전 63% → 지금 87%: 시간당 약 0.96%p, 13시간쯤 뒤 소진(초기화 2일 5시간 뒤보다 먼저)
  engine(on, { seven_day: [{ t: NOW - 25 * 3600_000, p: 63 }] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const v = await ui.find({ type: 'Text', text: /이 속도면/ })
  expect(v?.text).toContain('시간당 +0.96%p')
  expect(v?.text).toContain('소진')
  await ui.unmount()
})

test('a fresh limit says it is still measuring', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /속도 재는 중/ }))?.text).toContain('7일 한도')
  await ui.unmount()
})

test('usage is split by model family', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^모델별 비중$/ }))?.text).toBe('모델별 비중')
  expect((await ui.find({ type: 'Text', text: /^Opus$/ }))?.text).toBe('Opus')
  expect((await ui.find({ type: 'Text', text: /^100% · / }))?.text).toBe('100% · 2.3K')
  // 캐시 읽기 2000 / 입력 전체 2300
  expect((await ui.find({ type: 'Text', text: /캐시 적중/ }))?.text).toBe('캐시 적중 87%')
  await ui.unmount()
})

const BAND = (cols: number) =>
  ({
    plugin: 'work-board',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 1, bodyColumns: cols },
  }) as never

test('the HUD line shows model, branch, context and limits', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await finishTurn($)
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } as never)
  const band = await $.ui.mount(BAND(160))
  expect((await band.find({ type: 'Text', text: /Opus 5\.5/ }))?.text).toContain('◆')
  expect((await band.find({ type: 'Text', text: /⎇ main/ }))?.text).toContain('●2')
  expect((await band.find({ type: 'Text', text: /^7일 / }))?.text).toContain('87%')
  expect((await band.find({ type: 'Text', text: /작업 1\/2/ }))?.text).toContain('◐')
  await band.unmount()

  // 좁으면 덜 중요한 것부터 빠진다
  const narrow = await $.ui.mount(BAND(30))
  expect(await narrow.find({ type: 'Text', text: /Opus 5\.5/ })).toBeTruthy()
  expect(await narrow.find({ type: 'Text', text: /작업 1\/2/ })).toBeFalsy()
  await narrow.unmount()
})

test('a card folds to a one-line summary', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishTurn($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'fold-week' })
  expect((await ui.find({ type: 'Text', text: /^▸ 요일별 사용량$/ }))?.text).toBe('▸ 요일별 사용량')
  expect((await ui.find({ type: 'Text', text: /^이번 주 2\.3K/ }))?.text).toBe('이번 주 2.3K')
  expect(await ui.find({ type: 'Text', text: /^모델별 비중$/ })).toBeFalsy()
  await ui.unmount()
})
