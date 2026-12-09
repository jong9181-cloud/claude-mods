import { expect, test } from 'claude-code/testing'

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

function engine(on: any) {
  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', () => ({ value: { name: 'mcp__work-board__board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1765200000000 }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 120000, window: 1000000, percent: 12 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 34.5 }],
      cost: { usd: 1.23 },
    },
  }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
}

test('empty board draws its sections on desktop and terminal', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^진행 중$/ }))?.text).toBe('진행 중')
    expect((await ui.find({ type: 'Text', text: /^토큰 사용량$/ }))?.text).toBe('토큰 사용량')
    await ui.unmount()
  }
})

test('a typed task lands in 할 일 and moves on a press', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'new-task', text: '스토어 리뷰 답장', kind: 'submit' })
  const btn = await ui.find({ type: 'Button', text: /스토어 리뷰 답장/ })
  expect(btn?.text).toContain('○')
  await ui.press({ key: btn!.key! })
  const moved = await ui.find({ type: 'Button', text: /스토어 리뷰 답장/ })
  expect(moved?.text).toContain('▶')
  await ui.unmount()
})

test('a plan and a turn show up', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'mcp__ccd_turn__update_plan',
    items: [
      { content: '영상 녹화', status: 'in_progress' },
      { content: '확인', status: 'pending' },
    ],
  } as never)
  await $.turn.complete({
    reason: 'answer',
    answer: '',
    text: '',
    turnId: 't1',
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 99000, cache_creation_input_tokens: 0, model: 'x' },
  } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /영상 녹화/ }))?.text).toContain('▶')
  expect((await ui.find({ type: 'Text', text: /이번 세션/ }))?.text).toContain('1턴')
  expect((await ui.find({ type: 'Text', text: /이번 세션/ }))?.text).toContain('$1.23')
  await ui.unmount()
})
