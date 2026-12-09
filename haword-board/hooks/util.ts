import type { DayUse } from '../types'

// 세션을 넘어 남기는 값($.store 키)
export const STORE = {
  hist: 'hist-4',
  oldHist: ['hist-1', 'hist-2', 'hist-3'],
  burn: 'burn-1',
  // 잠금 키는 hist 키와 함께 바꾼다: 예전 버전이 다른 세션에서 열려 있어도 새 버전의 읽기를 막지 않게.
  lock: 'scan-lock-4',
  hud: 'hud-1',
  metric: 'metric-1',
  share: 'share-1',
  shareBy: 'shareby-1',
  tz: 'tz-1',
  upd: 'upd-1',
} as const

export const PANE = 'haword-board'
export const PLAN_PANE = 'haword-board-plan'
export const DAY_MS = 86_400_000
export const HOUR_MS = 3_600_000
export const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일']
export const LIMIT_NAME: Record<string, string> = { five_hour: '5시간', seven_day: '7일', spend_limit: '사용 한도' }
export const LIMIT_ORDER = ['seven_day', 'five_hour', 'spend_limit']

// 색
export const C_ACCENT = '#7F77DD'
export const C_TODAY = '#D97757'
export const C_CACHE = '#8A8880'
export const C_GHOST = '#888780'
export const C_DONE = '#1D9E75'
export const LEVEL_TEXT = { ok: undefined, warn: 'warning', danger: 'error' } as const
export const LEVEL_HEX = { ok: '#7F77DD', warn: '#E0A33B', danger: '#E5534B' } as const
export const MODEL_COLOR: Record<string, string> = { Fable: '#D4537E', Opus: '#7F77DD', Sonnet: '#1D9E75', Haiku: '#E0A33B', 기타: '#888780' }

/** 프로젝트 비중 색: 많이 쓴 순서대로, 마지막은 나머지 */
export const PROJ_COLORS = ['#378ADD', '#D85A30', '#639922', '#BA7517', '#993556']
export const PROJ_REST = '#888780'

/** 프로젝트 키의 보이는 이름. 폴더 없는 세션은 '임시 · 세션 제목'(제목이 없으면 처음 쓴 날) */
export function projLabel(key: string, names: Record<string, string>, firstDay?: string): string {
  if (key.startsWith('s:')) {
    const t = names[`t:${key.slice(2)}`]
    return t ? `임시 · ${t}` : `임시 세션${firstDay ? ` · ${firstDay.slice(5).replace('-', '/')}` : ''}`
  }
  return names[key] ?? key.slice(key.lastIndexOf('/') + 1)
}
export const MODEL_ORDER = ['Fable', 'Opus', 'Sonnet', 'Haiku', '기타']

export type Level = 'ok' | 'warn' | 'danger'

// ── 숫자·날짜 ──────────────────────────────────────────

export function fmt(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return `${Math.round(n)}`
}

/** $0.42 / $12.3 / $1,234 */
export function usd(n: number): string {
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`
  if (n >= 100) return `$${Math.round(n)}`
  if (n >= 10) return `$${n.toFixed(1)}`
  return `$${n.toFixed(2)}`
}

// ── 시간대 ──────────────────────────────────────────────
// 기본은 이 컴퓨터 시계. 클라우드 컴퓨터는 보통 UTC라서 '/board tz +9'처럼 정할 수 있다.
const TZ: { min: number | null } = { min: null }

/** 정한 시간대(UTC와의 차이, 분). null이면 이 컴퓨터 시계를 따른다. */
export function setTzOffset(min: number | null): void {
  TZ.min = min
}
export function isTzSet(): boolean {
  return TZ.min !== null
}
/** 지금 쓰는 시간대의 UTC 차이(분, 동쪽이 +) */
export function tzOffsetMin(ms: number): number {
  return TZ.min ?? -new Date(ms).getTimezoneOffset()
}
/** 이 컴퓨터 시계의 UTC 차이(분) */
export function machineTzMin(ms: number): number {
  return -new Date(ms).getTimezoneOffset()
}
/** '+9', '-5', '+5:30', 'UTC+9' → 분. 'auto'·'off'는 null(컴퓨터 시계), 못 읽으면 undefined */
export function parseTz(s: string): number | null | undefined {
  const t = s.trim().toLowerCase()
  if (t === 'auto' || t === 'off' || t === 'reset') return null
  const m = /^(?:utc|gmt)?\s*([+-]?)(\d{1,2})(?::?(\d{2}))?$/.exec(t)
  if (!m) return undefined
  const min = Number(m[2]) * 60 + Number(m[3] ?? 0)
  if (min > 14 * 60) return undefined
  return m[1] === '-' ? -min : min
}
/** 분 → 'UTC+9', 'UTC+5:30', 'UTC' */
export function tzLabel(min: number): string {
  if (min === 0) return 'UTC'
  const a = Math.abs(min)
  return `UTC${min < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${`${a % 60}`.padStart(2, '0')}` : ''}`
}
const shifted = (ms: number) => new Date(ms + tzOffsetMin(ms) * 60_000)

export function localDay(ms: number): string {
  return shifted(ms).toISOString().slice(0, 10)
}

/** 월요일을 0으로 센 요일 */
export function weekdayIndex(ms: number): number {
  return (shifted(ms).getUTCDay() + 6) % 7
}

export function hhmm(ms: number): string {
  const d = shifted(ms)
  return `${`${d.getUTCHours()}`.padStart(2, '0')}:${`${d.getUTCMinutes()}`.padStart(2, '0')}`
}

/** 오늘 15:20 / 내일 03:10 / 목 03:10 */
export function whenText(ms: number, now: number): string {
  const days = Math.round((Date.parse(localDay(ms)) - Date.parse(localDay(now))) / DAY_MS)
  const prefix = days === 0 ? '오늘' : days === 1 ? '내일' : WEEKDAYS[weekdayIndex(ms)]
  return `${prefix} ${hhmm(ms)}`
}

/** 2일 5시간 / 3시간 12분 / 12분 */
export function spanText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (d > 0) return `${d}일 ${h}시간`
  if (h > 0) return `${h}시간 ${m % 60}분`
  return `${m}분`
}

