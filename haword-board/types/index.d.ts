export type PlanStatus = 'pending' | 'in_progress' | 'completed'
/** id는 CLI의 TaskCreate가 매긴 작업 번호(데스크톱 앱 계획에는 없다) */
export type PlanItem = { content: string; status: PlanStatus; id?: string }
/** 이번 세션에서 끝난 Claude 작업 단계 */
export type DoneStep = { content: string; at: number }
/** 한 턴의 토큰: input은 새로 처리한 입력(캐시 쓰기 포함), cache는 캐시에서 읽은 입력 */
export type TurnTok = { at: number; input: number; cache: number; output: number }
/** 이번 세션 전체 턴 수와 토큰 합계(막대용 턴 기록은 최근 것만 남는다) */
export type TurnSum = { n: number; input: number; cache: number; output: number }
/** 작업 목록이 없어도 보이는 지금 하는 일: 이번 턴의 도구 호출 */
export type ActStep = { id: string; text: string; at: number; state: 'run' | 'ok' | 'fail' }
export type Activity = { isWorking: boolean; since: number; steps: ActStep[] }
/**
 * 하루치 사용량: 입력, 캐시 쓰기, 캐시 읽기, 출력 토큰,
 * m은 모델 계열별 토큰, c는 API 가격으로 환산한 달러, mc는 모델 계열별 달러
 */
export type DayUse = {
  in: number
  cw: number
  cr: number
  out: number
  m: Record<string, number>
  c: number
  mc: Record<string, number>
  /** 프로젝트 키별 달러와 토큰(키는 작업 폴더, 폴더 없는 세션은 's:<세션 id>') */
  p?: Record<string, number>
  pt?: Record<string, number>
}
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
/** 모델별 비중을 막대로 볼지 도넛으로 볼지 */
export type ShareView = 'bar' | 'donut'
/** 비중을 모델별로 나눌지 프로젝트별로 나눌지 */
export type ShareBy = 'model' | 'project'
/** 하위 에이전트 상태: 실행 중, 기다리는 중, 끝, 실패, 멈춤 */
export type AgentState = 'run' | 'wait' | 'done' | 'fail' | 'stop'
/** 이번 세션의 하위 에이전트 한 개. tokens는 요청마다 읽고 쓴 토큰의 합, usd는 엔진이 매긴 API 환산 비용 */
export type AgentRow = {
  id: string
  type: string
  desc: string
  label?: string
  state: AgentState
  start: number
  end?: number
  model?: string
  tokens: number
  usd?: number
  /** 모델 계열별 API 환산 비용(엔진 비용을 모델별 추정 비율로 나눈 값) */
  mc?: Record<string, number>
  parent?: string
  /** 워크플로가 띄운 에이전트면 그 실행 id와 몇 번째 agent()인지 */
  wf?: string
  wfIdx?: number
}
/** 목록에서 치운 끝난 에이전트의 합계: 세션 합계에는 계속 넣는다. ids는 다시 나타나지 않게 기억(최근 300개) */
export type AgentGone = { n: number; tokens: number; usd: number; mc: Record<string, number>; ids: string[] }
/** 백그라운드 작업(셸·모니터·워크플로) 한 개 */
export type BgTask = { id: string; type: string; desc: string }
/** 메인 턴이 끝날 때 엔진이 알려 준 백그라운드 작업 목록 */
export type BgSnap = { at: number; list: BgTask[] }

declare module 'claude-code' {
  interface PluginState {
    'haword-board': {
      plan: Shaped<PlanItem[]>
      doneLog: Shaped<DoneStep[]>
      turns: Shaped<TurnTok[]>
      turnSum: Shaped<TurnSum>
      activity: Shaped<Activity>
      usage: Shaped<Record<string, DayUse>>
      scanState: Shaped<ScanState>
      snap: Shaped<Snapshot | null>
      forecast: Shaped<Record<string, Forecast>>
      env: Shaped<Env>
      week: WeekView
      metric: Metric
      shareView: ShareView
      shareBy: ShareBy
      /** 요일별 막대를 이 프로젝트만으로 거를 때 그 키 */
      projFilter: string
      /** 프로젝트 키 → 이름. 세션 제목은 't:<세션 id>' */
      projNames: Shaped<Record<string, string>>
      /** 이 세션의 프로젝트 키 */
      curProj: string
      hudOn: boolean
      version: string
      tz: string
      /** 예전 이름(work-board)의 업무판이 아직 켜져 있다 */
      oldMod: boolean
      /** 업데이트 확인 상태 */
      upd: { state: 'idle' | 'checking' | 'latest' | 'available' | 'updating' | 'done' | 'error' | 'dev'; latest: string; msg: string }
      folded: Shaped<string[]>
      agents: Shaped<AgentRow[]>
      agentsGone: Shaped<AgentGone>
      bg: Shaped<BgSnap | null>
      doneSel: Shaped<string[]>
      doneConfirm: boolean
      doneUndo: Shaped<DoneStep[] | null>
    }
  }
}
