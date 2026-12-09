import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DayTok, PlanItem, PlanStatus, Snapshot, Task, TaskStatus, TurnTok } from '../types'

const PANE = 'work-board'
const TOOL = 'mcp__work-board__board'

const tasks = atom({ plugin: 'work-board', key: 'tasks' } as const, [] as Task[], { shape: 'tasks-1' })
const plan = atom({ plugin: 'work-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const turns = atom({ plugin: 'work-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-1' })
const days = atom({ plugin: 'work-board', key: 'days' } as const, [] as DayTok[], { shape: 'days-1' })
const snap = atom({ plugin: 'work-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-1' })
const draft = atom({ plugin: 'work-board', key: 'draft' } as const, '')

const NEXT: Record<TaskStatus, TaskStatus> = { todo: 'doing', doing: 'done', done: 'todo' }
const LIMIT_NAME: Record<string, string> = { five_hour: '5시간 한도', seven_day: '7일 한도', spend_limit: '사용 한도' }

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`
  return `${Math.round(n)}`
}

function localDay(ms: number): string {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

function isTaskList(v: unknown): v is Task[] {
  return Array.isArray(v) && v.every(t => typeof t === 'object' && t !== null && 'id' in t && 'text' in t && 'status' in t)
}

function isDayList(v: unknown): v is DayTok[] {
  return Array.isArray(v) && v.every(d => typeof d === 'object' && d !== null && 'day' in d && 'input' in d)
}

function barsSvg(values: number[], labels: string[], color: string, title: string): string {
  const W = 340
  const H = 132
  const top = 22
  const bottom = 18
  const n = Math.max(values.length, 1)
  const max = Math.max(...values, 1)
  const slot = (W - 8) / n
  const bw = Math.max(3, slot * 0.7)
  const rects = values
    .map((v, i) => {
      const h = Math.max(1.5, ((H - top - bottom) * v) / max)
      const x = 4 + i * slot + (slot - bw) / 2
      return `<rect x="${x.toFixed(1)}" y="${(H - bottom - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${color}"><title>${labels[i] ?? ''}: ${fmt(v)}</title></rect>`
    })
    .join('')
  const first = labels[0] ?? ''
  const last = labels[labels.length - 1] ?? ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif">` +
    `<text x="4" y="14" font-size="11" fill="#888780">${title} · 최대 ${fmt(max)}</text>` +
    `<line x1="4" y1="${H - bottom + 0.5}" x2="${W - 4}" y2="${H - bottom + 0.5}" stroke="#888780" stroke-opacity="0.4"/>` +
    rects +
    `<text x="4" y="${H - 4}" font-size="10" fill="#888780">${first}</text>` +
    `<text x="${W - 4}" y="${H - 4}" font-size="10" fill="#888780" text-anchor="end">${last}</text>` +
    `</svg>`
  )
}

function textBars(values: number[], labels: string[], width: number): string[] {
  const max = Math.max(...values, 1)
  const room = Math.max(4, width - 16)
  return values.map((v, i) => `${(labels[i] ?? '').padEnd(6)} ${'█'.repeat(Math.max(1, Math.round((room * v) / max)))} ${fmt(v)}`)
}

