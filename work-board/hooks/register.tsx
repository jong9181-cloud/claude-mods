import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DayUse, DoneStep, PlanItem, PlanStatus, Snapshot, TurnTok, WeekView } from '../types'

const PANE = 'work-board'
const PLAN_PANE = 'work-board-plan'

const plan = atom({ plugin: 'work-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const doneLog = atom({ plugin: 'work-board', key: 'doneLog' } as const, [] as DoneStep[], { shape: 'done-1' })
const turns = atom({ plugin: 'work-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-2' })
const usage = atom({ plugin: 'work-board', key: 'usage' } as const, {} as Record<string, DayUse>, { shape: 'usage-1' })
const scanState = atom({ plugin: 'work-board', key: 'scanState' } as const, { busy: false, files: 0, done: 0 }, { shape: 'scan-1' })
const snap = atom({ plugin: 'work-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-2' })
const week = atom({ plugin: 'work-board', key: 'week' } as const, 'this' as WeekView)

const LIMIT_NAME: Record<string, string> = { five_hour: '5시간 한도', seven_day: '7일 한도', spend_limit: '사용 한도' }
const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일']
const DAY_MS = 86_400_000

// 색
const C_ACCENT = '#7F77DD'
const C_TODAY = '#D97757'
const C_CACHE = '#8A8880'
const C_GHOST = '#888780'
const LEVEL_TEXT = { ok: undefined, warn: 'warning', danger: 'error' } as const
const LEVEL_HEX = { ok: '#7F77DD', warn: '#E0A33B', danger: '#E5534B' } as const

// ── 숫자·날짜 ──────────────────────────────────────────

function fmt(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return `${Math.round(n)}`
}

function localDay(ms: number): string {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

/** 월요일을 0으로 센 요일 */
function weekdayIndex(ms: number): number {
  return (new Date(ms).getDay() + 6) % 7
}

function untilText(iso: string | undefined, now: number): string | undefined {
  if (!iso) return undefined
  const left = Date.parse(iso) - now
  if (!Number.isFinite(left)) return undefined
  if (left <= 0) return '곧 초기화'
  const m = Math.floor(left / 60_000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (d > 0) return `${d}일 ${h}시간 뒤 초기화`
  if (h > 0) return `${h}시간 ${m % 60}분 뒤 초기화`
  return `${m}분 뒤 초기화`
}

function timeText(ms: number): string {
  const d = new Date(ms)
  return `${`${d.getHours()}`.padStart(2, '0')}:${`${d.getMinutes()}`.padStart(2, '0')}`
}

function level(pct: number): 'ok' | 'warn' | 'danger' {
  return pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'
}

const total = (u: DayUse | undefined) => (u ? u.in + u.cw + u.cr + u.out : 0)
const fresh = (u: DayUse | undefined) => (u ? u.in + u.cw + u.out : 0)

// ── SVG ────────────────────────────────────────────────

function meterSvg(pct: number, color: string): string {
  const w = Math.max(0, Math.min(100, pct)) * 10
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="8" viewBox="0 0 1000 8" preserveAspectRatio="none">` +
    `<rect x="0" y="0" width="1000" height="8" rx="4" fill="${C_GHOST}" fill-opacity="0.22"/>` +
    `<rect x="0" y="0" width="${w.toFixed(1)}" height="8" rx="4" fill="${color}"/>` +
    `</svg>`
  )
}

type Bar = { parts: { v: number; color: string; opacity?: number }[]; ghost?: number; tip: string; isEmpty?: boolean }

/** 쌓은 막대. ghost는 비교용 점선 막대, isEmpty는 기록 없는 날의 빈 자리. 글자는 SVG 밖에 둔다. */
function barsSvg(bars: Bar[], height: number): string {
  const W = 1000
  const n = Math.max(bars.length, 1)
  const max = Math.max(...bars.map(b => Math.max(b.parts.reduce((a, p) => a + p.v, 0), b.ghost ?? 0)), 1)
  const slot = W / n
  const bw = Math.min(slot * 0.62, 110)
  const body = bars
    .map((b, i) => {
      const x = i * slot + (slot - bw) / 2
      let out = ''
      if (b.isEmpty) out += `<rect x="${x.toFixed(1)}" y="${height - 3}" width="${bw.toFixed(1)}" height="3" fill="${C_GHOST}" fill-opacity="0.25"/>`
      let y = height
      for (const p of b.parts) {
        const h = (height * p.v) / max
        if (h <= 0) continue
        y -= h
        out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(2)}" width="${bw.toFixed(1)}" height="${h.toFixed(2)}" fill="${p.color}" fill-opacity="${p.opacity ?? 1}"/>`
      }
      if (b.ghost) {
        const gh = (height * b.ghost) / max
        out += `<rect x="${x.toFixed(1)}" y="${(height - gh).toFixed(2)}" width="${bw.toFixed(1)}" height="${gh.toFixed(2)}" fill="none" stroke="${C_GHOST}" stroke-opacity="0.8" stroke-dasharray="5 4" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`
      }
      return `<g><title>${b.tip}</title><rect x="${(i * slot).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${height}" fill="transparent"/>${out}</g>`
    })
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none">` +
    `<line x1="0" y1="${height - 0.5}" x2="${W}" y2="${height - 0.5}" stroke="${C_GHOST}" stroke-opacity="0.35"/>` +
    body +
    `</svg>`
  )
}

