import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Activity, AgentGone, AgentRow, BgSnap, DayUse, DoneStep, Env, Forecast, Metric, PlanItem, PlanStatus, ScanState, ShareBy, TurnSum, ShareView, Snapshot, TurnTok, WeekView } from '../types'
import { addGone, bgOf, doneKey, isBusy, isLive, mergeAgents, NO_GONE, reportState, type WfTag } from './agents'
import { renderHud } from './hud'
import { readEnv, readLimits } from './limits'
import { renderMainPane, renderPlanPane, type PaneActions, type PlanActions } from './pane'
import { claimLock, exclusive, follow, mem, planScan, projectKey, resetMem, scanStep, type ScanSink } from './scan'
import { AUTO_EVERY, fetchLatest, isDevRoot, judge, runUpdate, UPD_IDLE, type Upd } from './update'
import { isTzSet, PANE, PLAN_PANE, parseTz, setTzOffset, STORE, tzLabel, tzOffsetMin } from './util'

// 화면이 읽는 값. 세션 동안 유지되고, 바뀌면 읽는 화면만 다시 그린다.
// (상태 값은 이 파일에서만 읽고 쓴다: 다른 파일은 값을 받아 그리거나 계산만 한다.)
const plan = atom({ plugin: 'haword-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const doneLog = atom({ plugin: 'haword-board', key: 'doneLog' } as const, [] as DoneStep[], { shape: 'done-1' })
const turns = atom({ plugin: 'haword-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-2' })
// 턴 막대는 최근 60턴만 두고, 턴 수와 토큰 합계는 여기에 따로 계속 더한다.
const activity = atom({ plugin: 'haword-board', key: 'activity' } as const, { isWorking: false, since: 0, steps: [] } as Activity, { shape: 'act-1' })
const turnSum = atom({ plugin: 'haword-board', key: 'turnSum' } as const, { n: 0, input: 0, cache: 0, output: 0 } as TurnSum, { shape: 'tsum-1' })
const usage = atom({ plugin: 'haword-board', key: 'usage' } as const, {} as Record<string, DayUse>, { shape: 'usage-4' })
const scanState = atom({ plugin: 'haword-board', key: 'scanState' } as const, { busy: false, files: 0, done: 0, role: 'scan' } as ScanState, { shape: 'scan-2' })
const snap = atom({ plugin: 'haword-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-3' })
const forecast = atom({ plugin: 'haword-board', key: 'forecast' } as const, {} as Record<string, Forecast>, { shape: 'fc-2' })
const env = atom({ plugin: 'haword-board', key: 'env' } as const, {} as Env, { shape: 'env-1' })
const week = atom({ plugin: 'haword-board', key: 'week' } as const, 'this' as WeekView)
const metric = atom({ plugin: 'haword-board', key: 'metric' } as const, 'cost' as Metric)
const shareView = atom({ plugin: 'haword-board', key: 'shareView' } as const, 'bar' as ShareView)
const shareBy = atom({ plugin: 'haword-board', key: 'shareBy' } as const, 'model' as ShareBy)
const projFilter = atom({ plugin: 'haword-board', key: 'projFilter' } as const, '' as string)
const projNames = atom({ plugin: 'haword-board', key: 'projNames' } as const, {} as Record<string, string>, { shape: 'pnames-1' })
const curProj = atom({ plugin: 'haword-board', key: 'curProj' } as const, '' as string)
// 정한 시간대 표시('' = 이 컴퓨터 시계). 바뀌면 화면을 다시 그린다.
const tz = atom({ plugin: 'haword-board', key: 'tz' } as const, '' as string)
const version = atom({ plugin: 'haword-board', key: 'version' } as const, '' as string)
const oldMod = atom({ plugin: 'haword-board', key: 'oldMod' } as const, false as boolean)

const upd = atom({ plugin: 'haword-board', key: 'upd' } as const, UPD_IDLE as Upd)

/** 최신 버전을 확인한다. isAuto면 6시간 안에 확인한 결과를 다시 쓴다. */
async function checkUpdate($: EngineInterface, isAuto: boolean): Promise<void> {
  const cur = await read($, upd)
  if (cur.state === 'checking' || cur.state === 'updating' || cur.state === 'done') return
  const now = await $.clock.now()
  const saved = (await $.store.get(STORE.upd)) as { at?: number; latest?: string } | undefined
  let latest = isAuto && saved?.at !== undefined && now - saved.at < AUTO_EVERY ? saved.latest : undefined
  if (latest === undefined) {
    if (!isAuto) await update($, upd, (u): Upd => ({ ...u, state: 'checking', msg: '' }))
    latest = await fetchLatest($)
    if (latest !== undefined) await $.store.set(STORE.upd, { at: now, latest })
  }
  const r = judge(await read($, version), latest, isDevRoot($.plugin.root))
  // 자동 확인은 새 버전이 있을 때만 알린다(실패·최신은 조용히).
  await update($, upd, () => (isAuto && r.state !== 'available' && r.state !== 'dev' ? UPD_IDLE : r))
}

async function doUpdate($: EngineInterface): Promise<void> {
  const cur = await read($, upd)
  if (cur.state !== 'available') return
  await update($, upd, (u): Upd => ({ ...u, state: 'updating', msg: `v${u.latest}로 업데이트하는 중이에요…` }))
  const r = await runUpdate($, cur.latest)
  await update($, upd, () => r)
  if (r.state === 'done') $.ui.toast(r.msg)
}

// 이름을 바꾸기 전(work-board)의 업무판이 같이 켜져 있으면 패널·HUD·/board가 두 벌이 된다: 알려 준다.
let stepSeq = 0
const SILENT = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch', 'mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up'])
const fileName = (p: unknown) => (typeof p === 'string' ? (p.split(String.fromCharCode(92)).join('/').split('/').pop() ?? '') : '')
const cut = (t: string, n = 70) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
/** 도구 호출 한 번을 한 줄로: Bash는 Claude가 붙인 설명, 파일 도구는 파일 이름 */
export function stepText(e: Record<string, unknown>): string | undefined {
  const tool = typeof e.tool === 'string' ? e.tool : ''
  if (!tool || SILENT.has(tool) || tool.endsWith('__update_plan') || tool.endsWith('__wrap_up')) return undefined
  const str = (k: string) => (typeof e[k] === 'string' ? (e[k] as string).trim() : '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return cut(str('description') || str('command').split('\n')[0] || '명령 실행')
    case 'Read':
      return `읽기 ${fileName(e.file_path)}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `수정 ${fileName(e.file_path ?? e.notebook_path)}`
    case 'Write':
      return `작성 ${fileName(e.file_path)}`
    case 'Grep':
      return cut(`찾기 "${str('pattern')}"`)
    case 'Glob':
      return cut(`파일 찾기 ${str('pattern')}`)
    case 'Agent':
    case 'Task':
      return cut(`에이전트 · ${str('description') || '하위 작업'}`)
    case 'WebFetch':
      return '웹 페이지 읽기'
    case 'WebSearch':
      return cut(`웹 검색 · ${str('query')}`)
    default:
      return cut(tool.startsWith('mcp__') ? tool.split('__').slice(2).join(' ') || tool : tool)
  }
}

let tickN = 0
async function checkOldMod($: EngineInterface): Promise<void> {
  const cmds = await $.command.list().catch(() => [])
  const isOld = cmds.some(c => (c.plugin ?? '').split('@')[0] === 'work-board')
  if (isOld === (await read($, oldMod))) return
  await update($, oldMod, () => isOld)
  if (isOld) $.ui.toast('예전 업무판(work-board)이 아직 켜져 있어요. claude plugin uninstall work-board 로 지워 주세요.')
}
const hudOn = atom({ plugin: 'haword-board', key: 'hudOn' } as const, true as boolean)
const folded = atom({ plugin: 'haword-board', key: 'folded' } as const, [] as string[], { shape: 'fold-1' })
const agents = atom({ plugin: 'haword-board', key: 'agents' } as const, [] as AgentRow[], { shape: 'agents-1' })
const agentsGone = atom({ plugin: 'haword-board', key: 'agentsGone' } as const, NO_GONE as AgentGone, { shape: 'agone-1' })
const bg = atom({ plugin: 'haword-board', key: 'bg' } as const, null as BgSnap | null, { shape: 'bg-1' })
// 한 일 지우기: 고른 줄, 전체 지우기 확인 중인지, 마지막으로 지운 것(되돌리기용)
const doneSel = atom({ plugin: 'haword-board', key: 'doneSel' } as const, [] as string[], { shape: 'dsel-1' })
const doneConfirm = atom({ plugin: 'haword-board', key: 'doneConfirm' } as const, false as boolean)
const doneUndo = atom({ plugin: 'haword-board', key: 'doneUndo' } as const, null as DoneStep[] | null, { shape: 'dundo-1' })

// 에이전트 목록을 마지막으로 읽은 때와, 실행 중인 게 있는지(있으면 3초, 없으면 30초마다 읽는다)
const ag = { at: 0, hasLive: false, wf: {} as Record<string, WfTag> }
// 턴이 끝났으니 다음 타이머 때 새로 읽으라는 표시(턴 끝을 붙잡고 기다리지 않으려고)
const pend = { refresh: false }

function makeSink($: EngineInterface): ScanSink {
  // 프로젝트 이름은 거의 바뀌지 않는다: 바뀐 때만 넘겨 괜한 다시 그리기를 줄인다.
  let sentNames = ''
  return {
    setDays: async (days, names) => {
      await update($, usage, () => days)
      const j = JSON.stringify(names)
      if (j === sentNames) return
      sentNames = j
      await update($, projNames, () => names)
    },
    setScan: async fn => {
      await update($, scanState, fn)
    },
  }
}

async function refreshLimits($: EngineInterface, now: number): Promise<void> {
  const r = await readLimits($, now)
  await update($, snap, () => r.snap)
  if (JSON.stringify(r.forecast) !== JSON.stringify(await read($, forecast))) await update($, forecast, () => r.forecast)
}

async function refreshEnv($: EngineInterface): Promise<void> {
  const v = await readEnv($)
  if (JSON.stringify(v) !== JSON.stringify(await read($, env))) await update($, env, () => v)
}

/** 엔진의 에이전트 목록을 읽어 바뀐 게 있을 때만 화면 상태를 고친다. */
async function refreshAgents($: EngineInterface, now: number): Promise<void> {
  ag.at = now
  const list = await $.agent.list().catch(() => null)
  if (!list) return
  const prev = await read($, agents)
  const gone = await read($, agentsGone)
  const { rows: merged, dropped } = mergeAgents(prev, list, now, ag.wf, gone.ids)
  if (dropped.length > 0) await update($, agentsGone, g => addGone(g, dropped))
  ag.hasLive = merged.some(isBusy)
  // 목록에서 빠진 에이전트의 워크플로 표시는 지운다(아직 목록에 안 오른 새 에이전트 것은 남긴다).
  const kept = new Set(merged.map(r => r.id))
  for (const r of prev) if (!kept.has(r.id)) delete ag.wf[r.id]
  if (JSON.stringify(merged) !== JSON.stringify(prev)) await update($, agents, () => merged)
}

/** 타이머가 부르는 일: 기록 읽기(잠금을 쥔 세션만) 또는 받아 보기, 한도(1분)·환경(30초) 새로고침 */
async function tick($: EngineInterface): Promise<void> {
  tickN++
  if (tickN === 2 || tickN === 40) void checkOldMod($)
  if (tickN === 4) void checkUpdate($, true).catch(() => undefined)
  if (mem.isTickWaiting) return
  mem.isTickWaiting = true
  await exclusive(async () => {
    mem.isTickWaiting = false
    const now = await $.clock.now()
    if (pend.refresh) {
      pend.refresh = false
      await refreshBody($, now, 1, false)
      return
    }
    if (await claimLock($, now)) {
      if (now - mem.plannedAt > 5 * 60_000 && mem.queue.length === 0) await planScan($, now)
      if (mem.queue.length > 0) await scanStep($, 3, now)
    } else await follow($, now)
    if (now - mem.snapAt > 60_000) {
      mem.snapAt = now
      await refreshLimits($, now)
    }
    if (now - mem.envAt > 30_000) {
      mem.envAt = now
      await refreshEnv($)
    }
    if (now - ag.at > (ag.hasLive ? 3_000 : 30_000)) await refreshAgents($, now)
  })
}

/** 지금 바로 한도·환경·기록을 새로 읽는다. */
async function refreshNow($: EngineInterface, chunks: number, isForced = false): Promise<void> {
  await exclusive(async () => {
    pend.refresh = false
    await refreshBody($, await $.clock.now(), chunks, isForced)
  })
}

/** 한도·환경·에이전트를 새로 읽고, 새로 쌓인 기록을 chunks조각만큼 읽는다(exclusive 안에서 부른다). */
async function refreshBody($: EngineInterface, now: number, chunks: number, isForced: boolean): Promise<void> {
  mem.snapAt = now
  await refreshLimits($, now)
  mem.envAt = now
  await refreshEnv($)
  await refreshAgents($, now)
  if (await claimLock($, now)) {
    if (mem.queue.length === 0 && (isForced || now - mem.plannedAt > 30_000)) await planScan($, now)
    await scanStep($, chunks, now)
  } else {
    mem.followAt = 0
    await follow($, now)
  }
}

function okStatus(s: unknown): PlanStatus {
  return s === 'completed' || s === 'in_progress' ? s : 'pending'
}

async function setHud($: EngineInterface, isOn: boolean): Promise<void> {
  await update($, hudOn, () => isOn)
  await $.store.set(STORE.hud, isOn)
}

async function setMetric($: EngineInterface, m: Metric): Promise<void> {
  await update($, metric, () => m)
  await $.store.set(STORE.metric, m)
}

/**
 * 이번에 새로 끝난 단계만 한 일 목록에 더한다. 이미 끝나 있던 단계는 다시 넣지 않아서,
 * 한 일을 지운 뒤에도 같은 계획의 단계가 되살아나지 않는다.
 */
async function logDone($: EngineInterface, before: PlanItem[], after: PlanItem[]): Promise<void> {
  const wasDone = new Set(before.filter(p => p.status === 'completed').map(p => p.content))
  const finished = after.filter(p => p.status === 'completed' && !wasDone.has(p.content)).map(p => p.content)
  if (finished.length === 0) return
  const now = await $.clock.now()
  await update($, doneLog, list => [...list, ...finished.map(content => ({ content, at: now }))].slice(-200))
}

/** 한 일에서 keys에 든 줄을 지우고, 지운 것을 되돌리기용으로 남긴다. */
async function removeDone($: EngineInterface, keys: Set<string> | 'all'): Promise<void> {
  const list = await read($, doneLog)
  const gone = list.filter(d => keys === 'all' || keys.has(doneKey(d)))
  if (gone.length === 0) return
  await update($, doneLog, l => l.filter(d => !(keys === 'all' || keys.has(doneKey(d)))))
  await update($, doneUndo, () => gone)
  await update($, doneSel, () => [])
  await update($, doneConfirm, () => false)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'board', description: '업무판 열기 · /board hud on|off · /board tz +9 (시간대) · /board update' })
    resetMem((e as unknown as { cwd?: string }).cwd, await $.clock.now(), makeSink($))
    ag.at = 0
    const savedHud = await $.store.get(STORE.hud)
    if (typeof savedHud === 'boolean') await update($, hudOn, () => savedHud)
    const savedShare = await $.store.get(STORE.share)
    if (savedShare === 'bar' || savedShare === 'donut') await update($, shareView, () => savedShare)
    // 바닥줄에 보일 버전: 설치된 plugin.json에서 읽는다.
    const manifest = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => '')
    const ver = (() => {
      try {
        const v = (JSON.parse(manifest) as { version?: unknown }).version
        return typeof v === 'string' ? v : ''
      } catch {
        return ''
      }
    })()
    await update($, version, () => ver)
    const savedTz = await $.store.get(STORE.tz)
    setTzOffset(typeof savedTz === 'number' ? savedTz : null)
    await update($, tz, () => (typeof savedTz === 'number' ? tzLabel(savedTz) : ''))
    const savedBy = await $.store.get(STORE.shareBy)
    if (savedBy === 'model' || savedBy === 'project') await update($, shareBy, () => savedBy)
    const cwd = (e as unknown as { cwd?: string }).cwd ?? (await $.session.cwd().catch(() => undefined))
    const pk = projectKey(cwd, await $.session.id().catch(() => undefined))
    await update($, curProj, () => pk ?? '')
    const savedMetric = await $.store.get(STORE.metric)
    if (savedMetric === 'cost' || savedMetric === 'tokens') await update($, metric, () => savedMetric)
    void $.ui.open({ id: PANE, title: '업무판' })
    $.clock.every(1500, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'board' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'update') {
      await checkUpdate($, false)
      const u = await read($, upd)
      if (u.state !== 'available') return { text: u.msg }
      await doUpdate($)
      return { text: (await read($, upd)).msg }
    }
    if (arg === 'refresh') {
      await checkOldMod($)
      await refreshNow($, 3, true)
      return { text: '업무판을 새로 읽었어요.' }
    }
    if (arg === 'tz' || arg.startsWith('tz ')) {
      const v = parseTz(arg.slice(2))
      if (v === undefined || arg === 'tz') {
        const cur = tzLabel(tzOffsetMin(await $.clock.now()))
        return { text: `지금 시간대는 ${cur}${isTzSet() ? '' : '(이 컴퓨터 시계)'}예요. /board tz +9 처럼 정하고, /board tz auto 로 되돌려요.` }
      }
      setTzOffset(v)
      if (v === null) await $.store.delete(STORE.tz).catch(() => undefined)
      else await $.store.set(STORE.tz, v)
      await update($, tz, () => (v === null ? '' : tzLabel(v)))
      // 날짜 나눔이 바뀌었으니 기록을 처음부터 다시 읽는다.
      await exclusive(async () => {
        mem.hist = undefined
        mem.queue = []
        mem.plannedAt = 0
      })
      await refreshNow($, 3, true)
      const label = tzLabel(tzOffsetMin(await $.clock.now()))
      return { text: `시간대를 ${label}${v === null ? '(이 컴퓨터 시계)' : ''}로 맞췄어요. 요일별 사용량은 몇 분 동안 다시 읽어요.` }
    }
    if (arg.startsWith('hud')) {
      const want = arg.endsWith('off') ? false : arg.endsWith('on') ? true : !(await read($, hudOn))
      await setHud($, want)
      return { text: want ? '입력창 위 HUD를 켰어요.' : '입력창 위 HUD를 껐어요. /board hud on 으로 다시 켤 수 있어요.' }
    }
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
    const ok = okStatus
    // 도구가 받아들인 뒤에만 비춘다(거절되거나 실패한 호출로 계획이 바뀌지 않게).
    const r = await next(e)
    if (r.isError || r.deny !== undefined) return r
    const before = await read($, plan)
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
    await logDone($, before, await read($, plan))
    return r
  }).catch(($, e, next) => next(e))

  // CLI · VS Code · 클라우드 세션의 할 일 도구도 같은 'Claude 작업'으로 비춘다.
  // ── 지금 하는 일: 작업 목록을 만들지 않는 세션(클라우드 등)에서도 진행이 보이게 ──
  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      const now = await $.clock.now()
      await update($, activity, () => ({ isWorking: true, since: now, steps: [] }))
    }
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const text = (e as { agentId?: string }).agentId ? undefined : stepText(e as unknown as Record<string, unknown>)
    if (!text) return next(e)
    const now = await $.clock.now()
    const id = `${now}-${++stepSeq}`
    await update($, activity, a => ({ isWorking: true, since: a.isWorking ? a.since : now, steps: [...a.steps, { id, text, at: now, state: 'run' as const }].slice(-8) }))
    const mark = (state: 'ok' | 'fail') => update($, activity, a => ({ ...a, steps: a.steps.map(s => (s.id === id ? { ...s, state } : s)) }))
    try {
      const r = await next(e)
      await mark(r.isError ? 'fail' : 'ok')
      return r
    } catch (err) {
      await mark('fail')
      throw err
    }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const r = await next(e)
    const todos = (e as unknown as { todos?: { content?: unknown; status?: unknown }[] }).todos
    if (r.isError || !Array.isArray(todos)) return r
    const before = await read($, plan)
    await update($, plan, () => todos.map(t => ({ content: String(t.content ?? ''), status: okStatus(t.status) })))
    await logDone($, before, await read($, plan))
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const r = await next(e)
    const id = (r.result as { task?: { id?: unknown } } | undefined)?.task?.id
    const subject = (e as unknown as { subject?: unknown }).subject
    if (r.isError || typeof id !== 'string') return r
    // 앞선 작업이 모두 끝났으면 새 목록으로 시작한다(끝난 목록이 계속 쌓이지 않게).
    await update($, plan, list => [
      ...(list.every(p => p.status === 'completed') ? [] : list.filter(p => p.id !== id)),
      { id, content: String(subject ?? ''), status: 'pending' as const },
    ])
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const r = await next(e)
    const a = e as unknown as { taskId?: unknown; status?: unknown; subject?: unknown }
    if (r.isError || (r.result as { success?: boolean } | undefined)?.success === false || typeof a.taskId !== 'string') return r
    const before = await read($, plan)
    await update($, plan, list =>
      a.status === 'deleted'
        ? list.filter(p => p.id !== a.taskId)
        : list.map(p =>
            p.id === a.taskId
              ? { ...p, status: a.status === undefined ? p.status : okStatus(a.status), content: typeof a.subject === 'string' && a.subject ? a.subject : p.content }
              : p,
          ),
    )
    await logDone($, before, await read($, plan))
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    // 마무리: 진행 중이던 단계만 끝난 것으로 본다. 손대지 않은 단계는 할 일로 남긴다.
    const r = await next(e)
    if (r.isError || r.deny !== undefined) return r
    const before = await read($, plan)
    await update($, plan, list => list.map(p => (p.status === 'in_progress' ? { ...p, status: 'completed' as const } : p)))
    await logDone($, before, await read($, plan))
    return r
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const ev = e as unknown as { agentId?: string; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } }
    const now = await $.clock.now()
    if (!ev.agentId) await update($, activity, a => (a.isWorking ? { ...a, isWorking: false, steps: a.steps.map(x => (x.state === 'run' ? { ...x, state: 'ok' as const } : x)) } : a))
    if (ev.agentId) {
      // 하위 에이전트의 턴: 에이전트 목록만 곧 다시 읽는다.
      ag.at = 0
      return done
    }
    if (ev.usage) {
      const input = (ev.usage.input_tokens ?? 0) + (ev.usage.cache_creation_input_tokens ?? 0)
      const cache = ev.usage.cache_read_input_tokens ?? 0
      const output = ev.usage.output_tokens ?? 0
      const kept = await read($, turns)
      await update($, turnSum, t => {
        // 합계가 막대 기록보다 적으면(이 기능 이전부터 이어진 세션) 막대 기록으로 먼저 채운다.
        const base =
          t.n < kept.length
            ? kept.reduce((a, k) => ({ n: a.n + 1, input: a.input + k.input, cache: a.cache + k.cache, output: a.output + k.output }), { n: 0, input: 0, cache: 0, output: 0 })
            : t
        return { n: base.n + 1, input: base.input + input, cache: base.cache + cache, output: base.output + output }
      })
      await update($, turns, list => [...list, { at: now, input, cache, output }].slice(-60))
    }
    // 한도·환경·기록은 다음 타이머(1.5초 안) 때 읽는다: 턴 끝을 붙잡고 기다리지 않는다.
    pend.refresh = true

    return done
  }).catch(($, e, next) => next(e))

  // 에이전트가 뜨면 바로 자주 읽기 시작한다(목록에 오르기까지 조금 걸린다).
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const id = (r as { agentId?: string }).agentId
    if (id && e.workflow) {
      const tag: WfTag = { run: e.workflow.runId, idx: e.workflow.agentIndex }
      ag.wf[id] = tag
      await update($, agents, list => list.map(x => (x.id === id ? { ...x, wf: tag.run, wfIdx: tag.idx } : x)))
    }
    ag.at = 0
    ag.hasLive = true
    return r
  }).catch(($, e, next) => next(e))

  // 에이전트가 끝나면 어떻게 끝났는지(완료·실패·멈춤) 적어 둔다. 보고 내용은 건드리지 않는다.
  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    const now = await $.clock.now()
    const state = reportState(e.status)
    let isKnown = false
    await update($, agents, list =>
      list.map(a => {
        if (a.id !== e.agentId) return a
        isKnown = true
        return { ...a, state, end: a.end ?? now }
      }),
    )
    if (!isKnown) ag.at = 0
    return r
  }).catch(($, e, next) => next(e))

  // 메인 턴이 끝날 때 엔진이 알려 주는 백그라운드 작업(셸·모니터 등)
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    const list = bgOf((e as unknown as { background_tasks?: unknown }).background_tasks)
    const prev = await read($, bg)
    if (list.length > 0 || (prev?.list.length ?? 0) > 0) {
      const now = await $.clock.now()
      await update($, bg, () => ({ at: now, list }))
    }
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!(await read($, hudOn))) return next(e)
    const el = renderHud($, e, {
      now: await $.clock.now(),
      snap: await read($, snap),
      forecast: await read($, forecast),
      env: await read($, env),
      plan: await read($, plan),
      agents: await read($, agents),
    })
    return el ?? next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PLAN_PANE }, async ($, e) => {
    const act: PlanActions = {
      toggle: async key => {
        await update($, doneConfirm, () => false)
        await update($, doneSel, l => (l.includes(key) ? l.filter(k => k !== key) : [...l, key]))
      },
      fillRange: async order => {
        const sel = await read($, doneSel)
        const idx = order.map((k, i) => (sel.includes(k) ? i : -1)).filter(i => i >= 0)
        if (idx.length < 2) return
        await update($, doneSel, () => order.slice(Math.min(...idx), Math.max(...idx) + 1))
      },
      clearSel: async () => {
        await update($, doneSel, () => [])
      },
      removeSel: async () => removeDone($, new Set(await read($, doneSel))),
      askAll: async () => {
        await update($, doneSel, () => [])
        await update($, doneConfirm, () => true)
      },
      cancelAll: async () => {
        await update($, doneConfirm, () => false)
      },
      removeAll: async () => removeDone($, 'all'),
      undo: async () => {
        const back = await read($, doneUndo)
        if (!back) return
        await update($, doneLog, l => [...l, ...back].sort((x, y) => x.at - y.at))
        await update($, doneUndo, () => null)
      },
    }
    return renderPlanPane($, e, {
      steps: await read($, plan),
      log: await read($, doneLog),
      sel: await read($, doneSel),
      isConfirming: await read($, doneConfirm),
      undo: await read($, doneUndo),
    }, act)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const act: PaneActions = {
      refresh: () => refreshNow($, 3, true),
      setHud: isOn => setHud($, isOn),
      checkUpdate: () => checkUpdate($, false),
      runUpdate: () => doUpdate($),
      setMetric: m => setMetric($, m),
      setShareView: async v => {
        await update($, shareView, () => v)
        await $.store.set(STORE.share, v)
      },
      setShareBy: async v => {
        await update($, shareBy, () => v)
        if (v === 'model') await update($, projFilter, () => '')
        await $.store.set(STORE.shareBy, v)
      },
      setProjFilter: async k => {
        await update($, projFilter, f => (f === k ? '' : k))
      },
      // 에이전트 새로 읽기와 겹치면 치운 줄이 되살아나 두 번 셀 수 있어 순서대로 돈다.
      clearAgents: () =>
        exclusive(async () => {
          const list = await read($, agents)
          const done = list.filter(r => !isLive(r))
          if (done.length === 0) return
          await update($, agentsGone, g => addGone(g, done))
          await update($, agents, l => l.filter(r => isLive(r)))
        }),
      setWeek: async v => {
        await update($, week, () => v)
      },
      toggleFold: async id => {
        await update($, folded, l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id]))
      },
    }
    return renderMainPane(
      $,
      e,
      {
        now: await $.clock.now(),
        plan: await read($, plan),
        doneLog: await read($, doneLog),
        activity: await read($, activity),
        turns: await read($, turns),
        turnSum: await read($, turnSum),
        usage: await read($, usage),
        scanState: await read($, scanState),
        snap: await read($, snap),
        forecast: await read($, forecast),
        env: await read($, env),
        week: await read($, week),
        metric: await read($, metric),
        shareView: await read($, shareView),
        shareBy: await read($, shareBy),
        projFilter: await read($, projFilter),
        projNames: await read($, projNames),
        curProj: await read($, curProj),
        hudOn: await read($, hudOn),
        version: await read($, version),
        oldMod: await read($, oldMod),
        upd: await read($, upd),
        tz: await read($, tz),
        folded: await read($, folded),
        agents: await read($, agents),
        agentsGone: await read($, agentsGone),
        bg: await read($, bg),
      },
      act,
    )
  })
}
