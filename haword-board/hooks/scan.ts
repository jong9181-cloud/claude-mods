import type { EngineInterface } from 'claude-code'

import type { DayUse, ScanState } from '../types'
import { costOf, DAY_MS, family, localDay, machineTzMin, STORE, tzOffsetMin } from './util'

/** 읽은 결과를 화면 상태로 넘기는 곳(register.tsx가 채운다) */
export type ScanSink = {
  setDays: (days: Record<string, DayUse>, names: Record<string, string>) => Promise<void>
  setScan: (fn: (s: ScanState) => ScanState) => Promise<void>
}
const noSink: ScanSink = { setDays: async () => undefined, setScan: async () => undefined }

// 이 PC의 Claude Code 대화 기록(~/.claude/projects/**.jsonl)을 조금씩 읽어
// 날짜별 토큰과 API 환산 달러를 모델 계열별로 더한다. 읽은 위치를 기억해 다음엔 새로 붙은 부분만 읽는다.
//
// 여러 세션이 함께 열려 있으면 한 세션만 읽는다: $.store의 잠금(scan-lock-4)을 쥔 세션이
// 읽고 저장하고, 나머지는 저장된 결과가 바뀔 때 받아 보기만 한다. 잠금은 60초 동안 갱신이 없으면 풀린다.
// 읽은 위치는 항상 줄의 경계에 둔다: 세션이 바뀌거나 mod가 다시 불려도 반쯤 읽은 줄을 잃지 않는다.

const KEEP_DAYS = 42
const SCAN_DAYS = 35
const CHUNK = 4 * 1024 * 1024
const LOCK_TTL = 60_000
const LOCK_RENEW = 20_000
const FLUSH_EVERY = 15_000
const FOLLOW_EVERY = 20_000
const SEND_EVERY = 5_000
const KEYS_KEEP_MS = 2 * DAY_MS

/** off는 다음에 읽을 줄의 시작(바이트), isSkipping은 4 MiB보다 긴 줄을 건너뛰는 중 */
type FileMark = { off: number; keys: string[]; at: number; isSkipping?: boolean }
/** names는 프로젝트 키 → 보이는 이름(폴더 이름, 폴더 없는 세션은 세션 제목) */
/** tz는 날짜를 나눈 시간대(분). 없으면 그 컴퓨터 시계로 나눈 것 */
type Hist = { files: Record<string, FileMark>; days: Record<string, DayUse>; names?: Record<string, string>; tz?: number }

/** 저장된 기록이 지금 시간대로 날짜를 나눈 것인지(시간대를 바꾸면 처음부터 다시 읽는다) */
function isSameTz(h: Hist, now: number): boolean {
  return (h.tz ?? machineTzMin(now)) === tzOffsetMin(now)
}

/**
 * 사용량을 묶을 프로젝트 키. 작업 폴더(cwd) 기준이고, 워크트리는 원래 저장소로 묶는다.
 * 폴더 없이 연 세션(앱이 세션마다 만든 임시 폴더)은 세션마다 따로 센다: 's:<세션 id>'.
 */
export function projectKey(cwd: string | undefined, sessionId: string | undefined): string | undefined {
  if (!cwd) return undefined
  if (/scratch-workspaces[\\/]/i.test(cwd)) return sessionId ? `s:${sessionId}` : undefined
  let p = repoPath(cwd)
  if (/^[a-z]:/i.test(p)) p = p.toLowerCase()
  return p || undefined
}

/** 경로를 /로 맞추고, 워크트리면 원래 저장소 경로로 */
function repoPath(cwd: string): string {
  return cwd.replace(/\\/g, '/').replace(/\/\.claude\/worktrees\/.*$/i, '').replace(/\/+$/, '')
}

/** 폴더 경로의 마지막 이름(워크트리는 원래 저장소 이름) */
export function folderName(cwd: string): string {
  const p = repoPath(cwd)
  return p.slice(p.lastIndexOf('/') + 1) || p
}
export type Sample = { t: number; p: number }