function textMeter(pct: number, width: number): string {
  const room = Math.max(6, width)
  const fill = Math.round((room * Math.max(0, Math.min(100, pct))) / 100)
  return '█'.repeat(fill) + '░'.repeat(room - fill)
}

// ── 대화 기록에서 날짜별 토큰 모으기 ───────────────────
// 이 PC의 Claude Code 대화 기록(~/.claude/projects/**.jsonl)을 조금씩 읽어
// 날짜별 입력·캐시·출력 토큰을 더한다. 읽은 위치를 기억해 다음엔 새로 붙은 부분만 읽는다.

const KEEP_DAYS = 42
const CHUNK = 4 * 1024 * 1024
type FileMark = { off: number; keys: string[] }
type Hist = { files: Record<string, FileMark>; days: Record<string, DayUse> }

const mem: {
  hist?: Hist
  root?: string
  queue: { path: string; size: number }[]
  rest: Record<string, string>
  plannedAt: number
  snapAt: number
  chain: Promise<void>
  isTickWaiting: boolean
} = { queue: [], rest: {}, plannedAt: 0, snapAt: 0, chain: Promise.resolve(), isTickWaiting: false }

/** 기록 읽기는 한 번에 하나씩: 앞선 일이 끝난 뒤에 이어서 돈다. */
function exclusive(fn: () => Promise<void>): Promise<void> {
  mem.chain = mem.chain.then(fn).catch(() => undefined)
  return mem.chain
}

function isHist(v: unknown): v is Hist {
  return typeof v === 'object' && v !== null && 'files' in v && 'days' in v
}

async function loadHist($: EngineInterface): Promise<Hist> {
  if (!mem.hist) {
    const saved = await $.store.get('hist-1')
    mem.hist = isHist(saved) ? saved : { files: {}, days: {} }
    const days = mem.hist.days
    await update($, usage, () => ({ ...days }))
  }
  return mem.hist
}

async function listJsonl($: EngineInterface, dir: string, sep: string, depth: number): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = []
  const entries = await $.fs.list(dir).catch(() => [])
  for (const en of entries) {
    const p = `${dir}${sep}${en.name}`
    if (en.kind === 'file' && en.name.endsWith('.jsonl')) out.push({ path: p, size: en.size })
    else if (en.kind === 'dir' && depth > 0) out.push(...(await listJsonl($, p, sep, depth - 1)))
  }
  return out
}

async function planScan($: EngineInterface, now: number): Promise<void> {
  const hist = await loadHist($)
  mem.plannedAt = now
  if (!mem.root) {
    const info = await $.session.info()
    const t = info.transcriptPath
    if (!t) return
    mem.root = t.replace(/[\\/][^\\/]*$/, '').replace(/[\\/][^\\/]*$/, '')
  }
  const sep = mem.root.includes('\\') ? '\\' : '/'
  const all = await listJsonl($, mem.root, sep, 3)
  const since = now - 35 * DAY_MS
  const queue: { path: string; size: number }[] = []
  for (const f of all) {
    const mark = hist.files[f.path]
    if (mark && mark.off >= f.size) continue
    if (!mark) {
      const st = await $.fs.stat(f.path).catch(() => undefined)
      if (!st || st.mtimeMs < since) continue
    }
    queue.push(f)
  }
  mem.queue = queue
  await update($, scanState, () => ({ busy: queue.length > 0, files: queue.length, done: 0 }))
}

