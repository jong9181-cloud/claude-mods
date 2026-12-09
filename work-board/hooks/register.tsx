import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DayUse, DoneStep, Env, Forecast, PlanItem, PlanStatus, Snapshot, TurnTok, WeekView } from '../types'

const PANE = 'work-board'
const PLAN_PANE = 'work-board-plan'

const plan = atom({ plugin: 'work-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const doneLog = atom({ plugin: 'work-board', key: 'doneLog' } as const, [] as DoneStep[], { shape: 'done-1' })
const turns = atom({ plugin: 'work-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-2' })
const usage = atom({ plugin: 'work-board', key: 'usage' } as const, {} as Record<string, DayUse>, { shape: 'usage-2' })
const scanState = atom({ plugin: 'work-board', key: 'scanState' } as const, { busy: false, files: 0, done: 0 }, { shape: 'scan-1' })
const snap = atom({ plugin: 'work-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-3' })
const forecast = atom({ plugin: 'work-board', key: 'forecast' } as const, {} as Record<string, Forecast>, { shape: 'fc-1' })
const env = atom({ plugin: 'work-board', key: 'env' } as const, {} as Env, { shape: 'env-1' })
const week = atom({ plugin: 'work-board', key: 'week' } as const, 'this' as WeekView)
const folded = atom({ plugin: 'work-board', key: 'folded' } as const, [] as string[], { shape: 'fold-1' })

const LIMIT_NAME: Record<string, string> = { five_hour: '5시간', seven_day: '7일', spend_limit: '사용 한도' }
const LIMIT_ORDER = ['seven_day', 'five_hour', 'spend_limit']
const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일']
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

// 색
const C_ACCENT = '#7F77DD'
const C_TODAY = '#D97757'
const C_CACHE = '#8A8880'
const C_GHOST = '#888780'
const LEVEL_TEXT = { ok: undefined, warn: 'warning', danger: 'error' } as const
const LEVEL_HEX = { ok: '#7F77DD', warn: '#E0A33B', danger: '#E5534B' } as const
const MODEL_COLOR: Record<string, string> = { Fable: '#D4537E', Opus: '#7F77DD', Sonnet: '#1D9E75', Haiku: '#E0A33B', 기타: '#888780' }
const MODEL_ORDER = ['Fable', 'Opus', 'Sonnet', 'Haiku', '기타']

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

function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${`${d.getHours()}`.padStart(2, '0')}:${`${d.getMinutes()}`.padStart(2, '0')}`
}

/** 오늘 15:20 / 내일 03:10 / 목 03:10 */
function whenText(ms: number, now: number): string {
  const days = Math.round((Date.parse(localDay(ms)) - Date.parse(localDay(now))) / DAY_MS)
  const prefix = days === 0 ? '오늘' : days === 1 ? '내일' : WEEKDAYS[weekdayIndex(ms)]
  return `${prefix} ${hhmm(ms)}`
}

/** 2일 5시간 / 3시간 12분 / 12분 */
function spanText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (d > 0) return `${d}일 ${h}시간`
  if (h > 0) return `${h}시간 ${m % 60}분`
  return `${m}분`
}

function level(pct: number): 'ok' | 'warn' | 'danger' {
  return pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'
}

/** claude-opus-5-5 → Opus 5.5 */
function modelLabel(id: string | undefined): string | undefined {
  if (!id) return undefined
  const m = /(fable|opus|sonnet|haiku)[-\s]?(\d+)?(?:[-.](\d+))?/i.exec(id)
  if (!m) return id
  const fam = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase()
  return m[2] ? `${fam} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : fam
}

function family(id: string | undefined): string | undefined {
  if (!id || id.startsWith('<')) return undefined
  const m = /(fable|opus|sonnet|haiku)/i.exec(id)
  return m ? m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase() : '기타'
}

const total = (u: DayUse | undefined) => (u ? u.in + u.cw + u.cr + u.out : 0)
const fresh = (u: DayUse | undefined) => (u ? u.in + u.cw + u.out : 0)

// ── SVG ────────────────────────────────────────────────

/** 가로 막대: 채움, 예측 연장(빗금), 100% 눈금. 글자는 넣지 않는다. */
function meterSvg(pct: number, color: string, projected?: number): string {
  const cl = (v: number) => Math.max(0, Math.min(100, v)) * 10
  const w = cl(pct)
  const pw = projected !== undefined ? cl(projected) : 0
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10" viewBox="0 0 1000 10" preserveAspectRatio="none">` +
    `<defs><pattern id="h" width="14" height="10" patternUnits="userSpaceOnUse" patternTransform="skewX(-35)"><rect width="7" height="10" fill="${color}" fill-opacity="0.45"/></pattern></defs>` +
    `<rect x="0" y="1" width="1000" height="8" rx="4" fill="${C_GHOST}" fill-opacity="0.2"/>` +
    (pw > w ? `<rect x="${w.toFixed(1)}" y="1" width="${(pw - w).toFixed(1)}" height="8" fill="url(#h)"/>` : '') +
    `<rect x="0" y="1" width="${w.toFixed(1)}" height="8" rx="4" fill="${color}"/>` +
    `</svg>`
  )
}