export function level(pct: number): Level {
  return pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'
}

export const total = (u: DayUse | undefined) => (u ? u.in + u.cw + u.cr + u.out : 0)
export const fresh = (u: DayUse | undefined) => (u ? u.in + u.cw + u.out : 0)

// ── 터미널 칸 수 ───────────────────────────────────────
// 한글·한자·전각 문자와 그림 문자는 터미널에서 2칸을 차지한다.

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    cp === 0x26a0 // ⚠: 그림 문자로 2칸 그리는 터미널이 많다
  )
}

export function cellWidth(s: string): number {
  let w = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0xfe0f || (cp >= 0x300 && cp <= 0x36f)) continue
    w += isWide(cp) ? 2 : 1
  }
  return w
}

// ── 모델 ───────────────────────────────────────────────

/** claude-opus-5-5 → Opus 5.5 */
export function modelLabel(id: string | undefined): string | undefined {
  if (!id) return undefined
  const m = /(fable|mythos|opus|sonnet|haiku)[-\s]?(\d+)?(?:[-.](\d{1,2})(?!\d))?/i.exec(id)
  if (!m) return id
  const fam = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase()
  return m[2] ? `${fam} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : fam
}

/** 모델 계열. Mythos는 같은 등급인 Fable로 센다. */
export function family(id: string | undefined): string | undefined {
  if (!id || id.startsWith('<')) return undefined
  const m = /(fable|mythos|opus|sonnet|haiku)/i.exec(id)
  if (!m) return '기타'
  const f = m[1]!.toLowerCase()
  return f === 'mythos' ? 'Fable' : f.charAt(0).toUpperCase() + f.slice(1)
}

// ── API 가격 환산 ──────────────────────────────────────
// 100만 토큰당 달러: 입력, 출력, 캐시 읽기. 캐시 쓰기는 5분 보관 1.25배, 1시간 보관 2배.
// 구독 한도가 정확히 이 비율로 깎인다는 보장은 없어서 화면에는 "API 환산"이라고만 적는다.

type Price = { i: number; o: number; r: number }
const PRICES: Record<string, Price> = {
  'fable-5-2': { i: 8, o: 40, r: 0.2 },
  'fable-5-1': { i: 10, o: 50, r: 0.25 },
  'fable-5': { i: 10, o: 50, r: 1 },
  'opus-5-5': { i: 4, o: 20, r: 0.2 },
  'opus-5': { i: 5, o: 25, r: 0.5 },
  'opus-4-8': { i: 5, o: 25, r: 0.5 },
  'opus-4-7': { i: 5, o: 25, r: 0.5 },
  'opus-4-6': { i: 5, o: 25, r: 0.5 },
  'opus-4-5': { i: 5, o: 25, r: 0.5 },
  'opus-4-1': { i: 15, o: 75, r: 1.5 },
  'opus-4': { i: 15, o: 75, r: 1.5 },
  'sonnet-5-5': { i: 2, o: 10, r: 0.1 },
  'sonnet-5': { i: 2, o: 10, r: 0.2 },
  'sonnet-4-6': { i: 3, o: 15, r: 0.3 },
  'sonnet-4-5': { i: 3, o: 15, r: 0.3 },
  'sonnet-4': { i: 3, o: 15, r: 0.3 },
  'haiku-5-5': { i: 0.1, o: 0.5, r: 0.01 },
  'haiku-4-5': { i: 1, o: 5, r: 0.1 },
  'haiku-3-5': { i: 0.8, o: 4, r: 0.08 },
}
const FAMILY_PRICE: Record<string, string> = { fable: 'fable-5-2', mythos: 'fable-5-2', opus: 'opus-5-5', sonnet: 'sonnet-5-5', haiku: 'haiku-5-5' }

export function priceOf(model: string | undefined): Price | undefined {
  if (!model) return undefined
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(model)
  if (!m) return undefined
  const fam = m[1]!.toLowerCase() === 'mythos' ? 'fable' : m[1]!.toLowerCase()
  const key = `${fam}-${m[2]}${m[3] ? `-${m[3]}` : ''}`
  return PRICES[key] ?? PRICES[FAMILY_PRICE[fam]!]
}

export type Usage = {
  input: number
  cacheWrite5m: number
  cacheWrite1h: number
  cacheRead: number
  output: number
  isFast?: boolean
}

/** 한 응답의 API 환산 달러 */
export function costOf(model: string | undefined, u: Usage): number {
  let p = priceOf(model)
  if (!p) return 0
  const prompt = u.input + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead
  // Haiku 5.5는 프롬프트가 10만 토큰을 넘으면 5배 가격
  if (/haiku-5-5/i.test(model ?? '') && prompt > 100_000) p = { i: 0.5, o: 2.5, r: 0.05 }
  const usd = (u.input * p.i + u.cacheWrite5m * p.i * 1.25 + u.cacheWrite1h * p.i * 2 + u.cacheRead * p.r + u.output * p.o) / 1e6
  return u.isFast ? usd * 2 : usd
}