function addLine(hist: Hist, mark: FileMark, line: string, since: string): void {
  if (line.indexOf('"usage"') < 0 || line.indexOf('"assistant"') < 0) return
  let d: { type?: string; timestamp?: string; requestId?: string; message?: { id?: string; usage?: Record<string, unknown> } }
  try {
    d = JSON.parse(line)
  } catch {
    return
  }
  const u = d.message?.usage
  if (d.type !== 'assistant' || !u || !d.timestamp) return
  const key = `${d.message?.id ?? ''}:${d.requestId ?? ''}`
  if (key !== ':' && mark.keys.includes(key)) return
  if (key !== ':') mark.keys = [...mark.keys.slice(-15), key]
  const ms = Date.parse(d.timestamp)
  if (!Number.isFinite(ms)) return
  const day = localDay(ms)
  if (day < since) return
  const num = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0)
  const cur = hist.days[day] ?? { in: 0, cw: 0, cr: 0, out: 0 }
  hist.days[day] = {
    in: cur.in + num('input_tokens'),
    cw: cur.cw + num('cache_creation_input_tokens'),
    cr: cur.cr + num('cache_read_input_tokens'),
    out: cur.out + num('output_tokens'),
  }
}

async function scanStep($: EngineInterface, chunks: number, now: number): Promise<void> {
  const hist = await loadHist($)
  const since = localDay(now - KEEP_DAYS * DAY_MS)
  let left = chunks
  let touched = false
  while (left > 0 && mem.queue.length > 0) {
    const f = mem.queue[0]!
    const mark = hist.files[f.path] ?? { off: 0, keys: [] }
    if (mark.off > f.size) mark.off = f.size
    const len = Math.min(CHUNK, f.size - mark.off)
    if (len > 0) {
      const text = await $.fs.read(f.path, { offset: mark.off, length: len }).catch(() => '')
      const lines = ((mem.rest[f.path] ?? '') + text).split('\n')
      const tail = lines.pop() ?? ''
      // 한 줄이 아주 길면(이미지가 든 도구 결과 등) 버린다: 사용량 줄은 짧다.
      mem.rest[f.path] = tail.length > 2_000_000 ? '' : tail
      for (const line of lines) addLine(hist, mark, line, since)
      mark.off += len
      touched = true
    }
    hist.files[f.path] = mark
    if (mark.off >= f.size) {
      mem.queue.shift()
      await update($, scanState, s => ({ ...s, done: s.done + 1, busy: mem.queue.length > 0 }))
    }
    left -= 1
  }
  if (touched) {
    for (const day of Object.keys(hist.days)) if (day < since) delete hist.days[day]
    await $.store.set('hist-1', hist)
    const days = hist.days
    await update($, usage, () => ({ ...days }))
  }
}

async function refreshSnap($: EngineInterface): Promise<void> {
  const u = await $.session.usage()
  await update($, snap, () => ({
    costUsd: u.cost?.usd,
    contextPct: u.context.percent,
    limits: u.rateLimits.map(r => ({ kind: r.kind, pct: r.percentUsed, resetsAt: r.resetsAt })),
  }))
}

/** 타이머가 부르는 일: 새 기록 찾기(5분마다), 밀린 기록 읽기, 한도 새로고침(1분마다) */
async function tick($: EngineInterface): Promise<void> {
  if (mem.isTickWaiting) return
  mem.isTickWaiting = true
  await exclusive(async () => {
    mem.isTickWaiting = false
    const now = await $.clock.now()
    if (now - mem.plannedAt > 5 * 60_000 && mem.queue.length === 0) await planScan($, now)
    if (mem.queue.length > 0) await scanStep($, 3, now)
    if (now - mem.snapAt > 60_000) {
      mem.snapAt = now
      await refreshSnap($)
    }
  })
}

