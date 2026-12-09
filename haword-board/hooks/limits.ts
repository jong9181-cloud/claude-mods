import type { EngineInterface } from 'claude-code'

import type { Env, Forecast, Snapshot } from '../types'
import { mem, type Sample } from './scan'
import { HOUR_MS, type Level, STORE, whenText } from './util'

// 한도 %가 바뀔 때마다(또는 30분마다) 시각과 함께 남기고,
// 최근 구간(5시간 한도는 1시간, 7일 한도는 24시간)의 오르는 속도로 소진 시각을 계산한다.
// 기록은 잠금을 쥔 세션만 남기고, 다른 세션은 저장된 기록을 읽어 같은 예측을 낸다.

const WINDOW_H: Record<string, number> = { five_hour: 1, seven_day: 24 }

function isBurn(v: unknown): v is Record<string, Sample[]> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function project(samples: Sample[], pct: number, now: number, windowH: number, resetsAt?: string): Forecast {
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
  if (rate <= 0) return { rate: 0, windowH }
  const eta = now + ((100 - pct) / rate) * HOUR_MS
  const reset = resetsAt ? Date.parse(resetsAt) : NaN
  if (Number.isFinite(reset) && eta > reset) return { rate, windowH, peak: Math.min(100, pct + rate * ((reset - now) / HOUR_MS)) }
  return { rate, windowH, eta }
}

/** 한도·컨텍스트를 새로 읽고 소진 예측을 낸다. */
export async function readLimits($: EngineInterface, now: number): Promise<{ snap: Snapshot; forecast: Record<string, Forecast> }> {
  const u = await $.session.usage()
  const limits = u.rateLimits.map(r => ({ kind: r.kind, pct: r.percentUsed, resetsAt: r.resetsAt }))
  const snap: Snapshot = { costUsd: u.cost?.usd, contextPct: u.context.percent, limits, at: now }

  if (!mem.burn || !mem.isOwner) {
    const saved = await $.store.get(STORE.burn)
    mem.burn = isBurn(saved) ? saved : {}
  }
  const burn = mem.burn
  let changed = false
  const fc: Record<string, Forecast> = {}
  for (const l of limits) {
    let list = burn[l.kind] ?? []
    if (mem.isOwner) {
      const last = list[list.length - 1]
      if (last && l.pct < last.p - 1) list = [] // 초기화됨
      if (!last || last.p !== l.pct || now - last.t > 30 * 60_000) {
        const keep = now - ((WINDOW_H[l.kind] ?? 24) * 2 + 1) * HOUR_MS
        list = [...list.filter(s => s.t >= keep), { t: now, p: l.pct }].slice(-400)
        changed = true
      }
      burn[l.kind] = list
    }
    fc[l.kind] = project(list, l.pct, now, WINDOW_H[l.kind] ?? 24, l.resetsAt)
  }
  if (changed) await $.store.set(STORE.burn, burn)
  return { snap, forecast: fc }
}

/** 모델과 git 상태를 읽는다. */
export async function readEnv($: EngineInterface): Promise<Env> {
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
  return { model, branch, changes, unpublished }
}

/** 한도 한 개의 예측을 한 문장으로 */
export function forecastText(f: Forecast | undefined, now: number): { text: string; tone: Level } | undefined {
  if (!f) return undefined
  if (f.isNew) return { text: '속도 재는 중 · 10분쯤 뒤부터 예측해요', tone: 'ok' }
  if (f.rate <= 0) return { text: `최근 ${f.windowH}시간 동안 늘지 않았어요`, tone: 'ok' }
  const speed = `시간당 +${f.rate < 1 ? f.rate.toFixed(2) : f.rate.toFixed(1)}%p`
  if (f.eta !== undefined) {
    const left = f.eta - now
    return { text: `${speed} · 이 속도면 ${whenText(f.eta, now)} 소진`, tone: left < 6 * HOUR_MS ? 'danger' : 'warn' }
  }
  if (f.peak !== undefined) return { text: `${speed} · 초기화 전 예상 최고 ${Math.round(f.peak)}%`, tone: f.peak >= 90 ? 'warn' : 'ok' }
  return { text: speed, tone: 'ok' }
}
