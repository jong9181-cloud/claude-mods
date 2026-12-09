import type { AgentInfo } from 'claude-code'

import type { AgentGone, AgentRow, AgentState, BgTask, DoneStep } from '../types'
import { costOf, family } from './util'

// 하위 에이전트와 백그라운드 작업 정리. 상태 값은 register.tsx가 쥐고, 여기서는 계산만 한다.

const STATE: Record<string, AgentState> = {
  pending: 'run',
  running: 'run',
  waiting: 'wait',
  idle: 'wait',
  completed: 'done',
  failed: 'fail',
  killed: 'stop',
}

/** 끝난 에이전트는 최근 이만큼만 남긴다. */
const KEEP_DONE = 12

export const isLive = (r: AgentRow): boolean => r.state === 'run' || r.state === 'wait'

/** 자주 다시 읽어야 할 만큼 일하는 중인지: 메시지를 기다리며 쉬는 팀원은 빼고 센다. */
export const isBusy = (r: AgentRow): boolean => r.state === 'run' || (r.state === 'wait' && r.type !== 'teammate')

/** 워크플로 실행 id와 그 안에서 몇 번째 agent()인지 */
export type WfTag = { run: string; idx: number }

/** 한 일 한 줄을 가리키는 키(끝난 시각 + 내용) */
export const doneKey = (d: DoneStep): string => `${d.at}|${d.content}`

/** agent.report의 끝난 방식 → 화면 상태 */
export function reportState(status: string): AgentState {
  return status === 'failed' ? 'fail' : status === 'stopped' ? 'stop' : 'done'
}

function firstLine(s: string | undefined): string | undefined {
  const l = s?.split('\n').find(x => x.trim())?.trim()
  return l ? (l.length > 160 ? `${l.slice(0, 159)}…` : l) : undefined
}

/**
 * 모델별 비용: 요청 기록(모델마다 한 묶음)을 모델 가격으로 어림한 비율대로 엔진이 매긴 비용을 나눈다.
 * 엔진 비용이 없으면 어림값을 그대로 쓴다.
 */
function byModel(a: AgentInfo): { mc?: Record<string, number>; est: number } {
  const mc: Record<string, number> = {}
  let est = 0
  for (const u of a.usage ?? []) {
    const fam = family(u.model) ?? '기타'
    const tok = {
      input: u.input_tokens ?? 0,
      cacheWrite5m: u.cache_creation_input_tokens ?? 0,
      cacheWrite1h: 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      output: u.output_tokens ?? 0,
    }
    // 가격을 모르는 모델은 Sonnet 가격으로 어림한다: 0으로 두면 그 몫이 다른 모델에 얹힌다.
    const c = costOf(u.model, tok) || costOf('claude-sonnet-5-5', tok)
    mc[fam] = (mc[fam] ?? 0) + c
    est += c
  }
  if (est <= 0) {
    // 가격을 모르는 모델뿐이면 엔진 비용을 지금 모델 계열에 몬다.
    const fam = family(a.model)
    return a.cost?.usd && fam ? { mc: { [fam]: a.cost.usd }, est: 0 } : { est: 0 }
  }
  const scale = a.cost?.usd !== undefined ? a.cost.usd / est : 1
  for (const k of Object.keys(mc)) mc[k] = mc[k]! * scale
  return { mc, est }
}

function rowOf(a: AgentInfo, prev: AgentRow | undefined, now: number, wf: WfTag | undefined): AgentRow {
  const tokens = (a.usage ?? []).reduce(
    (n, u) => n + (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0),
    0,
  )
  const split = byModel(a)
  const desc = firstLine(a.description) ?? a.name ?? a.type
  const label = firstLine(a.label)
  // 끝난 상태는 그대로 둔다(agent.report가 더 정확하다). 다만 끝나고 5초가 지나서도 엔진이
  // 실행 중이라고 하면 다시 시작된(재개된) 것으로 본다. 5초 안쪽은 목록이 늦게 따라온 것이다.
  const listed = STATE[a.status] ?? 'run'
  const isResumed = prev !== undefined && !isLive(prev) && (listed === 'run' || listed === 'wait') && now - (prev.end ?? now) > 5_000
  const isPrevFinal = prev !== undefined && !isLive(prev) && !isResumed
  const state = isPrevFinal ? prev.state : listed
  const isFinal = state !== 'run' && state !== 'wait'
  return {
    id: a.id,
    type: a.type,
    desc,
    label: label && label !== desc ? label : undefined,
    state,
    start: a.startTime,
    end: isFinal ? (prev?.end ?? now) : undefined,
    model: a.model ?? prev?.model,
    tokens: Math.max(tokens, prev?.tokens ?? 0),
    usd: a.cost?.usd ?? (split.est > 0 ? split.est : prev?.usd),
    mc: split.mc ?? prev?.mc,
    parent: a.parentId,
    wf: wf?.run ?? prev?.wf,
    wfIdx: wf?.idx ?? prev?.wfIdx,
  }
}

