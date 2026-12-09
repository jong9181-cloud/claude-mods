export type TaskStatus = 'todo' | 'doing' | 'done'
export type Task = { id: string; text: string; status: TaskStatus; at: number }
export type PlanStatus = 'pending' | 'in_progress' | 'completed'
export type PlanItem = { content: string; status: PlanStatus }
/** 한 턴의 토큰: input은 새로 처리한 입력(캐시 쓰기 포함), cache는 캐시에서 읽은 입력 */
export type TurnTok = { at: number; input: number; cache: number; output: number }
export type DayTok = { day: string; input: number; output: number }
export type Limit = { kind: string; pct: number }
export type Snapshot = { costUsd?: number; contextPct?: number; limits: Limit[] }

declare module 'claude-code' {
  interface PluginState {
    'work-board': {
      tasks: Shaped<Task[]>
      plan: Shaped<PlanItem[]>
      turns: Shaped<TurnTok[]>
      days: Shaped<DayTok[]>
      snap: Shaped<Snapshot | null>
      draft: string
      showDone: boolean
    }
  }
}