export const mem: {
  id: string
  sink: ScanSink
  hist?: Hist
  burn?: Record<string, Sample[]>
  root?: string
  cwd?: string
  queue: { path: string; size: number }[]
  isFollowing: boolean
  plannedAt: number
  snapAt: number
  envAt: number
  lockAt: number
  followAt: number
  flushAt: number
  histVersion: number
  isDirty: boolean
  isOwner: boolean
  chain: Promise<void>
  isTickWaiting: boolean
  /** 35일보다 오래돼서 건너뛴 파일과 그때 크기: 크기가 그대로면 다시 확인하지 않는다. */
  old: Map<string, number>
  /** 화면에 아직 넘기지 않은 읽은 결과가 있는지와 마지막으로 넘긴 때(처음 읽는 동안 다시 그리기를 줄인다) */
  isUnsent: boolean
  sentAt: number
} = {
  isUnsent: false,
  sentAt: 0,
  id: '',
  sink: noSink,
  queue: [],
  old: new Map(),
  isFollowing: false,
  plannedAt: 0,
  snapAt: 0,
  envAt: 0,
  lockAt: 0,
  followAt: 0,
  flushAt: 0,
  histVersion: -1,
  isDirty: false,
  isOwner: false,
  chain: Promise.resolve(),
  isTickWaiting: false,
}

export function resetMem(cwd: string | undefined, now: number, sink: ScanSink): void {
  mem.sink = sink
  mem.id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  mem.hist = undefined
  mem.burn = undefined
  mem.root = undefined
  mem.cwd = cwd
  mem.queue = []
  mem.old = new Map()
  mem.isUnsent = false
  mem.sentAt = 0
  mem.isFollowing = false
  mem.plannedAt = 0
  mem.snapAt = 0
  mem.envAt = 0
  mem.lockAt = 0
  mem.followAt = 0
  mem.flushAt = 0
  mem.histVersion = -1
  mem.isDirty = false
  mem.isOwner = false
  mem.chain = Promise.resolve()
  mem.isTickWaiting = false
}

/** 무거운 일은 한 번에 하나씩: 앞선 일이 끝난 뒤에 이어서 돈다. */
export function exclusive(fn: () => Promise<void>): Promise<void> {
  mem.chain = mem.chain.then(fn).catch(() => undefined)
  return mem.chain
}

function isHist(v: unknown): v is Hist {
  return typeof v === 'object' && v !== null && 'files' in v && 'days' in v
}

type Versioned = { value: unknown; version: number }
async function getVersioned($: EngineInterface, key: string): Promise<Versioned> {
  return (await $.store.get(key, { isVersioned: true })) as unknown as Versioned
}

// ── 잠금 ──────────────────────────────────────────────

function loseLock(): void {
  mem.isOwner = false
  mem.queue = []
}

/** 기록을 읽을 차례인지: 잠금이 비었거나 내 것이면 잡고(갱신하고) true */
export async function claimLock($: EngineInterface, now: number): Promise<boolean> {
  // 잠금은 10초에 한 번만 확인하거나 갱신한다.
  if (now - mem.lockAt < LOCK_RENEW) return mem.isOwner
  mem.lockAt = now
  const held = await getVersioned($, STORE.lock)
  const v = held.value as { id?: unknown; at?: unknown } | undefined
  const isMine = v?.id === mem.id
  const isFree = !v || typeof v.at !== 'number' || now - v.at > LOCK_TTL
  if (!isMine && !isFree) {
    if (mem.isOwner) loseLock()
    return false
  }
  const r = (await $.store.set(STORE.lock, { id: mem.id, at: now }, { ifVersion: held.version })) as unknown as { isSet?: boolean }
  if (!r?.isSet) {
    if (mem.isOwner) loseLock()
    return false
  }
  if (!mem.isOwner) {
    // 새로 맡았으면 다른 세션이 저장한 것부터 이어 읽는다.
    mem.hist = undefined
    mem.burn = undefined
    mem.queue = []
    mem.plannedAt = 0
    mem.isFollowing = false
  }
  mem.isOwner = true
  return true
}

// ── 저장된 결과 ────────────────────────────────────────

async function loadHist($: EngineInterface): Promise<Hist> {
  if (!mem.hist) {
    const saved = await getVersioned($, STORE.hist)
    const now = Date.now()
    mem.hist = isHist(saved.value) && isSameTz(saved.value, now) ? saved.value : { files: {}, days: {}, names: {}, tz: tzOffsetMin(now) }
    mem.hist.tz = tzOffsetMin(now)
    mem.histVersion = saved.version
    await mem.sink.setDays({ ...mem.hist.days }, { ...mem.hist.names })
    // 예전 버전이 남긴 기록은 지운다(저장 공간이 모든 키 합쳐 4 MiB로 제한된다).
    for (const k of STORE.oldHist) await $.store.delete(k).catch(() => undefined)
  }
  return mem.hist
}