/** 끝난 에이전트를 이 시간이 지나면 '최근 끝난' 목록에서 숨긴다(합계에는 남는다). */
export const RECENT_MS = 30 * 60_000

export const NO_GONE: AgentGone = { n: 0, tokens: 0, usd: 0, mc: {}, ids: [] }

/** 끝난 에이전트들을 치운 합계에 더한다. */
export function addGone(g: AgentGone, rows: AgentRow[]): AgentGone {
  if (rows.length === 0) return g
  const mc = { ...g.mc }
  for (const r of rows) for (const [k, v] of Object.entries(r.mc ?? {})) mc[k] = (mc[k] ?? 0) + v
  return {
    n: g.n + rows.length,
    tokens: g.tokens + rows.reduce((a, r) => a + r.tokens, 0),
    usd: g.usd + rows.reduce((a, r) => a + (r.usd ?? 0), 0),
    mc,
    ids: [...g.ids, ...rows.map(r => r.id)].slice(-2000),
  }
}

/**
 * 엔진의 에이전트 목록을 지난 기록에 합친다. 목록에서 빠진 실행 중 에이전트는 끝난 것으로 본다.
 * 치운 에이전트(gone)는 엔진 목록에 남아 있어도 다시 넣지 않는다. 끝난 것이 너무 많으면 오래된 것을
 * dropped로 돌려준다(부르는 쪽이 합계에 더한다).
 */
export function mergeAgents(
  prev: AgentRow[],
  list: AgentInfo[],
  now: number,
  wf: Record<string, WfTag> = {},
  gone: string[] = [],
): { rows: AgentRow[]; dropped: AgentRow[] } {
  const byId = new Map(prev.map(r => [r.id, r]))
  const skip = new Set(gone)
  const seen = new Set<string>()
  const out: AgentRow[] = []
  for (const a of list) {
    if (skip.has(a.id)) continue
    seen.add(a.id)
    out.push(rowOf(a, byId.get(a.id), now, wf[a.id]))
  }
  for (const r of prev) {
    if (seen.has(r.id)) continue
    out.push(isLive(r) ? { ...r, state: 'done', end: now } : r)
  }
  out.sort((a, b) => a.start - b.start)
  const finished = out.filter(r => !isLive(r))
  const dropped = finished.slice(0, Math.max(0, finished.length - KEEP_DONE))
  const drop = new Set(dropped.map(r => r.id))
  return { rows: out.filter(r => !drop.has(r.id)), dropped }
}

/** 턴이 끝날 때 엔진이 알려 준 백그라운드 작업 중 에이전트가 아닌 것(셸·모니터·워크플로 등) */
export function bgOf(tasks: unknown): BgTask[] {
  if (!Array.isArray(tasks)) return []
  const out: BgTask[] = []
  for (const t of tasks as { id?: unknown; type?: unknown; description?: unknown; command?: unknown; name?: unknown; tool?: unknown }[]) {
    const type = typeof t?.type === 'string' ? t.type : 'task'
    if (type === 'subagent') continue
    const pick = [t.command, t.name, t.description, t.tool].find(v => typeof v === 'string' && v.trim()) as string | undefined
    out.push({ id: String(t.id ?? out.length), type, desc: firstLine(pick) ?? type })
  }
  return out.slice(0, 20)
}

export const BG_NAME: Record<string, string> = { shell: '셸', monitor: '모니터', workflow: '워크플로', 'MCP task': 'MCP 작업' }

/** 경과 시간: 1분 안쪽은 초까지 */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}초`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}분 ${s % 60}초`
  return `${Math.floor(m / 60)}시간 ${m % 60}분`
}

/**
 * 실행 중인 에이전트를 부모 아래로 들여 쓴 순서로 편다. depth는 부모에서 몇 단계 아래인지.
 * 부모가 목록에 없으면(이미 지워졌거나 메인이 띄움) 맨 위 단계로 본다.
 */
export function treeOf(rows: AgentRow[]): { row: AgentRow; depth: number }[] {
  const ids = new Set(rows.map(r => r.id))
  const kids = new Map<string, AgentRow[]>()
  const roots: AgentRow[] = []
  for (const r of rows) {
    if (r.parent && ids.has(r.parent) && r.parent !== r.id) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r])
    else roots.push(r)
  }
  const out: { row: AgentRow; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (r: AgentRow, depth: number) => {
    if (seen.has(r.id)) return
    seen.add(r.id)
    out.push({ row: r, depth })
    for (const k of kids.get(r.id) ?? []) walk(k, depth + 1)
  }
  for (const r of roots) walk(r, 0)
  for (const r of rows) walk(r, 0) // 고리처럼 얽힌 것도 빠뜨리지 않는다
  return out
}

/** 에이전트들의 모델별 비용 합계 */
export function modelTotals(rows: AgentRow[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rows) for (const [k, v] of Object.entries(r.mc ?? {})) out[k] = (out[k] ?? 0) + v
  return out
}
