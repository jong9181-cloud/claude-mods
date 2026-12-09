export type PlanStatus = 'pending' | 'in_progress' | 'completed'
export type PlanItem = { content: string; status: PlanStatus }
/** 이번 세션에서 끝난 Claude 작업 단계 */
export type DoneStep = { content: string; at: number }
/** 한 턴의 토큰: input은 새로 처리한 입력(캐시 쓰기 포함), cache는 캐시에서 읽은 입력 */
export type TurnTok = { at: number; input: number; cache: number; output: number }
/**
 * 하루치 사용량: 입력, 캐시 쓰기, 캐시 읽기, 출력 토큰,
 * m은 모델 계열별 토큰, c는 API 가격으로 환산한 달러, mc는 모델 계열별 달러
 */
export type DayUse = { in: number; cw: number; cr: number; out: number; m: Record<string, number>; c: number; mc: Record<string, number> }
export type Limit = { kind: string; pct: number; resetsAt?: string }
export type Snapshot = { costUsd?: number; contextPct?: number; limits: Limit[]; at: number }
/** 한도 소진 예측: rate는 시간당 %p, eta는 100%에 닿는 시각, peak는 초기화 때 예상 %, isNew는 아직 재는 중 */
export type Forecast = { rate: number; windowH: number; eta?: number; peak?: number; isNew?: boolean }
/** HUD에 쓰는 작업 환경 */
export type Env = { model?: string; branch?: string; changes?: number; unpublished?: number }
/** 기록 읽기 상태: role은 이 세션이 직접 읽는지(scan), 다른 세션이 읽은 걸 받아 보는지(follow) */
export type ScanState = { busy: boolean; files: number; done: number; role: 'scan' | 'follow'; at?: number }
export type WeekView = 'this' | 'last' | 'avg'
/** 사용량을 무엇으로 셀지: API 가격 환산 달러 또는 토큰 수 */
export type Metric = 'cost' | 'tokens'

declare module 'claude-code' {
  interface PluginState {
    'work-board': {
      plan: Shaped<PlanItem[]>
      doneLog: Shaped<DoneStep[]>
      turns: Shaped<TurnTok[]>
      usage: Shaped<Record<string, DayUse>>
      scanState: Shaped<ScanState>
      snap: Shaped<Snapshot | null>
      forecast: Shaped<Record<string, Forecast>>
      env: Shaped<Env>
      week: WeekView
      metric: Metric
      hudOn: boolean
      folded: Shaped<string[]>
    }
  }
}