/** 끝난 단계를 이번 세션의 한 일 목록에 더한다(같은 내용은 한 번만). */
async function logDone($: EngineInterface, steps: PlanItem[]): Promise<void> {
  const finished = steps.filter(p => p.status === 'completed').map(p => p.content)
  if (finished.length === 0) return
  const now = await $.clock.now()
  await update($, doneLog, list => {
    const seen = new Set(list.map(d => d.content))
    return [...list, ...finished.filter(c => !seen.has(c)).map(content => ({ content, at: now }))].slice(-100)
  })
}

// ── 훅 ────────────────────────────────────────────────

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'board', description: 'Claude 작업과 사용량 패널 열기' })
    mem.hist = undefined
    mem.root = undefined
    mem.queue = []
    mem.rest = {}
    mem.plannedAt = 0
    mem.snapAt = 0
    mem.chain = Promise.resolve()
    mem.isTickWaiting = false
    void $.ui.open({ id: PANE, title: '업무판' })
    $.clock.every(1500, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'board' }, async $ => {
    await $.ui.open({ id: PANE, title: '업무판' })

    return { text: '업무판을 열었어요.' }
  })

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    const a = e as unknown as {
      items?: { content?: unknown; status?: unknown }[]
      advance?: boolean
      done?: number[]
      start?: number
    }
    const ok = (s: unknown): PlanStatus => (s === 'completed' || s === 'in_progress' ? s : 'pending')
    if (Array.isArray(a.items)) await logDone($, await read($, plan))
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
    await logDone($, await read($, plan))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    await update($, plan, list => list.map(p => ({ ...p, status: 'completed' as const })))
    await logDone($, await read($, plan))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const ev = e as unknown as { agentId?: string; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }
    const now = await $.clock.now()
    if (!ev.agentId && ev.usage) {
      const input = (ev.usage.input_tokens ?? 0) + (ev.usage.cache_creation_input_tokens ?? 0)
      const cache = ev.usage.cache_read_input_tokens ?? 0
      const output = ev.usage.output_tokens ?? 0
      await update($, turns, list => [...list, { at: now, input, cache, output }].slice(-60))
    }
    mem.snapAt = now
    await refreshSnap($)
    // 턴이 끝날 때마다 새로 쌓인 기록을 조금 읽는다.
    await exclusive(async () => {
      if (mem.queue.length === 0) await planScan($, now)
      await scanStep($, 2, now)
    })

    return done
  }).catch(($, e, next) => next(e))

  // ── Claude 작업 상세 창 ──
  on('ui.render', { component: 'Pane', requestId: PLAN_PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const steps = await read($, plan)
    const log = await read($, doneLog)
    const doing = steps.filter(p => p.status === 'in_progress')
    const todo = steps.filter(p => p.status === 'pending')
    const doneList = [...log].reverse()

    const section = (title: string, color: string | undefined, count: number, body: JSX.Element) => (
      <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
        <Box flexDirection="row" justifyContent="space-between">
          <Text size="caption" weight="semibold" color={color}>
            {title}
          </Text>
          <Text size="caption" color="inactive" tabular>
            {count}
          </Text>
        </Box>
        {body}
      </Box>
    )
    const empty = (t: string) => (
      <Text size="caption" color="inactive">
        {t}
      </Text>
    )

    return (
      <Box flexDirection="column" gap="md">
        {section(
          '진행 중',
          'claude',
          doing.length,
          doing.length ? (
            <Box flexDirection="column" gap="xs">
              {doing.map(p => (
                <Text weight="semibold" wrap="wrap">
                  ◐ {p.content}
                </Text>
              ))}
            </Box>
          ) : (
            empty('지금 진행 중인 단계가 없어요.')
          ),
        )}
        {section(
          '할 일',
          'inactive',
          todo.length,
          todo.length ? (
            <Box flexDirection="column" gap="xs">
              {todo.map(p => (
                <Text wrap="wrap">○ {p.content}</Text>
              ))}
            </Box>
          ) : (
            empty('남은 단계가 없어요.')
          ),
        )}
        {section(
          '한 일',
          'success',
          doneList.length,
          doneList.length ? (
            <Box flexDirection="column" gap="xs">
              {doneList.map(d => (
                <Box flexDirection="row" gap="sm" justifyContent="space-between">
                  <Box flexShrink={1}>
                    <Text wrap="wrap" color="inactive">
                      ● {d.content}
                    </Text>
                  </Box>
                  <Text size="caption" color="inactive" tabular>
                    {timeText(d.at)}
                  </Text>
                </Box>
              ))}
            </Box>
          ) : (
            empty('이번 세션에서 끝낸 단계가 아직 없어요.')
          ),
        )}
      </Box>
    )
  })

  // ── 메인 패널 ──
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const isGui = e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile'
    let svg: (source: string, alt: string, height: number, isInteractive?: boolean) => JSX.Element | null = () => null
    if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
      const { Svg } = $.ui.resolve(e)
      svg = (source, alt, height, isInteractive) =>
        isInteractive ? <Svg source={source} alt={alt} height={height} isInteractive /> : <Svg source={source} alt={alt} height={height} />
    }
    const width = e.props.bodyColumns ?? 40
    const now = await $.clock.now()
    const steps = await read($, plan)
    const tlist = await read($, turns)
    const days = await read($, usage)
    const sc = await read($, scanState)
    const s = await read($, snap)
    const view = await read($, week)

    const meters = [
      ...(s?.limits ?? []).map(l => ({ key: l.kind, label: LIMIT_NAME[l.kind] ?? l.kind, pct: l.pct, note: untilText(l.resetsAt, now) })),
      ...(s?.contextPct !== undefined ? [{ key: 'context', label: '컨텍스트', pct: s.contextPct, note: undefined as string | undefined }] : []),
    ]
    const current = steps.find(p => p.status === 'in_progress')

    // 접힌 위젯: 한눈에 보는 두 줄
    if (e.props.placement === 'widget') {
      const top = meters.reduce<{ label: string; pct: number } | undefined>((m, x) => (!m || x.pct > m.pct ? x : m), undefined)
      return (
        <Box flexDirection="column">
          <Text weight="semibold" wrap="truncate-end">
            {current ? `◐ ${current.content}` : `오늘 ${fmt(total(days[localDay(now)]))}`}
          </Text>
          {top && (
            <Text size="caption" color={LEVEL_TEXT[level(top.pct)]} tabular>
              {top.label} {Math.round(top.pct)}%
            </Text>
          )}
        </Box>
      )
    }

    const sectionTitle = (title: string, right?: JSX.Element | string) => (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text size="caption" weight="semibold" color="inactive">
          {title}
        </Text>
        {typeof right === 'string' ? (
          <Text size="caption" color="inactive" tabular>
            {right}
          </Text>
        ) : (
          right
        )}
      </Box>
    )
    const card = (children: JSX.Element) => (
      <Box flexDirection="column" gap="sm" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
        {children}
      </Box>
    )
    const openPlan = () => $.ui.open({ id: PLAN_PANE, title: 'Claude 작업' })

    // ── Claude 작업 ──
    let planCard
    if (steps.length > 0) {
      const n = steps.length
      const completed = steps.filter(p => p.status === 'completed').length
      const upcoming = steps.find(p => p.status === 'pending')
      const isAllDone = completed === n
      planCard = card(
        <Box flexDirection="column" gap="xs">
          {sectionTitle(
            'Claude 작업',
            <Box flexDirection="row" gap="sm" alignItems="center">
              <Text size="caption" color="inactive" tabular>
                {completed}/{n}
              </Text>
              <Button key="open-plan" plain onPress={openPlan}>
                <Text size="caption" color="suggestion">
                  자세히 보기 ↗
                </Text>
              </Button>
            </Box>,
          )}
          {isGui ? svg(meterSvg((completed / n) * 100, isAllDone ? '#1D9E75' : C_TODAY), `Claude 작업 ${completed}/${n}단계`, 8) : null}
          {isAllDone ? (
            <Text color="success">✓ 끝났어요 · {n}단계</Text>
          ) : (
            <Box flexDirection="column">
              <Text weight="semibold" wrap="wrap">
                {current ? `◐ ${current.content}` : '대기 중'}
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

    // ── 한도 ──
    const meterRow = (m: { key: string; label: string; pct: number; note?: string }) => {
      const lv = level(m.pct)
      return (
        <Box key={`m-${m.key}`} flexDirection="column" gap={0}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="flex-end">
            <Box flexDirection="row" gap="sm" alignItems="flex-end">
              <Text size="footnote">{m.label}</Text>
              {m.note && (
                <Text size="caption" color="inactive">
                  {m.note}
                </Text>
              )}
            </Box>
            <Text size="footnote" weight="semibold" color={LEVEL_TEXT[lv]} tabular>
              {Math.round(m.pct)}%
            </Text>
          </Box>
          {isGui ? svg(meterSvg(m.pct, LEVEL_HEX[lv]), `${m.label} ${Math.round(m.pct)}%`, 8) : <Text color={LEVEL_TEXT[lv]}>{textMeter(m.pct, width - 6)}</Text>}
        </Box>
      )
    }
    const limitsCard = card(
      <Box flexDirection="column" gap="sm">
        {sectionTitle('한도', s?.costUsd !== undefined ? `이번 세션 API 환산 $${s.costUsd.toFixed(2)}` : undefined)}
        {meters.length > 0 ? (
          <Box flexDirection="column" gap="sm">
            {meters.map(meterRow)}
          </Box>
        ) : (
          <Text size="caption" color="inactive">
            첫 턴이 끝나면 한도와 컨텍스트가 보여요.
          </Text>
        )}
      </Box>,
    )

    // ── 요일별 사용량 ──
    const todayIdx = weekdayIndex(now)
    const mondayMs = now - todayIdx * DAY_MS
    const dayOf = (weekOffset: number, i: number) => localDay(mondayMs + (i - weekOffset * 7) * DAY_MS)
    const avgOf = (i: number) => {
      let sum = 0
      let cnt = 0
      for (let w = 1; w <= 4; w++) {
        const u = days[dayOf(w, i)]
        if (u) {
          sum += total(u)
          cnt += 1
        }
      }
      return cnt ? sum / cnt : 0
    }
    const bars: Bar[] = WEEKDAYS.map((wd, i) => {
      if (view === 'avg') {
        const v = avgOf(i)
        return { parts: [{ v, color: C_ACCENT }], tip: `${wd}요일 4주 평균 · ${fmt(v)}`, isEmpty: v === 0 }
      }
      const off = view === 'last' ? 1 : 0
      const key = dayOf(off, i)
      const u = days[key]
      const isToday = off === 0 && i === todayIdx
      const ghost = total(days[dayOf(off + 1, i)])
      return {
        parts: [
          { v: fresh(u), color: isToday ? C_TODAY : C_ACCENT },
          { v: u?.cr ?? 0, color: isToday ? C_TODAY : C_ACCENT, opacity: 0.38 },
        ],
        ghost: ghost || undefined,
        isEmpty: !u,
        tip: `${key.slice(5).replace('-', '/')} (${wd}) · ${fmt(total(u))}` + (u ? ` — 캐시 읽기 ${fmt(u.cr)} · 새 입력 ${fmt(u.in + u.cw)} · 출력 ${fmt(u.out)}` : ''),
      }
    })
    const weekSum = (off: number, upto: number) => WEEKDAYS.slice(0, upto + 1).reduce((a, _, i) => a + total(days[dayOf(off, i)]), 0)
    const thisSum = weekSum(0, todayIdx)
    const lastSame = weekSum(1, todayIdx)
    const delta = lastSame > 0 ? Math.round(((thisSum - lastSame) / lastSame) * 100) : undefined
    const hasHistory = Object.keys(days).length > 0

    const seg = (v: WeekView, label: string) => (
      <Button key={`w-${v}`} plain onPress={() => update($, week, () => v)}>
        <Text size="caption" weight={view === v ? 'semibold' : 'regular'} color={view === v ? undefined : 'inactive'} underline={view === v}>
          {label}
        </Text>
      </Button>
    )

    let summary: string
    if (view === 'this') summary = `이번 주 ${fmt(thisSum)}` + (delta !== undefined ? ` · 지난주 같은 기간보다 ${delta >= 0 ? '+' : ''}${delta}%` : '')
    else if (view === 'last') summary = `지난주 ${fmt(weekSum(1, 6))}`
    else summary = `지난 4주 요일 평균 · 하루 ${fmt(WEEKDAYS.reduce((a, _, i) => a + avgOf(i), 0) / 7)}`

    const maxBar = Math.max(...bars.map(x => x.parts.reduce((a, p) => a + p.v, 0)), 1)
    const weekCard = card(
      <Box flexDirection="column" gap="sm">
        {sectionTitle(
          '요일별 사용량',
          <Box flexDirection="row" gap="sm">
            {seg('this', '이번 주')}
            {seg('last', '지난주')}
            {seg('avg', '4주 평균')}
          </Box>,
        )}
        {!hasHistory ? (
          <Text size="caption" color="inactive">
            {sc.busy ? `대화 기록을 읽는 중이에요 (${sc.done}/${sc.files})` : '대화 기록을 찾는 중이에요.'}
          </Text>
        ) : (
          <Box flexDirection="column" gap="xs">
            <Text size="footnote" weight="semibold" tabular>
              {summary}
            </Text>
            {isGui ? (
              <Box flexDirection="column" gap="xs">
                {svg(barsSvg(bars, 84), `${view === 'avg' ? '4주 요일 평균' : view === 'last' ? '지난주' : '이번 주'} 요일별 토큰`, 84, true)}
                <Box flexDirection="row">
                  {WEEKDAYS.map((wd, i) => (
                    <Box flexGrow={1} width={0} alignItems="center">
                      <Text
                        size="caption"
                        weight={view === 'this' && i === todayIdx ? 'semibold' : 'regular'}
                        color={view === 'this' && i === todayIdx ? 'claude' : 'inactive'}
                      >
                        {wd}
                      </Text>
                    </Box>
                  ))}
                </Box>
              </Box>
            ) : (
              <Box flexDirection="column">
                {bars.map((b, i) => {
                  const v = b.parts.reduce((a, p) => a + p.v, 0)
                  return (
                    <Text tabular>
                      {WEEKDAYS[i]} {'█'.repeat(Math.round(((width - 14) * v) / maxBar))} {fmt(v)}
                    </Text>
                  )
                })}
              </Box>
            )}
            <Text size="caption" color="inactive" wrap="wrap">
              {view === 'avg' ? '지난 4주 같은 요일의 평균' : '진한 부분은 새 입력·출력, 옅은 부분은 캐시 읽기, 점선은 그 전 주'} · 이 PC의 모든 Claude Code 세션 기준
              {sc.busy ? ` · 기록 읽는 중 ${sc.done}/${sc.files}` : ''}
            </Text>
          </Box>
        )}
      </Box>,
    )

    // ── 이번 세션 ──
    const recent = tlist.slice(-24)
    const sumIn = tlist.reduce((a, t) => a + t.input, 0)
    const sumCache = tlist.reduce((a, t) => a + t.cache, 0)
    const sumOut = tlist.reduce((a, t) => a + t.output, 0)
    const firstNo = tlist.length - recent.length + 1
    const peak = recent.reduce((m, t) => Math.max(m, t.input + t.cache + t.output), 0)
    const sessionCard =
      tlist.length > 0 &&
      card(
        <Box flexDirection="column" gap="xs">
          {sectionTitle('이번 세션', `${tlist.length}턴`)}
          <Box flexDirection="row" alignItems="flex-end" gap="sm">
            <Text size="title" weight="semibold" tabular>
              {fmt(sumIn + sumCache + sumOut)}
            </Text>
            <Text size="footnote" color="inactive">
              토큰
            </Text>
          </Box>
          <Text size="caption" color="inactive" tabular wrap="wrap">
            새 입력 {fmt(sumIn)} · 출력 {fmt(sumOut)} · 캐시 읽기 {fmt(sumCache)}
          </Text>
          {isGui &&
            svg(
              barsSvg(
                recent.map((t, i) => ({
                  parts: [
                    { v: t.input + t.output, color: C_ACCENT },
                    { v: t.cache, color: C_CACHE, opacity: 0.45 },
                  ],
                  tip: `${firstNo + i}턴 · 새 입력 ${fmt(t.input)} · 출력 ${fmt(t.output)} · 캐시 읽기 ${fmt(t.cache)}`,
                })),
                56,
              ),
              `이번 세션 턴별 토큰, 최대 ${fmt(peak)}`,
              56,
              true,
            )}
          {isGui && (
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
          )}
        </Box>,
      )

    return (
      <Box flexDirection="column" gap="md">
        {planCard}
        {limitsCard}
        {weekCard}
        {sessionCard}
      </Box>
    )
  })
}