async function saveTasks($: EngineInterface, fn: (list: Task[]) => Task[]): Promise<Task[]> {
  let out: Task[] = []
  await update($, tasks, list => {
    out = fn(list)
    return out
  })
  await $.store.set('tasks', out)
  return out
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'board', description: '업무판과 토큰 사용량 패널 열기' })
    await $.tool.register({
      name: 'board',
      description:
        '루나웨이 업무판(할 일 todo, 진행 중 doing, 한 일 done)을 읽거나 고친다. 사용자가 업무판에 추가·이동·삭제·목록을 요청할 때만 쓴다. action: list | add(text, status?) | move(id, status) | remove(id).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'move', 'remove'] },
          text: { type: 'string', description: 'add: 업무 내용' },
          id: { type: 'string', description: 'move/remove: 업무 id (list로 확인)' },
          status: { type: 'string', enum: ['todo', 'doing', 'done'] },
        },
        required: ['action'],
      },
      whenToUse: '사용자가 업무판(메모판)에 일을 추가하거나 옮기거나 지우거나 보여 달라고 할 때',
      title: '업무판',
    })
    const savedTasks = await $.store.get('tasks')
    if (isTaskList(savedTasks)) await update($, tasks, () => savedTasks)
    const savedDays = await $.store.get('days')
    if (isDayList(savedDays)) await update($, days, () => savedDays)
    void $.ui.open({ id: PANE, title: '업무판' })

    return next(e)
  })

  on('command.run', { command: 'board' }, async $ => {
    await $.ui.open({ id: PANE, title: '업무판' })

    return { text: '업무판을 열었어요.' }
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const args = e as unknown as { action?: string; text?: string; id?: string; status?: string }
    const now = await $.clock.now()
    const status: TaskStatus = args.status === 'doing' || args.status === 'done' ? args.status : 'todo'
    let note = ''
    if (args.action === 'add' && args.text?.trim()) {
      const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`
      await saveTasks($, list => [...list, { id, text: args.text!.trim(), status, at: now }])
      note = `추가함: ${args.text.trim()} (${status}, id ${id})`
    } else if (args.action === 'move' && args.id) {
      await saveTasks($, list => list.map(t => (t.id === args.id ? { ...t, status, at: now } : t)))
      note = `옮김: ${args.id} → ${status}`
    } else if (args.action === 'remove' && args.id) {
      await saveTasks($, list => list.filter(t => t.id !== args.id))
      note = `지움: ${args.id}`
    }
    const list = await read($, tasks)
    const lines = list.map(t => `${t.id} [${t.status}] ${t.text}`).join('\n') || '(비어 있음)'

    return { result: `${note ? note + '\n' : ''}${lines}` }
  })

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    const a = e as unknown as {
      items?: { content?: unknown; status?: unknown }[]
      advance?: boolean
      done?: number[]
      start?: number
    }
    const ok = (s: unknown): PlanStatus => (s === 'completed' || s === 'in_progress' ? s : 'pending')
    await update($, plan, list => {
      if (Array.isArray(a.items)) {
        return a.items.map(it => ({ content: String(it.content ?? ''), status: ok(it.status) }))
      }
      let out: PlanItem[] = list.map(p => ({ ...p }))
      const setAt = (i: number, st: PlanStatus) => {
        out = out.map((p, k) => (k === i ? { ...p, status: st } : p))
      }
      if (a.advance) {
        const i = out.findIndex(p => p.status === 'in_progress')
        if (i >= 0) setAt(i, 'completed')
        const j = out.findIndex(p => p.status === 'pending')
        if (j >= 0) setAt(j, 'in_progress')
      }
      for (const n of a.done ?? []) if (n >= 1 && n <= out.length) setAt(n - 1, 'completed')
      if (typeof a.start === 'number' && a.start >= 1 && a.start <= out.length) {
        out = out.map(p => (p.status === 'in_progress' ? { ...p, status: 'pending' as const } : p))
        setAt(a.start - 1, 'in_progress')
      }
      return out
    })

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    await update($, plan, list => list.map(p => ({ ...p, status: 'completed' as const })))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const ev = e as unknown as { agentId?: string; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }
    if (!ev.agentId && ev.usage) {
      const now = await $.clock.now()
      const input = (ev.usage.input_tokens ?? 0) + (ev.usage.cache_read_input_tokens ?? 0) + (ev.usage.cache_creation_input_tokens ?? 0)
      const output = ev.usage.output_tokens ?? 0
      await update($, turns, list => [...list, { at: now, input, output }].slice(-60))
      const day = localDay(now)
      let saved: DayTok[] = []
      await update($, days, list => {
        const has = list.some(d => d.day === day)
        saved = (has ? list.map(d => (d.day === day ? { ...d, input: d.input + input, output: d.output + output } : d)) : [...list, { day, input, output }]).slice(-30)
        return saved
      })
      await $.store.set('days', saved)
    }
    const u = await $.session.usage()
    await update($, snap, () => ({
      costUsd: u.cost?.usd,
      contextPct: u.context.percent,
      limits: u.rateLimits.map(r => ({ kind: r.kind, pct: r.percentUsed })),
    }))

    return done
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Progress } = $.ui.resolve(e)
    const width = e.props.bodyColumns ?? 40
    const list = await read($, tasks)
    const steps = await read($, plan)
    const tlist = await read($, turns)
    const dlist = await read($, days)
    const s = await read($, snap)
    const text = await read($, draft)

    const cycle = (id: string) => () =>
      saveTasks($, l => l.map(t => (t.id === id ? { ...t, status: NEXT[t.status] } : t)))
    const remove = (id: string) => () => saveTasks($, l => l.filter(t => t.id !== id))
    const add = async (value: string) => {
      const v = value.trim()
      if (!v) return
      const now = await $.clock.now()
      const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`
      await saveTasks($, l => [...l, { id, text: v, status: 'todo', at: now }])
      await update($, draft, () => '')
    }

    const row = (t: Task) => (
      <Box flexDirection="row">
        <Button key={`c-${t.id}`} plain onPress={cycle(t.id)}>
          {t.status === 'done' ? '✓ ' : t.status === 'doing' ? '▶ ' : '○ '}
          {t.status === 'done' ? <Text dimColor>{t.text}</Text> : t.text}
        </Button>
        <Text> </Text>
        <Button key={`x-${t.id}`} plain onPress={remove(t.id)}>
          <Text dimColor>삭제</Text>
        </Button>
      </Box>
    )

    const doing = list.filter(t => t.status === 'doing')
    const todo = list.filter(t => t.status === 'todo')
    const done = list.filter(t => t.status === 'done').slice(-6)

    const turnVals = tlist.slice(-20).map(t => t.input + t.output)
    const turnLabels = tlist.slice(-20).map((_, i, arr) => `${tlist.length - arr.length + i + 1}턴`)
    const dayVals = dlist.slice(-7).map(d => d.input + d.output)
    const dayLabels = dlist.slice(-7).map(d => d.day.slice(5).replace('-', '/'))
    const sumIn = tlist.reduce((n, t) => n + t.input, 0)
    const sumOut = tlist.reduce((n, t) => n + t.output, 0)

    let charts
    if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
      const { Svg } = $.ui.resolve(e)
      charts = (
        <Box flexDirection="column">
          {turnVals.length > 0 && (
            <Svg source={barsSvg(turnVals, turnLabels, '#7F77DD', '턴별 토큰')} alt={`턴별 토큰, 최근 ${turnVals.length}턴`} />
          )}
          {dayVals.length > 0 && (
            <Svg source={barsSvg(dayVals, dayLabels, '#1D9E75', '날짜별 토큰')} alt={`날짜별 토큰, 최근 ${dayVals.length}일`} />
          )}
        </Box>
      )
    } else {
      charts = (
        <Box flexDirection="column">
          {textBars(turnVals.slice(-8), turnLabels.slice(-8), width).map(l => (
            <Text>{l}</Text>
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {steps.length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold>Claude 작업</Text>
            {steps.map(p => (
              <Text dimColor={p.status === 'completed'}>
                {p.status === 'completed' ? '✓ ' : p.status === 'in_progress' ? '▶ ' : '· '}
                {p.content}
              </Text>
            ))}
          </Box>
        )}

        <Text bold>진행 중</Text>
        {doing.length === 0 ? <Text dimColor>없음</Text> : doing.map(row)}
        <Text> </Text>
        <Text bold>할 일</Text>
        {todo.length === 0 ? <Text dimColor>없음</Text> : todo.map(row)}
        <Text> </Text>
        <Text bold>한 일</Text>
        {done.length === 0 ? <Text dimColor>없음</Text> : done.map(row)}
        <Text> </Text>
        <Input
          key="new-task"
          placeholder="새 할 일"
          submitLabel="추가"
          value={text}
          onInput={v => void update($, draft, () => v)}
          onSubmit={v => void add(v)}
        />
        <Text dimColor>항목을 누르면 할 일 → 진행 중 → 한 일로 넘어가요</Text>

        <Text> </Text>
        <Text bold>토큰 사용량</Text>
        <Text dimColor>
          이번 세션 {tlist.length}턴 · 입력 {fmt(sumIn)} · 출력 {fmt(sumOut)}
          {s?.costUsd !== undefined ? ` · 비용(추정) $${s.costUsd.toFixed(2)}` : ''}
        </Text>
        {s?.contextPct !== undefined && (
          <Progress label="컨텍스트" value={s.contextPct} max={100} valueText={`${Math.round(s.contextPct)}%`} />
        )}
        {(s?.limits ?? []).map(l => (
          <Progress label={LIMIT_NAME[l.kind] ?? l.kind} value={Math.min(l.pct, 100)} max={100} valueText={`${l.pct}%`} />
        ))}
        {tlist.length === 0 ? <Text dimColor>이 패널이 켜진 뒤의 턴부터 기록돼요.</Text> : charts}
      </Box>
    )
  })
}