type Bar = { parts: { v: number; color: string; opacity?: number }[]; ghost?: number; tip: string; isEmpty?: boolean }

/** 쌓은 막대. ghost는 비교용 점선, isEmpty는 기록 없는 날의 빈 자리. */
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

/** 비중 막대(가로 100%) */
function shareSvg(parts: { label: string; v: number; color: string }[]): string {
  const sum = parts.reduce((a, p) => a + p.v, 0) || 1
  let x = 0
  const rects = parts
    .map(p => {
      const w = (1000 * p.v) / sum
      const r = `<rect x="${x.toFixed(1)}" y="0" width="${Math.max(0, w - 3).toFixed(1)}" height="10" rx="3" fill="${p.color}"><title>${p.label} ${Math.round((100 * p.v) / sum)}%</title></rect>`
      x += w
      return r
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10" viewBox="0 0 1000 10" preserveAspectRatio="none">${rects}</svg>`
}

function textMeter(pct: number, width: number): string {
  const room = Math.max(6, width)
  const fill = Math.round((room * Math.max(0, Math.min(100, pct))) / 100)
  return '█'.repeat(fill) + '░'.repeat(room - fill)
}

// ── 대화 기록에서 날짜별 토큰 모으기 ───────────────────
// 이 PC의 Claude Code 대화 기록(~/.claude/projects/**.jsonl)을 조금씩 읽어
// 날짜별 입력·캐시·출력 토큰과 모델 계열별 합계를 더한다. 읽은 위치를 기억해 다음엔 새로 붙은 부분만 읽는다.

const HIST_KEY = 'hist-2'
const KEEP_DAYS = 42
const CHUNK = 4 * 1024 * 1024
type FileMark = { off: number; keys: string[] }
type Hist = { files: Record<string, FileMark>; days: Record<string, DayUse> }
type Sample = { t: number; p: number }

const mem: {
  hist?: Hist
  burn?: Record<string, Sample[]>
  root?: string
  cwd?: string
  queue: { path: string; size: number }[]
  rest: Record<string, string>
  plannedAt: number
  snapAt: number
  envAt: number
  chain: Promise<void>
  isTickWaiting: boolean
} = { queue: [], rest: {}, plannedAt: 0, snapAt: 0, envAt: 0, chain: Promise.resolve(), isTickWaiting: false }

/** 무거운 일은 한 번에 하나씩: 앞선 일이 끝난 뒤에 이어서 돈다. */
function exclusive(fn: () => Promise<void>): Promise<void> {
  mem.chain = mem.chain.then(fn).catch(() => undefined)
  return mem.chain
}

function isHist(v: unknown): v is Hist {
  return typeof v === 'object' && v !== null && 'files' in v && 'days' in v
}

async function loadHist($: EngineInterface): Promise<Hist> {
  if (!mem.hist) {
    const saved = await $.store.get(HIST_KEY)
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
  let d: { type?: string; timestamp?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown> } }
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
  const add = { in: num('input_tokens'), cw: num('cache_creation_input_tokens'), cr: num('cache_read_input_tokens'), out: num('output_tokens') }
  const cur = hist.days[day] ?? { in: 0, cw: 0, cr: 0, out: 0, m: {} }
  const fam = family(d.message?.model)
  const m = { ...cur.m }
  if (fam) m[fam] = (m[fam] ?? 0) + add.in + add.cw + add.cr + add.out
  hist.days[day] = { in: cur.in + add.in, cw: cur.cw + add.cw, cr: cur.cr + add.cr, out: cur.out + add.out, m }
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
    await $.store.set(HIST_KEY, hist)
    const days = hist.days
    await update($, usage, () => ({ ...days }))
  }
}

// ── 한도 기록과 소진 예측 ──────────────────────────────
// 한도 %가 바뀔 때마다(또는 30분마다) 시각과 함께 남기고,
// 최근 구간(5시간 한도는 1시간, 7일 한도는 24시간)의 오르는 속도로 소진 시각을 계산한다.

const BURN_KEY = 'burn-1'
const WINDOW_H: Record<string, number> = { five_hour: 1, seven_day: 24 }

function isBurn(v: unknown): v is Record<string, Sample[]> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function project(samples: Sample[], pct: number, now: number, windowH: number, resetsAt?: string): Forecast {
  const start = now - windowH * HOUR_MS
  let base: Sample | undefined
  for (const s of samples) {
    if (s.t <= start) base = s
    else {
      if (!base) base = s
      break
    }
  }
  if (!base || now - base.t < 10 * 60_000) return { rate: 0, windowH, isNew: true }
  const rate = (pct - base.p) / ((now - base.t) / HOUR_MS)
  if (rate <= 0) return { rate: Math.max(0, rate), windowH }
  const eta = now + ((100 - pct) / rate) * HOUR_MS
  const reset = resetsAt ? Date.parse(resetsAt) : NaN
  if (Number.isFinite(reset) && eta > reset) return { rate, windowH, peak: Math.min(100, pct + rate * ((reset - now) / HOUR_MS)) }
  return { rate, windowH, eta }
}

async function refreshSnap($: EngineInterface, now: number): Promise<void> {
  const u = await $.session.usage()
  const limits = u.rateLimits.map(r => ({ kind: r.kind, pct: r.percentUsed, resetsAt: r.resetsAt }))
  await update($, snap, () => ({ costUsd: u.cost?.usd, contextPct: u.context.percent, limits, at: now }))

  if (!mem.burn) {
    const saved = await $.store.get(BURN_KEY)
    mem.burn = isBurn(saved) ? saved : {}
  }
  const burn = mem.burn
  let changed = false
  const fc: Record<string, Forecast> = {}
  for (const l of limits) {
    let list = burn[l.kind] ?? []
    const last = list[list.length - 1]
    if (last && l.pct < last.p - 1) list = [] // 초기화됨
    if (!last || last.p !== l.pct || now - last.t > 30 * 60_000) {
      const keep = now - ((WINDOW_H[l.kind] ?? 24) * 2 + 1) * HOUR_MS
      list = [...list.filter(s => s.t >= keep), { t: now, p: l.pct }].slice(-400)
      changed = true
    }
    burn[l.kind] = list
    fc[l.kind] = project(list, l.pct, now, WINDOW_H[l.kind] ?? 24, l.resetsAt)
  }
  if (changed) await $.store.set(BURN_KEY, burn)
  await update($, forecast, () => fc)
}

async function refreshEnv($: EngineInterface): Promise<void> {
  const model = await $.session.model().catch(() => undefined)
  let branch: string | undefined
  let changes: number | undefined
  let unpublished: number | undefined
  const path = mem.cwd ?? (await $.session.cwd().catch(() => undefined))
  if (path) {
    const wc = await $.vcs.detect({ path }).catch(() => null)
    if (wc) {
      branch = wc.branch ?? wc.revision?.slice(0, 7) ?? undefined
      const st = await $.vcs.status({ path: wc.root, vcs: wc.vcs }).catch(() => undefined)
      if (st && st.changes) {
        changes = st.changes.length
        unpublished = st.unpublished
      }
    }
  }
  await update($, env, () => ({ model, branch, changes, unpublished }))
}

/** 타이머가 부르는 일: 새 기록 찾기(5분마다), 밀린 기록 읽기, 한도(1분)·환경(30초) 새로고침 */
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
      await refreshSnap($, now)
    }
    if (now - mem.envAt > 30_000) {
      mem.envAt = now
      await refreshEnv($)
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

/** 한도 한 개의 예측을 한 문장으로 */
function forecastText(f: Forecast | undefined, now: number): { text: string; tone: 'ok' | 'warn' | 'danger' } | undefined {
  if (!f) return undefined
  if (f.isNew) return { text: '속도 재는 중 · 10분쯤 뒤부터 예측해요', tone: 'ok' }
  if (f.rate <= 0) return { text: `최근 ${f.windowH}시간 증가 없음`, tone: 'ok' }
  const speed = `시간당 +${f.rate < 1 ? f.rate.toFixed(2) : f.rate.toFixed(1)}%p`
  if (f.eta !== undefined) {
    const left = f.eta - now
    return { text: `${speed} · 이 속도면 ${whenText(f.eta, now)} 소진`, tone: left < 6 * HOUR_MS ? 'danger' : 'warn' }
  }
  if (f.peak !== undefined) return { text: `${speed} · 초기화 전 예상 최고 ${Math.round(f.peak)}%`, tone: f.peak >= 90 ? 'warn' : 'ok' }
  return { text: speed, tone: 'ok' }
}

// ── 훅 ────────────────────────────────────────────────

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'board', description: 'Claude 작업과 사용량 패널 열기' })
    mem.hist = undefined
    mem.burn = undefined
    mem.root = undefined
    mem.cwd = (e as unknown as { cwd?: string }).cwd
    mem.queue = []
    mem.rest = {}
    mem.plannedAt = 0
    mem.snapAt = 0
    mem.envAt = 0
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
    // 턴이 끝날 때마다 한도·환경을 새로 읽고, 새로 쌓인 기록을 조금 읽는다.
    await exclusive(async () => {
      mem.snapAt = now
      await refreshSnap($, now)
      mem.envAt = now
      await refreshEnv($)
      if (mem.queue.length === 0) await planScan($, now)
      await scanStep($, 2, now)
    })

    return done
  }).catch(($, e, next) => next(e))

  // ── 입력창 위 HUD 한 줄 ──
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const s = await read($, snap)
    const fc = await read($, forecast)
    const ev = await read($, env)
    const steps = await read($, plan)
    const cols = e.props.bodyColumns

    const items: { key: string; prio: number; width: number; node: JSX.Element }[] = []
    const model = modelLabel(ev.model)
    if (model)
      items.push({
        key: 'model',
        prio: 1,
        width: model.length + 2,
        node: (
          <Text color="claude" weight="semibold">
            ◆ {model}
          </Text>
        ),
      })
    if (ev.branch) {
      const dirty = ev.changes ? ` ●${ev.changes}` : ''
      const ahead = ev.unpublished ? ` ↑${ev.unpublished}` : ''
      items.push({
        key: 'branch',
        prio: 4,
        width: ev.branch.length + dirty.length + ahead.length + 2,
        node: (
          <Text>
            ⎇ {ev.branch}
            {dirty && <Text color="warning">{dirty}</Text>}
            {ahead && <Text color="suggestion">{ahead}</Text>}
          </Text>
        ),
      })
    }
    if (s?.contextPct !== undefined) {
      const pct = Math.round(s.contextPct)
      items.push({
        key: 'ctx',
        prio: 3,
        width: 10,
        node: (
          <Text>
            <Text color="inactive">컨텍스트 </Text>
            <Text color={LEVEL_TEXT[level(pct)]} weight="semibold" tabular>
              {pct}%
            </Text>
          </Text>
        ),
      })
    }
    const limits = [...(s?.limits ?? [])].sort((a, b) => LIMIT_ORDER.indexOf(a.kind) - LIMIT_ORDER.indexOf(b.kind))
    for (const l of limits) {
      const f = fc[l.kind]
      const reset = l.resetsAt ? Date.parse(l.resetsAt) - now : NaN
      const warn = f?.eta !== undefined ? ` ⚠ ${whenText(f.eta, now)} 소진` : ''
      const tail = Number.isFinite(reset) ? ` · ${spanText(reset)}` : ''
      items.push({
        key: `lim-${l.kind}`,
        prio: l.kind === 'seven_day' ? 2 : 5,
        width: 8 + tail.length + warn.length,
        node: (
          <Text>
            <Text color="inactive">{LIMIT_NAME[l.kind] ?? l.kind} </Text>
            <Text color={LEVEL_TEXT[level(l.pct)]} weight="semibold" tabular>
              {Math.round(l.pct)}%
            </Text>
            <Text color="inactive">{tail}</Text>
            {warn && <Text color="error">{warn}</Text>}
          </Text>
        ),
      })
    }
    if (steps.length > 0) {
      const doneN = steps.filter(p => p.status === 'completed').length
      const isAll = doneN === steps.length
      items.push({
        key: 'plan',
        prio: 6,
        width: 10,
        node: (
          <Text color={isAll ? 'success' : undefined}>
            {isAll ? '✓' : '◐'} 작업 {doneN}/{steps.length}
          </Text>
        ),
      })
    }
    if (items.length === 0) return next(e)

    // 좁으면 덜 중요한 것부터 뺀다.
    const keep = [...items]
    const sepW = 3
    const fits = () => keep.reduce((a, it) => a + it.width, 0) + sepW * (keep.length - 1) <= cols
    while (keep.length > 1 && !fits()) {
      const drop = keep.reduce((w, it) => (it.prio > w.prio ? it : w))
      keep.splice(keep.indexOf(drop), 1)
    }
    return (
      <Box flexDirection="row" gap={0}>
        {keep.map((it, i) => (
          <Box key={it.key} flexDirection="row">
            {i > 0 && <Text color="inactive"> │ </Text>}
            {it.node}
          </Box>
        ))}
      </Box>
    )
  })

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
                    {hhmm(d.at)}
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
    const fc = await read($, forecast)
    const ev = await read($, env)
    const view = await read($, week)
    const foldedList = await read($, folded)

    const limits = [...(s?.limits ?? [])].sort((a, b) => LIMIT_ORDER.indexOf(a.kind) - LIMIT_ORDER.indexOf(b.kind))
    const current = steps.find(p => p.status === 'in_progress')

    // 접힌 위젯: 한눈에 보는 두 줄
    if (e.props.placement === 'widget') {
      const top = limits.reduce<{ kind: string; pct: number } | undefined>((m, x) => (!m || x.pct > m.pct ? x : m), undefined)
      const eta = top ? fc[top.kind]?.eta : undefined
      return (
        <Box flexDirection="column">
          <Text weight="semibold" wrap="truncate-end">
            {current ? `◐ ${current.content}` : `오늘 ${fmt(total(days[localDay(now)]))} 토큰`}
          </Text>
          {top && (
            <Text size="caption" color={eta !== undefined ? 'error' : LEVEL_TEXT[level(top.pct)]} tabular>
              {LIMIT_NAME[top.kind] ?? top.kind} 한도 {Math.round(top.pct)}%{eta !== undefined ? ` · ${whenText(eta, now)} 소진` : ''}
            </Text>
          )}
        </Box>
      )
    }

    const toggleFold = (id: string) => () => update($, folded, l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id]))
    const card = (id: string, title: string, right: JSX.Element | string | undefined, body: JSX.Element, peek?: JSX.Element) => {
      const isFolded = foldedList.includes(id)
      return (
        <Box key={`card-${id}`} flexDirection="column" gap="sm" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Button key={`fold-${id}`} plain onPress={toggleFold(id)}>
              <Text size="caption" weight="semibold" color="inactive">
                {isFolded ? '▸' : '▾'} {title}
              </Text>
            </Button>
            {typeof right === 'string' ? (
              <Text size="caption" color="inactive" tabular>
                {right}
              </Text>
            ) : (
              right
            )}
          </Box>
          {isFolded ? peek : body}
        </Box>
      )
    }

    // ── 1. 한도와 예측 ──
    const tile = (label: string, pct: number, sub: string | undefined, subTone?: 'ok' | 'warn' | 'danger', projected?: number) => {
      const lv = level(pct)
      return (
        <Box key={`t-${label}`} flexDirection="column" flexGrow={1} width={0} minWidth={12} gap={0}>
          <Text size="caption" color="inactive">
            {label}
          </Text>
          <Text size="title" weight="semibold" color={LEVEL_TEXT[lv]} tabular>
            {Math.round(pct)}%
          </Text>
          {isGui ? svg(meterSvg(pct, LEVEL_HEX[lv], projected), `${label} ${Math.round(pct)}%`, 10) : <Text color={LEVEL_TEXT[lv]}>{textMeter(pct, 10)}</Text>}
          {sub && (
            <Text size="caption" color={subTone ? LEVEL_TEXT[subTone] ?? 'inactive' : 'inactive'} wrap="wrap">
              {sub}
            </Text>
          )}
        </Box>
      )
    }
    const verdicts: { text: string; tone: 'ok' | 'warn' | 'danger'; label: string }[] = []
    const tiles = limits.map(l => {
      const f = fc[l.kind]
      const reset = l.resetsAt ? Date.parse(l.resetsAt) - now : NaN
      const v = forecastText(f, now)
      if (v) verdicts.push({ ...v, label: `${LIMIT_NAME[l.kind] ?? l.kind} 한도` })
      const projected = f?.peak ?? (f?.eta !== undefined ? 100 : undefined)
      return tile(`${LIMIT_NAME[l.kind] ?? l.kind} 한도`, l.pct, Number.isFinite(reset) ? `${spanText(reset)} 뒤 초기화` : undefined, undefined, projected)
    })
    if (s?.contextPct !== undefined) tiles.push(tile('컨텍스트', s.contextPct, s.contextPct >= 80 ? '곧 압축될 수 있어요' : undefined, s.contextPct >= 80 ? 'warn' : undefined))

    const worst = verdicts.reduce<(typeof verdicts)[number] | undefined>((w, v) => (!w || ['ok', 'warn', 'danger'].indexOf(v.tone) > ['ok', 'warn', 'danger'].indexOf(w.tone) ? v : w), undefined)
    const limitsCard = card(
      'limits',
      '한도',
      s ? `${hhmm(s.at)} 기준` : undefined,
      tiles.length > 0 ? (
        <Box flexDirection="column" gap="sm">
          <Box flexDirection="row" gap="md" flexWrap="wrap">
            {tiles}
          </Box>
          {verdicts.length > 0 && (
            <Box flexDirection="column" gap={0}>
              {verdicts.map(v => (
                <Text size="footnote" color={LEVEL_TEXT[v.tone] ?? 'inactive'} wrap="wrap">
                  {v.tone === 'ok' ? '✓' : '⚠'} {v.label} · {v.text}
                </Text>
              ))}
            </Box>
          )}
          {!limits.some(l => fc[l.kind]?.eta !== undefined || fc[l.kind]?.peak !== undefined) ? null : (
            <Text size="caption" color="inactive">
              빗금은 지금 속도로 초기화 전까지 더 쓸 양이에요. 5시간 한도는 최근 1시간, 7일 한도는 최근 24시간 속도로 계산해요.
            </Text>
          )}
        </Box>
      ) : (
        <Text size="caption" color="inactive">
          첫 턴이 끝나면 한도와 컨텍스트가 보여요.
        </Text>
      ),
      worst ? (
        <Text size="caption" color={LEVEL_TEXT[worst.tone] ?? 'inactive'} wrap="truncate-end">
          {limits.map(l => `${LIMIT_NAME[l.kind] ?? l.kind} ${Math.round(l.pct)}%`).join(' · ')} — {worst.text}
        </Text>
      ) : undefined,
    )

    // ── 2. Claude 작업 ──
    let planCard
    if (steps.length > 0) {
      const n = steps.length
      const completed = steps.filter(p => p.status === 'completed').length
      const upcoming = steps.find(p => p.status === 'pending')
      const isAllDone = completed === n
      planCard = card(
        'plan',
        'Claude 작업',
        <Box flexDirection="row" gap="sm" alignItems="center">
          <Text size="caption" color="inactive" tabular>
            {completed}/{n}
          </Text>
          <Button key="open-plan" plain onPress={() => $.ui.open({ id: PLAN_PANE, title: 'Claude 작업' })}>
            <Text size="caption" color="suggestion">
              자세히 보기 ↗
            </Text>
          </Button>
        </Box>,
        <Box flexDirection="column" gap="xs">
          {isGui ? svg(meterSvg((completed / n) * 100, isAllDone ? '#1D9E75' : C_TODAY), `Claude 작업 ${completed}/${n}단계`, 10) : null}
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
        <Text size="caption" color={isAllDone ? 'success' : undefined} wrap="truncate-end">
          {isAllDone ? `✓ 끝났어요 · ${n}단계` : `◐ ${current?.content ?? '대기 중'}`}
        </Text>,
      )
    }

    // ── 3. 요일별 사용량 + 모델 비중 ──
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
    const off = view === 'last' ? 1 : 0
    const bars: Bar[] = WEEKDAYS.map((wd, i) => {
      if (view === 'avg') {
        const v = avgOf(i)
        return { parts: [{ v, color: C_ACCENT }], tip: `${wd}요일 4주 평균 · ${fmt(v)}`, isEmpty: v === 0 }
      }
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
        tip: `${key.slice(5).replace('-', '/')} (${wd}) · ${fmt(total(u))}` + (u ? ` — 새 입력 ${fmt(u.in + u.cw)} · 출력 ${fmt(u.out)} · 캐시 읽기 ${fmt(u.cr)}` : ''),
      }
    })
    const weekDays = (o: number, upto: number) => WEEKDAYS.slice(0, upto + 1).map((_, i) => days[dayOf(o, i)])
    const sumOf = (list: (DayUse | undefined)[]) => list.reduce((a, u) => a + total(u), 0)
    const thisSum = sumOf(weekDays(0, todayIdx))
    const lastSame = sumOf(weekDays(1, todayIdx))
    const delta = lastSame > 0 ? Math.round(((thisSum - lastSame) / lastSame) * 100) : undefined
    const hasHistory = Object.keys(days).length > 0

    // 보는 범위(이번 주 / 지난주 / 4주)의 모델 비중과 캐시 적중률
    const scope: (DayUse | undefined)[] =
      view === 'avg' ? [1, 2, 3, 4].flatMap(w => weekDays(w, 6)) : view === 'last' ? weekDays(1, 6) : weekDays(0, todayIdx)
    const models: Record<string, number> = {}
    let inAll = 0
    let crAll = 0
    for (const u of scope) {
      if (!u) continue
      for (const [k, v] of Object.entries(u.m ?? {})) models[k] = (models[k] ?? 0) + v
      inAll += u.in + u.cw + u.cr
      crAll += u.cr
    }
    const modelParts = MODEL_ORDER.filter(k => (models[k] ?? 0) > 0).map(k => ({ label: k, v: models[k]!, color: MODEL_COLOR[k]! }))
    const modelSum = modelParts.reduce((a, p) => a + p.v, 0)
    const hitRate = inAll > 0 ? Math.round((100 * crAll) / inAll) : undefined

    const seg = (v: WeekView, label: string) => (
      <Button key={`w-${v}`} plain onPress={() => update($, week, () => v)}>
        <Text size="caption" weight={view === v ? 'semibold' : 'regular'} color={view === v ? undefined : 'inactive'} underline={view === v}>
          {label}
        </Text>
      </Button>
    )

    let headline: string
    let sub: string | undefined
    if (view === 'this') {
      headline = fmt(thisSum)
      sub = delta !== undefined ? `이번 주 · 지난주 같은 기간보다 ${delta >= 0 ? '+' : ''}${delta}%` : '이번 주'
    } else if (view === 'last') {
      headline = fmt(sumOf(weekDays(1, 6)))
      sub = '지난주 합계'
    } else {
      headline = fmt(WEEKDAYS.reduce((a, _, i) => a + avgOf(i), 0) / 7)
      sub = '지난 4주 하루 평균'
    }
    const maxBar = Math.max(...bars.map(x => x.parts.reduce((a, p) => a + p.v, 0)), 1)

    const weekCard = card(
      'week',
      '요일별 사용량',
      <Box flexDirection="row" gap="sm">
        {seg('this', '이번 주')}
        {seg('last', '지난주')}
        {seg('avg', '4주 평균')}
      </Box>,
      !hasHistory ? (
        <Text size="caption" color="inactive">
          {sc.busy ? `대화 기록을 읽는 중이에요 (${sc.done}/${sc.files})` : '대화 기록을 찾는 중이에요.'}
        </Text>
      ) : (
        <Box flexDirection="column" gap="sm">
          <Box flexDirection="row" alignItems="flex-end" gap="sm">
            <Text size="title" weight="semibold" tabular>
              {headline}
            </Text>
            <Text size="footnote" color={delta !== undefined && view === 'this' && delta > 30 ? 'warning' : 'inactive'}>
              {sub}
            </Text>
          </Box>
          {isGui ? (
            <Box flexDirection="column" gap="xs">
              {svg(barsSvg(bars, 88), `${view === 'avg' ? '4주 요일 평균' : view === 'last' ? '지난주' : '이번 주'} 요일별 토큰`, 88, true)}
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
          {modelParts.length > 0 && (
            <Box flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between">
                <Text size="caption" weight="medium">
                  모델별 비중
                </Text>
                {hitRate !== undefined && (
                  <Text size="caption" color="inactive" tabular>
                    캐시 적중 {hitRate}%
                  </Text>
                )}
              </Box>
              {isGui && svg(shareSvg(modelParts), `모델별 비중: ${modelParts.map(p => `${p.label} ${Math.round((100 * p.v) / modelSum)}%`).join(', ')}`, 10, true)}
              <Box flexDirection="row" gap="md" flexWrap="wrap">
                {modelParts.map(p => (
                  <Box key={`mp-${p.label}`} flexDirection="row" gap="xs" alignItems="center">
                    <Text color={p.color}>●</Text>
                    <Text size="caption">{p.label}</Text>
                    <Text size="caption" color="inactive" tabular>
                      {Math.round((100 * p.v) / modelSum)}% · {fmt(p.v)}
                    </Text>
                  </Box>
                ))}
              </Box>
            </Box>
          )}
          <Text size="caption" color="inactive" wrap="wrap">
            {view === 'avg' ? '지난 4주 같은 요일의 평균' : '진한 부분은 새 입력·출력, 옅은 부분은 캐시 읽기, 점선은 그 전 주'} · 이 PC의 모든 Claude Code 세션 기준
            {sc.busy ? ` · 기록 읽는 중 ${sc.done}/${sc.files}` : ''}
          </Text>
        </Box>
      ),
      hasHistory ? (
        <Text size="caption" color="inactive" tabular>
          이번 주 {fmt(thisSum)}
          {delta !== undefined ? ` · 지난주 대비 ${delta >= 0 ? '+' : ''}${delta}%` : ''}
        </Text>
      ) : undefined,
    )

    // ── 4. 이번 세션 ──
    const recent = tlist.slice(-24)
    const sumIn = tlist.reduce((a, t) => a + t.input, 0)
    const sumCache = tlist.reduce((a, t) => a + t.cache, 0)
    const sumOut = tlist.reduce((a, t) => a + t.output, 0)
    const firstNo = tlist.length - recent.length + 1
    const peak = recent.reduce((m, t) => Math.max(m, t.input + t.cache + t.output), 0)
    const model = modelLabel(ev.model)
    const sessionRight = [model, `${tlist.length}턴`, s?.costUsd !== undefined ? `$${s.costUsd.toFixed(2)}` : undefined].filter(Boolean).join(' · ')
    const sessionCard =
      tlist.length > 0 &&
      card(
        'session',
        '이번 세션',
        sessionRight,
        <Box flexDirection="column" gap="xs">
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
            {s?.costUsd !== undefined ? ` · API 환산 $${s.costUsd.toFixed(2)}` : ''}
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
        <Text size="caption" color="inactive" tabular>
          {fmt(sumIn + sumCache + sumOut)} 토큰
        </Text>,
      )

    // 진행 중인 작업이 있으면 맨 위, 끝났으면 한도 아래
    const isPlanActive = steps.some(p => p.status !== 'completed')
    return (
      <Box flexDirection="column" gap="md">
        {isPlanActive && planCard}
        {limitsCard}
        {!isPlanActive && planCard}
        {weekCard}
        {sessionCard}
      </Box>
    )
  })
}
