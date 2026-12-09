import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DayUse, DoneStep, Env, Forecast, Metric, PlanItem, PlanStatus, ScanState, Snapshot, TurnTok, WeekView } from '../types'
import { renderHud } from './hud'
import { readEnv, readLimits } from './limits'
import { renderMainPane, renderPlanPane, type PaneActions } from './pane'
import { claimLock, exclusive, follow, mem, planScan, resetMem, scanStep, type ScanSink } from './scan'
import { PANE, PLAN_PANE, STORE } from './util'

// 화면이 읽는 값. 세션 동안 유지되고, 바뀌면 읽는 화면만 다시 그린다.
// (상태 값은 이 파일에서만 읽고 쓴다: 다른 파일은 값을 받아 그리거나 계산만 한다.)
const plan = atom({ plugin: 'work-board', key: 'plan' } as const, [] as PlanItem[], { shape: 'plan-1' })
const doneLog = atom({ plugin: 'work-board', key: 'doneLog' } as const, [] as DoneStep[], { shape: 'done-1' })
const turns = atom({ plugin: 'work-board', key: 'turns' } as const, [] as TurnTok[], { shape: 'turns-2' })
const usage = atom({ plugin: 'work-board', key: 'usage' } as const, {} as Record<string, DayUse>, { shape: 'usage-3' })
const scanState = atom({ plugin: 'work-board', key: 'scanState' } as const, { busy: false, files: 0, done: 0, role: 'scan' } as ScanState, { shape: 'scan-2' })
const snap = atom({ plugin: 'work-board', key: 'snap' } as const, null as Snapshot | null, { shape: 'snap-3' })
const forecast = atom({ plugin: 'work-board', key: 'forecast' } as const, {} as Record<string, Forecast>, { shape: 'fc-2' })
const env = atom({ plugin: 'work-board', key: 'env' } as const, {} as Env, { shape: 'env-1' })
const week = atom({ plugin: 'work-board', key: 'week' } as const, 'this' as WeekView)
const metric = atom({ plugin: 'work-board', key: 'metric' } as const, 'cost' as Metric)
const hudOn = atom({ plugin: 'work-board', key: 'hudOn' } as const, true as boolean)
const folded = atom({ plugin: 'work-board', key: 'folded' } as const, [] as string[], { shape: 'fold-1' })

function makeSink($: EngineInterface): ScanSink {
  return {
    setDays: async days => {
      await update($, usage, () => days)
    },
    setScan: async fn => {
      await update($, scanState, fn)
    },
  }
}

async function refreshLimits($: EngineInterface, now: number): Promise<void> {
  const r = await readLimits($, now)
  await update($, snap, () => r.snap)
  await update($, forecast, () => r.forecast)
}

async function refreshEnv($: EngineInterface): Promise<void> {
  const v = await readEnv($)
  await update($, env, () => v)
}

/** 타이머가 부르는 일: 기록 읽기(잠금을 쥔 세션만) 또는 받아 보기, 한도(1분)·환경(30초) 새로고침 */
async function tick($: EngineInterface): Promise<void> {
  if (mem.isTickWaiting) return
  mem.isTickWaiting = true
  await exclusive(async () => {
    mem.isTickWaiting = false
    const now = await $.clock.now()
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
  })
}

/** 지금 바로 한도·환경·기록을 새로 읽는다. */
async function refreshNow($: EngineInterface, chunks: number, isForced = false): Promise<void> {
  await exclusive(async () => {
    const now = await $.clock.now()
    mem.snapAt = now
    await refreshLimits($, now)
    mem.envAt = now
    await refreshEnv($)
    if (await claimLock($, now)) {
      if (mem.queue.length === 0 && (isForced || now - mem.plannedAt > 30_000)) await planScan($, now)
      await scanStep($, chunks, now)
    } else {
      mem.followAt = 0
      await follow($, now)
    }
  })
}

async function setHud($: EngineInterface, isOn: boolean): Promise<void> {
  await update($, hudOn, () => isOn)
  await $.store.set(STORE.hud, isOn)
}

async function setMetric($: EngineInterface, m: Metric): Promise<void> {
  await update($, metric, () => m)
  await $.store.set(STORE.metric, m)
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'board', description: '업무판 열기 · /board hud on|off 로 입력창 위 HUD 켜고 끄기' })
    resetMem((e as unknown as { cwd?: string }).cwd, await $.clock.now(), makeSink($))
    const savedHud = await $.store.get(STORE.hud)
    if (typeof savedHud === 'boolean') await update($, hudOn, () => savedHud)
    const savedMetric = await $.store.get(STORE.metric)
    if (savedMetric === 'cost' || savedMetric === 'tokens') await update($, metric, () => savedMetric)
    void $.ui.open({ id: PANE, title: '업무판' })
    $.clock.every(1500, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'board' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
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
    await refreshNow($, 1)

    return done
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!(await read($, hudOn))) return next(e)
    const el = renderHud($, e, {
      now: await $.clock.now(),
      snap: await read($, snap),
      forecast: await read($, forecast),
      env: await read($, env),
      plan: await read($, plan),
    })
    return el ?? next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PLAN_PANE }, async ($, e) => renderPlanPane($, e, await read($, plan), await read($, doneLog)))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const act: PaneActions = {
      refresh: () => refreshNow($, 3, true),
      setHud: isOn => setHud($, isOn),
      setMetric: m => setMetric($, m),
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
        turns: await read($, turns),
        usage: await read($, usage),
        scanState: await read($, scanState),
        snap: await read($, snap),
        forecast: await read($, forecast),
        env: await read($, env),
        week: await read($, week),
        metric: await read($, metric),
        hudOn: await read($, hudOn),
        folded: await read($, folded),
      },
      act,
    )
  })
}
