import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DayTok, PlanItem, PlanStatus, Snapshot, Task, TaskStatus, TurnTok } from '../types'

const PANE = 'work-board'
const TOOL = 'mcp__work-board__board'

const tasks = atom({ plugin: 'work-board', key: 'tasks' } as const, [] as Task[], { shape: 'tasks-1' })
const plan = atom({ plugin: 'work-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const turns = atom({ plugin: 'work-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-2' })
const days = atom({ plugin: 'work-board', key: 'days' } as const, [] as DayTok[], { shape: 'days-1' })
const snap = atom({ plugin: 'work-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-1' })
const draft = atom({ plugin: 'work-board', key: 'draft' } as const, '')
const showDone = atom({ plugin: 'work-board', key: 'showDone' } as const, false)

const NEXT: Record<TaskStatus, TaskStatus> = { todo: 'doing', doing: 'done', done: 'todo' }
const NEXT_LABEL: Record<TaskStatus, string> = { todo: '시작', doing: '완료', done: '되돌리기' }
const ICON: Record<TaskStatus, string> = { todo: '○', doing: '◐', done: '●' }
const LIMIT_NAME: Record<string, string> = { five_hour: '5시간 한도', seven_day: '7일 한도', spend_limit: '사용 한도' }

// 차트 색: 새 입력(보라), 캐시 읽기(회색), 출력(초록)
const C_INPUT = '#7F77DD'
const C_CACHE = '#8A8880'
const C_OUTPUT = '#1D9E75'
const C_DAY = '#7F77DD'

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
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

/** 한도·컨텍스트 비율에 맞는 상태: 70% 미만 보통, 90% 미만 주의, 그 이상 위험 */
function level(pct: number): 'ok' | 'warn' | 'danger' {
  return pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'
}
const LEVEL_TEXT = { ok: undefined, warn: 'warning', danger: 'error' } as const
const LEVEL_HEX = { ok: '#7F77DD', warn: '#E0A33B', danger: '#E5534B' } as const

/** 가로로 늘어나는 막대(트랙 + 채움). 글자는 넣지 않아 확대돼도 깨지지 않는다. */
function meterSvg(pct: number, color: string): string {
  const w = Math.max(0, Math.min(100, pct)) * 10
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="8" viewBox="0 0 1000 8" preserveAspectRatio="none">` +
    `<rect x="0" y="0" width="1000" height="8" rx="4" fill="#888780" fill-opacity="0.22"/>` +
    `<rect x="0" y="0" width="${w.toFixed(1)}" height="8" rx="4" fill="${color}"/>` +
    `</svg>`
  )
}

/** 쌓은 막대 차트. 축 글자는 SVG 밖 Text로 그린다. */
function stackSvg(stacks: { parts: { v: number; color: string }[]; tip: string }[], height: number): string {
  const W = 1000
  const n = Math.max(stacks.length, 1)
  const max = Math.max(...stacks.map(s => s.parts.reduce((a, p) => a + p.v, 0)), 1)
  const slot = W / n
  const bw = Math.min(slot * 0.68, 90)
  const bars = stacks
    .map((s, i) => {
      const x = i * slot + (slot - bw) / 2
      let y = height
      const segs = s.parts
        .map(p => {
          const h = (height * p.v) / max
          y -= h
          return h > 0 ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(2)}" width="${bw.toFixed(1)}" height="${h.toFixed(2)}" fill="${p.color}"/>` : ''
        })
        .join('')
      return `<g><title>${s.tip}</title>${segs}</g>`
    })
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none">` +
    `<line x1="0" y1="${height - 0.5}" x2="${W}" y2="${height - 0.5}" stroke="#888780" stroke-opacity="0.35"/>` +
    bars +
    `</svg>`
  )
}