async function flushHist($: EngineInterface, now: number, isForced: boolean): Promise<void> {
  if (!mem.hist || !mem.isDirty) return
  if (!isForced && now - mem.flushAt < FLUSH_EVERY) return
  const r = (await $.store.set(STORE.hist, mem.hist)) as unknown as { version?: number } | undefined
  if (typeof r?.version === 'number') mem.histVersion = r.version
  mem.flushAt = now
  mem.isDirty = false
}

/** 다른 세션이 읽고 저장한 결과가 바뀌었으면 받아 온다. */
export async function follow($: EngineInterface, now: number): Promise<void> {
  if (now - mem.followAt < FOLLOW_EVERY) return
  mem.followAt = now
  const saved = await getVersioned($, STORE.hist)
  const isNew = saved.version !== mem.histVersion && isHist(saved.value) && isSameTz(saved.value, now)
  // 바뀐 게 있을 때만 화면 상태를 건드린다(괜한 다시 그리기를 줄인다).
  if (!mem.isFollowing || isNew) await mem.sink.setScan(s => ({ ...s, role: 'follow' as const, busy: false, at: now }))
  mem.isFollowing = true
  if (!isNew || !isHist(saved.value)) return
  mem.histVersion = saved.version
  await mem.sink.setDays({ ...saved.value.days }, { ...saved.value.names })
}

// ── 읽기 ──────────────────────────────────────────────

/** st.failed는 목록을 못 읽은 폴더가 있었는지: 그럴 땐 '없어진 파일' 정리를 하지 않는다(처음부터 다시 세게 된다). */
async function listJsonl(
  $: EngineInterface,
  dir: string,
  sep: string,
  depth: number,
  st: { failed: boolean },
): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = []
  const entries = await $.fs.list(dir).catch(() => {
    st.failed = true
    return []
  })
  for (const en of entries) {
    const p = `${dir}${sep}${en.name}`
    if (en.kind === 'file' && en.name.endsWith('.jsonl')) out.push({ path: p, size: en.size })
    else if (en.kind === 'dir' && depth > 0) out.push(...(await listJsonl($, p, sep, depth - 1, st)))
  }
  return out
}

/** 새로 쌓인 기록이 있는 파일을 찾아 줄을 세우고, 없어진 파일의 표시는 지운다. */
export async function planScan($: EngineInterface, now: number): Promise<void> {
  const hist = await loadHist($)
  mem.plannedAt = now
  if (!mem.root) {
    const info = await $.session.info().catch(() => undefined)
    const t = info?.transcriptPath
    if (!t) {
      // 기록을 남기지 않는 세션(일부 원격·클라우드 환경): 읽을 게 없다고 화면에 알린다.
      await mem.sink.setScan(() => ({ busy: false, files: 0, done: 0, role: 'scan' as const, at: now }))
      return
    }
    mem.root = t.replace(/[\\/][^\\/]*$/, '').replace(/[\\/][^\\/]*$/, '')
  }
  const sep = mem.root.includes('\\') ? '\\' : '/'
  const st = { failed: false }
  const all = await listJsonl($, mem.root, sep, 3, st)
  const since = now - SCAN_DAYS * DAY_MS
  const seen = new Set<string>()
  const queue: { path: string; size: number }[] = []
  for (const f of all) {
    seen.add(f.path)
    const mark = hist.files[f.path]
    if (mark && mark.off >= f.size) {
      // 다 읽고 이틀 넘게 그대로인 파일은 중복 확인용 키가 더는 필요 없다.
      if (mark.keys.length > 0 && now - (mark.at ?? 0) > KEYS_KEEP_MS) {
        mark.keys = []
        mem.isDirty = true
      }
      continue
    }
    if (!mark) {
      if (mem.old.get(f.path) === f.size) continue
      const st = await $.fs.stat(f.path).catch(() => undefined)
      if (!st || st.mtimeMs < since) {
        if (st) mem.old.set(f.path, f.size)
        continue
      }
      mem.old.delete(f.path)
    }
    queue.push(f)
  }
  for (const p of st.failed ? [] : Object.keys(hist.files)) {
    if (!seen.has(p)) {
      delete hist.files[p]
      mem.isDirty = true
    }
  }
  mem.queue = queue
  await mem.sink.setScan(() => ({ busy: queue.length > 0, files: queue.length, done: 0, role: 'scan' as const, at: now }))
  await flushHist($, now, queue.length === 0)
}

