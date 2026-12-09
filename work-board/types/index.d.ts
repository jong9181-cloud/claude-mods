export type PlanStatus = 'pending' | 'in_progress' | 'completed'
export type PlanItem = { content: string; status: PlanStatus }
/** 이번 세션에서 끝난 Claude 작업 단계 */
export type DoneStep = { content: string; at: number }
/** 한 턴의 토큰: input은 새로 처리한 입력(캐시 쓰기 포함), cache는 캐시에서 읽은 입력 */
export type TurnTok = { at: number; input: number; cache: number; output: number }
/** 하루치 토큰: 입력, 캐시 쓰기, 캐시 읽기, 출력 */
export type DayUse = { in: number; cw: number; cr: number; out: number }
export type Limit = { kind: string; pct: number; resetsAt?: string }
export type Snapshot = { costUsd?: number; contextPct?: number; limits: Limit[] }
export type WeekView = 'this' | 'last' | 'avg'

declare module 'claude-code' {
  interface PluginState {
    'work-board': {
      plan: Shaped<PlanItem[]>
      doneLog: Shaped<DoneStep[]>
      turns: Shaped<TurnTok[]>
      usage: Shaped<Record<string, DayUse>>
      scanState: Shaped<{ busy: boolean; files: number; done: number }>
      snap: Shaped<Snapshot | null>
      week: WeekView
    }
  }
}
