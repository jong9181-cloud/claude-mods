export type TaskStatus = 'todo' | 'doing' | 'done'
export type Task = { id: string; text: string; status: TaskStatus; at: number }
export type PlanStatus = 'pending' | 'in_progress' | 'completed'
export type PlanItem = { content: string; status: PlanStatus }
export type TurnTok = { at: number; input: number; output: number }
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
    }
  }
}