type Line = {
  type?: string
  timestamp?: string
  requestId?: string
  cwd?: string
  sessionId?: string
  customTitle?: string
  message?: { id?: string; model?: string; usage?: Record<string, unknown> }
}

function addLine(hist: Hist, mark: FileMark, line: string, since: string): void {
  // 세션 제목 줄(짧다): 폴더 없는 세션의 이름으로 쓴다. 제목은 바뀔 수 있어 마지막 것을 쓴다.
  if (line.length < 2048 && line.indexOf('"custom-title"') >= 0) {
    try {
      const t = JSON.parse(line) as Line
      if (t.type === 'custom-title' && typeof t.customTitle === 'string' && t.customTitle.trim() && t.sessionId) {
        hist.names = { ...hist.names, [`t:${t.sessionId}`]: t.customTitle.trim().slice(0, 80) }
      }
    } catch {
      // 깨진 줄은 건너뛴다
    }
    return
  }
  if (line.indexOf('"usage"') < 0 || line.indexOf('"assistant"') < 0) return
  let d: Line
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
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const input = num(u.input_tokens)
  const cw = num(u.cache_creation_input_tokens)
  const cr = num(u.cache_read_input_tokens)
  const out = num(u.output_tokens)
  const split = (u.cache_creation ?? {}) as Record<string, unknown>
  const cw1h = Math.min(cw, num(split.ephemeral_1h_input_tokens))
  const model = d.message?.model
  const usd = costOf(model, { input, cacheWrite5m: cw - cw1h, cacheWrite1h: cw1h, cacheRead: cr, output: out, isFast: u.speed === 'fast' })
  const cur = hist.days[day] ?? { in: 0, cw: 0, cr: 0, out: 0, m: {}, c: 0, mc: {} }
  const fam = family(model)
  const m = { ...cur.m }
  const mc = { ...cur.mc }
  if (fam) {
    m[fam] = (m[fam] ?? 0) + input + cw + cr + out
    mc[fam] = (mc[fam] ?? 0) + usd
  }
  // 프로젝트별: 작업 폴더 기준(폴더 없는 세션은 세션마다)
  const pk = projectKey(d.cwd, d.sessionId)
  let p = cur.p
  let pt = cur.pt
  if (pk) {
    p = { ...p, [pk]: (p?.[pk] ?? 0) + usd }
    pt = { ...pt, [pk]: (pt?.[pk] ?? 0) + input + cw + cr + out }
    if (!pk.startsWith('s:') && !hist.names?.[pk]) hist.names = { ...hist.names, [pk]: folderName(d.cwd!) }
  }
  hist.days[day] = { in: cur.in + input, cw: cur.cw + cw, cr: cur.cr + cr, out: cur.out + out, m, c: cur.c + usd, mc, p, pt }
}

/** 남은 날짜에 더는 나오지 않는 프로젝트의 이름은 지운다(세션 제목은 그 세션이 남아 있는 동안 둔다). */
function pruneNames(hist: Hist): void {
  if (!hist.names) return
  const live = new Set<string>()
  for (const u of Object.values(hist.days)) for (const k of Object.keys(u.p ?? {})) live.add(k.startsWith('s:') ? `t:${k.slice(2)}` : k)
  for (const k of Object.keys(hist.names)) if (!live.has(k)) delete hist.names[k]
}

/** 문자열의 UTF-8 바이트 수 */
function utf8Bytes(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4
      i += 1
    } else n += 3
  }
  return n
}

const B64 = new Int16Array(128).fill(-1)
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => (B64[c.charCodeAt(0)] = i))