function textMeter(pct: number, width: number): string {
  const room = Math.max(6, width)
  const fill = Math.round((room * Math.max(0, Math.min(100, pct))) / 100)
  return '█'.repeat(fill) + '░'.repeat(room - fill)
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
      const input = (ev.usage.input_tokens ?? 0) + (ev.usage.cache_creation_input_tokens ?? 0)
      const cache = ev.usage.cache_read_input_tokens ?? 0
      const output = ev.usage.output_tokens ?? 0
      await update($, turns, list => [...list, { at: now, input, cache, output }].slice(-60))
      const day = localDay(now)
      let saved: DayTok[] = []
      await update($, days, list => {
        const has = list.some(d => d.day === day)
        const add = input + cache
        saved = (has ? list.map(d => (d.day === day ? { ...d, input: d.input + add, output: d.output + output } : d)) : [...list, { day, input: add, output }]).slice(-30)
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
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const isGui = e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile'
    // 그래픽 화면에서만 Svg를 쓴다. 가로는 칸에 맞춰 늘어나고 세로는 고정.
    let svg: (source: string, alt: string, height: number, isInteractive?: boolean) => JSX.Element | null = () => null
    if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
      const { Svg } = $.ui.resolve(e)
      svg = (source, alt, height, isInteractive) =>
        isInteractive ? <Svg source={source} alt={alt} height={height} isInteractive /> : <Svg source={source} alt={alt} height={height} />
    }
    const width = e.props.bodyColumns ?? 40
    const list = await read($, tasks)
    const steps = await read($, plan)
    const tlist = await read($, turns)
    const dlist = await read($, days)
    const s = await read($, snap)
    const text = await read($, draft)
    const isDoneOpen = await read($, showDone)

    const doing = list.filter(t => t.status === 'doing')
    const todo = list.filter(t => t.status === 'todo')
    const done = list.filter(t => t.status === 'done')
    const meters = [
      ...(s?.limits ?? []).map(l => ({ key: l.kind, label: LIMIT_NAME[l.kind] ?? l.kind, pct: l.pct })),
      ...(s?.contextPct !== undefined ? [{ key: 'context', label: '컨텍스트', pct: s.contextPct }] : []),
    ]

    // 접힌 위젯: 한눈에 보는 두 줄
    if (e.props.placement === 'widget') {
      const top = meters.reduce<{ label: string; pct: number } | undefined>((m, x) => (!m || x.pct > m.pct ? x : m), undefined)
      return (
        <Box flexDirection="column">
          <Text weight="semibold" wrap="truncate-end">
            {doing[0] ? `◐ ${doing[0].text}` : `할 일 ${todo.length}개`}
          </Text>
          {top && (
            <Text size="caption" color={LEVEL_TEXT[level(top.pct)]} tabular>
              {top.label} {Math.round(top.pct)}%
            </Text>
          )}
        </Box>
      )
    }

    const cycle = (id: string) => () => saveTasks($, l => l.map(t => (t.id === id ? { ...t, status: NEXT[t.status] } : t)))
    const remove = (id: string) => () => saveTasks($, l => l.filter(t => t.id !== id))
    const clearDone = () => saveTasks($, l => l.filter(t => t.status !== 'done'))
    const add = async (value: string) => {
      const v = value.trim()
      if (!v) return
      const now = await $.clock.now()
      const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`
      await saveTasks($, l => [...l, { id, text: v, status: 'todo', at: now }])
      await update($, draft, () => '')
    }

    const sectionTitle = (title: string, right?: string) => (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text size="caption" weight="semibold" color="inactive">
          {title}
        </Text>
        {right !== undefined && (
          <Text size="caption" color="inactive" tabular>
            {right}
          </Text>
        )}
      </Box>
    )

    const card = (children: JSX.Element) => (
      <Box flexDirection="column" gap="sm" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
        {children}
      </Box>
    )

    // ── Claude 작업 ─────────────────────────────
    let planCard
    if (steps.length > 0) {
      const total = steps.length
      const completed = steps.filter(p => p.status === 'completed').length
      const current = steps.find(p => p.status === 'in_progress')
      const upcoming = steps.find(p => p.status === 'pending')
      const isAllDone = completed === total
      planCard = card(
        <Box flexDirection="column" gap="xs">
          {sectionTitle('Claude 작업', `${completed}/${total}`)}
          {isGui && svg(meterSvg((completed / total) * 100, isAllDone ? C_OUTPUT : '#D97757'), `Claude 작업 ${completed}/${total}단계`, 8)}
          {isAllDone ? (
            <Text color="success">✓ 끝났어요 · {total}단계</Text>
          ) : (
            <Box flexDirection="column">
              <Text weight="semibold" wrap="wrap">
                {current ? `▶ ${current.content}` : '대기 중'}
              </Text>
              {upcoming && (
                <Text size="caption" color="inactive" wrap="truncate-end">
                  다음 · {upcoming.content}
                </Text>
              )}
            </Box>
          )}
        </Box>,
      )
    }

    // ── 업무 ────────────────────────────────────
    const row = (t: Task) => (
      <Box key={`r-${t.id}`} flexDirection="row" alignItems="flex-start" gap="xs" paddingY={0}>
        <Button key={`c-${t.id}`} plain onPress={cycle(t.id)}>
          <Text color={t.status === 'doing' ? 'claude' : t.status === 'done' ? 'success' : 'inactive'}>{ICON[t.status]}</Text>
        </Button>
        <Box flexGrow={1} flexShrink={1}>
          <Text
            wrap="wrap"
            weight={t.status === 'doing' ? 'semibold' : 'regular'}
            dimColor={t.status === 'done'}
            strikethrough={t.status === 'done'}
          >
            {t.text}
          </Text>
        </Box>
        <Box
          flexDirection="row"
          gap="xs"
          display={isGui ? 'none' : 'flex'}
          hover={isGui ? { display: 'flex' } : undefined}
        >
          <Button key={`n-${t.id}`} plain onPress={cycle(t.id)}>
            <Text size="caption" color="suggestion">
              {NEXT_LABEL[t.status]}
            </Text>
          </Button>
          <Button key={`x-${t.id}`} plain onPress={remove(t.id)}>
            <Text size="caption" color="inactive">
              삭제
            </Text>
          </Button>
        </Box>
      </Box>
    )

    const group = (label: string, color: string | undefined, items: Task[]) =>
      items.length > 0 && (
        <Box flexDirection="column" gap="xs">
          <Text size="caption" color={color} weight="medium">
            {label} {items.length}
          </Text>
          {items.map(row)}
        </Box>
      )

    const tasksCard = card(
      <Box flexDirection="column" gap="sm">
        {sectionTitle('업무', list.length > 0 ? `진행 ${doing.length} · 할 일 ${todo.length} · 완료 ${done.length}` : undefined)}
        <Input
          key="new-task"
          placeholder="할 일을 적고 Enter"
          submitLabel="추가"
          value={text}
          onInput={v => void update($, draft, () => v)}
          onSubmit={v => void add(v)}
        />
        {list.length === 0 ? (
          <Text size="caption" color="inactive" wrap="wrap">
            아직 업무가 없어요. ○를 누르면 할 일 → 진행 중 → 완료로 넘어가요.
          </Text>
        ) : (
          <Box flexDirection="column" gap="sm">
            {group('진행 중', 'claude', doing)}
            {group('할 일', 'inactive', todo)}
            {done.length > 0 && (
              <Box flexDirection="column" gap="xs">
                <Box flexDirection="row" justifyContent="space-between">
                  <Button key="toggle-done" plain onPress={() => update($, showDone, v => !v)}>
                    <Text size="caption" color="success" weight="medium">
                      {isDoneOpen ? '▾' : '▸'} 완료 {done.length}
                    </Text>
                  </Button>
                  {isDoneOpen && (
                    <Button key="clear-done" plain onPress={clearDone}>
                      <Text size="caption" color="inactive">
                        완료 비우기
                      </Text>
                    </Button>
                  )}
                </Box>
                {isDoneOpen && done.slice(-10).reverse().map(row)}
              </Box>
            )}
          </Box>
        )}
      </Box>,
    )

    // ── 사용량 ──────────────────────────────────
    const meterRow = (m: { key: string; label: string; pct: number }) => {
      const lv = level(m.pct)
      return (
        <Box key={`m-${m.key}`} flexDirection="column" gap={0}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text size="footnote">{m.label}</Text>
            <Text size="footnote" weight="semibold" color={LEVEL_TEXT[lv]} tabular>
              {Math.round(m.pct)}%
            </Text>
          </Box>
          {isGui ? (
            svg(meterSvg(m.pct, LEVEL_HEX[lv]), `${m.label} ${Math.round(m.pct)}%`, 8)
          ) : (
            <Text color={LEVEL_TEXT[lv]}>{textMeter(m.pct, width - 6)}</Text>
          )}
        </Box>
      )
    }

    const recent = tlist.slice(-24)
    const sumIn = tlist.reduce((n, t) => n + t.input, 0)
    const sumCache = tlist.reduce((n, t) => n + t.cache, 0)
    const sumOut = tlist.reduce((n, t) => n + t.output, 0)
    const total = sumIn + sumCache + sumOut
    const peak = recent.reduce((m, t) => Math.max(m, t.input + t.cache + t.output), 0)
    const firstNo = tlist.length - recent.length + 1

    const legend = (color: string, label: string) => (
      <Box flexDirection="row" gap="xs" alignItems="center">
        <Text color={color}>■</Text>
        <Text size="caption" color="inactive">
          {label}
        </Text>
      </Box>
    )

    let turnChart
    if (recent.length > 0 && isGui) {
      turnChart = (
        <Box flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Text size="caption" weight="medium">
              턴별 토큰
            </Text>
            <Box flexDirection="row" gap="sm">
              {legend(C_CACHE, '캐시')}
              {legend(C_INPUT, '새 입력')}
              {legend(C_OUTPUT, '출력')}
            </Box>
          </Box>
          {svg(
stackSvg(
              recent.map((t, i) => ({
                parts: [
                  { v: t.cache, color: C_CACHE },
                  { v: t.input, color: C_INPUT },
                  { v: t.output, color: C_OUTPUT },
                ],
                tip: `${firstNo + i}턴 · 캐시 ${fmt(t.cache)} · 새 입력 ${fmt(t.input)} · 출력 ${fmt(t.output)}`,
              })),
              72,
            ),
`최근 ${recent.length}턴의 턴별 토큰, 최대 ${fmt(peak)}`,
72,
true,
)}
          <Box flexDirection="row" justifyContent="space-between">
            <Text size="caption" color="inactive" tabular>
              {firstNo}턴
            </Text>
            <Text size="caption" color="inactive" tabular>
              최대 {fmt(peak)}
            </Text>
            <Text size="caption" color="inactive" tabular>
              {tlist.length}턴
            </Text>
          </Box>
        </Box>
      )
    } else if (recent.length > 0) {
      const max = Math.max(peak, 1)
      turnChart = (
        <Box flexDirection="column">
          {recent.slice(-8).map((t, i, arr) => {
            const v = t.input + t.cache + t.output
            const no = tlist.length - arr.length + i + 1
            return (
              <Text tabular>
                {`${no}`.padStart(3)}턴 {'█'.repeat(Math.max(1, Math.round(((width - 16) * v) / max)))} {fmt(v)}
              </Text>
            )
          })}
        </Box>
      )
    }

    const week = dlist.slice(-7)
    let dayChart
    if (week.length >= 2 && isGui) {
      dayChart = (
        <Box flexDirection="column" gap="xs">
          <Text size="caption" weight="medium">
            최근 {week.length}일
          </Text>
          {svg(
stackSvg(
              week.map(d => ({ parts: [{ v: d.input + d.output, color: C_DAY }], tip: `${d.day} · ${fmt(d.input + d.output)}` })),
              48,
            ),
`최근 ${week.length}일 날짜별 토큰`,
48,
true,
)}
          <Box flexDirection="row" justifyContent="space-between">
            {week.map(d => (
              <Text size="caption" color="inactive" tabular>
                {d.day.slice(5).replace('-', '/')}
              </Text>
            ))}
          </Box>
        </Box>
      )
    }

    const usageCard = card(
      <Box flexDirection="column" gap="md">
        {sectionTitle('사용량', tlist.length > 0 ? `이번 세션 ${tlist.length}턴` : undefined)}
        {meters.length > 0 ? (
          <Box flexDirection="column" gap="sm">
            {meters.map(meterRow)}
          </Box>
        ) : (
          <Text size="caption" color="inactive">
            첫 턴이 끝나면 한도와 컨텍스트가 보여요.
          </Text>
        )}
        {tlist.length > 0 && (
          <Box flexDirection="column" gap={0}>
            <Box flexDirection="row" alignItems="flex-end" gap="sm">
              <Text size="title" weight="semibold" tabular>
                {fmt(total)}
              </Text>
              <Text size="footnote" color="inactive">
                토큰 처리
              </Text>
            </Box>
            <Text size="caption" color="inactive" tabular wrap="wrap">
              캐시 {fmt(sumCache)} · 새 입력 {fmt(sumIn)} · 출력 {fmt(sumOut)}
              {s?.costUsd !== undefined ? ` · API 환산 $${s.costUsd.toFixed(2)}` : ''}
            </Text>
          </Box>
        )}
        {turnChart}
        {dayChart}
      </Box>,
    )

    return (
      <Box flexDirection="column" gap="md">
        {planCard}
        {tasksCard}
        {usageCard}
      </Box>
    )
  })
}