/** base64로 받은 바이트에서 첫 줄바꿈(0x0A)의 바이트 위치, 없으면 -1 */
export function newlineAt(b64: string): number {
  let pos = 0
  for (let i = 0; i + 3 < b64.length; i += 4) {
    const a = B64[b64.charCodeAt(i)]!
    const b = B64[b64.charCodeAt(i + 1)]!
    const c = b64[i + 2] === '=' ? -1 : B64[b64.charCodeAt(i + 2)]!
    const d = b64[i + 3] === '=' ? -1 : B64[b64.charCodeAt(i + 3)]!
    const n = (a << 18) | (b << 12) | (Math.max(c, 0) << 6) | Math.max(d, 0)
    if (((n >> 16) & 255) === 10) return pos
    if (c >= 0 && ((n >> 8) & 255) === 10) return pos + 1
    if (d >= 0 && (n & 255) === 10) return pos + 2
    pos += c < 0 ? 1 : d < 0 ? 2 : 3
  }
  return -1
}

/** 줄 선 파일을 최대 chunks조각(조각당 4 MiB)만큼 읽는다. */
export async function scanStep($: EngineInterface, chunks: number, now: number): Promise<void> {
  const hist = await loadHist($)
  const since = localDay(now - KEEP_DAYS * DAY_MS)
  let left = chunks
  let touched = false
  while (left > 0 && mem.queue.length > 0) {
    const f = mem.queue[0]!
    const mark = hist.files[f.path] ?? { off: 0, keys: [], at: now }
    if (mark.off > f.size) mark.off = f.size
    const len = Math.min(CHUNK, f.size - mark.off)
    let isWaiting = false
    if (len > 0 && mark.isSkipping) {
      // 4 MiB보다 긴 줄(이미지가 든 도구 결과 등)의 나머지: 다음 줄바꿈까지 버린다. 사용량 줄은 짧다.
      // 글자 중간에서 잘릴 수 있어 바이트로 읽고 줄바꿈 바이트의 자리를 센다.
      const raw = await $.fs.read(f.path, { as: 'bytes', offset: mark.off, length: len }).catch(() => undefined)
      const nl = raw ? newlineAt(raw.base64) : -1
      if (!raw) isWaiting = true // 읽기 실패: 자리를 옮기지 않고 다음에 다시
      else if (nl >= 0) {
        mark.off += nl + 1
        mark.isSkipping = undefined
      } else if (len === CHUNK) mark.off += len
      else isWaiting = true
      mark.at = now
      touched = true
    } else if (len > 0) {
      // 읽기는 항상 줄의 시작에서 하고, 마지막 줄바꿈까지만 센다(그 뒤는 잘렸거나 아직 쓰는 중).
      const text = await $.fs.read(f.path, { offset: mark.off, length: len }).catch(() => undefined)
      const last = text === undefined ? -1 : text.lastIndexOf('\n')
      if (text === undefined) isWaiting = true // 읽기 실패: 4 MiB를 건너뛰지 않고 다음에 다시
      else if (last >= 0) {
        for (const line of text.slice(0, last).split('\n')) addLine(hist, mark, line, since)
        mark.off += utf8Bytes(text.slice(0, last + 1))
      } else if (len === CHUNK) {
        // 줄 하나가 4 MiB를 넘는다: 건너뛰기 시작
        mark.off += len
        mark.isSkipping = true
      } else isWaiting = true // 아직 쓰는 중인 마지막 줄: 다 쓰이면 읽는다
      mark.at = now
      touched = true
    }
    hist.files[f.path] = mark
    if (mark.off >= f.size || isWaiting) {
      mem.queue.shift()
      await mem.sink.setScan(s => ({ ...s, done: s.done + 1, busy: mem.queue.length > 0 }))
    }
    left -= 1
  }
  if (touched) {
    for (const day of Object.keys(hist.days)) if (day < since) delete hist.days[day]
    if (mem.queue.length === 0) pruneNames(hist)
    mem.isDirty = true
    mem.isUnsent = true
  }
  // 화면에는 다 읽었을 때, 또는 읽는 동안 5초에 한 번만 넘긴다(조각마다 패널 전체를 다시 그리지 않게).
  if (mem.isUnsent && (mem.queue.length === 0 || now - mem.sentAt >= SEND_EVERY)) {
    mem.isUnsent = false
    mem.sentAt = now
    await mem.sink.setDays({ ...hist.days }, { ...hist.names })
  }
  await flushHist($, now, mem.queue.length === 0)
}
