import type { EngineInterface, RenderInput } from 'claude-code'

import type { Activity, AgentGone, AgentRow, AgentState, BgSnap, DayUse, DoneStep, Env, Forecast, Metric, PlanItem, ScanState, ShareBy, TurnSum, ShareView, Snapshot, TurnTok, WeekView } from '../types'
import { BG_NAME, doneKey, elapsedText, isLive, modelTotals, RECENT_MS, treeOf } from './agents'
import { forecastText } from './limits'
import { barsSvg, donutSvg, meterSvg, shareSvg, textMeter, type Bar } from './svg'
import {
  C_ACCENT,
  C_CACHE,
  C_DONE,
  C_TODAY,
  cellWidth,
  DAY_MS,
  fmt,
  fresh,
  hhmm,
  LEVEL_HEX,
  LEVEL_TEXT,
  level,
  type Level,
  LIMIT_NAME,
  LIMIT_ORDER,
  family,
  localDay,
  MODEL_COLOR,
  MODEL_ORDER,
  modelLabel,
  PLAN_PANE,
  PROJ_COLORS,
  PROJ_REST,
  projLabel,
  spanText,
  total,
  tzOffsetMin,
  usd,
  weekdayIndex,
  whenText,
  WEEKDAYS,
} from './util'

export type PaneActions = {
  refresh: () => Promise<void>
  setHud: (isOn: boolean) => Promise<void>
  checkUpdate: () => Promise<void>
  runUpdate: () => Promise<void>
  setMetric: (m: Metric) => Promise<void>
  setShareView: (v: ShareView) => Promise<void>
  setShareBy: (v: ShareBy) => Promise<void>
  /** 같은 키를 다시 누르면 거르기를 푼다 */
  setProjFilter: (key: string) => Promise<void>
  setWeek: (v: WeekView) => Promise<void>
  toggleFold: (id: string) => Promise<void>
  clearAgents: () => Promise<void>
}

export type PaneData = {
  now: number
  plan: PlanItem[]
  doneLog: DoneStep[]
  turns: TurnTok[]
  turnSum: TurnSum
  /** 지금 하는 일(작업 목록이 없어도) */
  activity?: Activity
  usage: Record<string, DayUse>
  scanState: ScanState
  snap: Snapshot | null
  forecast: Record<string, Forecast>
  env: Env
  week: WeekView
  metric: Metric
  shareView: ShareView
  shareBy: ShareBy
  projFilter: string
  projNames: Record<string, string>
  curProj: string
  hudOn: boolean
  /** 설치된 업무판 버전(못 읽으면 빈 값) */
  version: string
  /** 예전 이름(work-board)의 업무판이 같이 켜져 있다 */
  oldMod?: boolean
  /** 업데이트 확인 상태 */
  upd?: { state: string; latest: string; msg: string }
  /** 정한 시간대('' = 이 컴퓨터 시계) */
  tz: string
  folded: string[]
  agents: AgentRow[]
  agentsGone: AgentGone
  bg: BgSnap | null
}

export type PlanActions = {
  toggle: (key: string) => Promise<void>
  /** order: 화면에 보이는 순서의 키. 고른 줄 중 처음과 끝 사이를 모두 고른다. */
  fillRange: (order: string[]) => Promise<void>
  clearSel: () => Promise<void>
  removeSel: () => Promise<void>
  askAll: () => Promise<void>
  cancelAll: () => Promise<void>
  removeAll: () => Promise<void>
  undo: () => Promise<void>
}

export type PlanData = { steps: PlanItem[]; log: DoneStep[]; sel: string[]; isConfirming: boolean; undo: DoneStep[] | null; activity?: Activity }

// ── Claude 작업 상세 창 ──

export function renderPlanPane($: EngineInterface, e: RenderInput<'Pane'>, d: PlanData, act: PlanActions): JSX.Element {
  const { Box, Text, Button } = $.ui.resolve(e)
  const { steps, log, sel, isConfirming, undo } = d
  const doing = steps.filter(p => p.status === 'in_progress')
  // 작업 목록 없이 일할 때: 이번(마지막) 턴의 도구 실행 기록
  const act0 = d.activity ?? { isWorking: false, since: 0, steps: [] }
  const acts = [...act0.steps].reverse()
  const runActs = steps.length === 0 && act0.isWorking ? acts.filter(a => a.state === 'run') : []
  const todo = steps.filter(p => p.status === 'pending')
  const doneList = [...log].reverse()
  const order = doneList.map(doneKey)
  const selSet = new Set(sel.filter(k => order.includes(k)))
  const link = (key: string, label: string, onPress: () => Promise<void>, color: 'suggestion' | 'error' | 'inactive' = 'suggestion') => (
    <Button key={key} plain onPress={onPress}>
      <Text size="caption" color={color} weight={color === 'error' ? 'semibold' : undefined}>
        {label}
      </Text>
    </Button>
  )
  // 한 일 정리 줄: 확인 중 → 고른 게 있음 → 평소 순서로 바뀐다.
  let doneTools: JSX.Element | null = null
  if (isConfirming && doneList.length > 0) {
    doneTools = (
      <Box flexDirection="row" gap="md" alignItems="center" flexWrap="wrap">
        <Text size="caption" color="warning">
          한 일 {doneList.length}개를 모두 지울까요?
        </Text>
        {link('done-all-yes', '모두 지우기', act.removeAll, 'error')}
        {link('done-all-no', '취소', act.cancelAll, 'inactive')}
      </Box>
    )
  } else if (selSet.size > 0) {
    doneTools = (
      <Box flexDirection="row" gap="md" alignItems="center" flexWrap="wrap">
        <Text size="caption" weight="semibold">
          {selSet.size}개 고름
        </Text>
        {link('done-del', `고른 ${selSet.size}개 지우기`, act.removeSel, 'error')}
        {selSet.size >= 2 && link('done-range', '사이도 모두 고르기', () => act.fillRange(order))}
        {link('done-none', '고르기 취소', act.clearSel, 'inactive')}
      </Box>
    )
  } else if (doneList.length > 0 || undo) {
    doneTools = (
      <Box flexDirection="column" gap={0}>
        <Box flexDirection="row" gap="md" alignItems="center" flexWrap="wrap">
          {doneList.length > 0 && link('done-all', '전체 지우기', act.askAll)}
          {undo && link('done-undo', `되돌리기 (${undo.length}개)`, act.undo)}
        </Box>
        {doneList.length > 1 && (
          <Text size="caption" color="inactive" wrap="wrap">
            줄을 누르면 골라져요. 처음과 끝을 고른 뒤 '사이도 모두 고르기'를 누르면 범위로 잡혀요.
          </Text>
        )}
      </Box>
    )
  }

  const section = (title: string, color: 'claude' | 'inactive' | 'success', count: number, body: JSX.Element) => (
    <Box key={`sec-${title}`} flexDirection="column" gap="xs" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
      <Box flexDirection="row" justifyContent="space-between">
        <Text size="caption" weight="semibold" color={color}>
          {title}
        </Text>
        <Text size="caption" color="inactive" tabular>
          {count}
        </Text>
      </Box>
      {body}
    </Box>
  )
  const empty = (t: string) => (
    <Text size="caption" color="inactive">
      {t}
    </Text>
  )

  return (
    <Box flexDirection="column" gap="md">
      {section(
        '진행 중',
        'claude',
        doing.length,
        doing.length ? (
          <Box flexDirection="column" gap="xs">
            {doing.map(p => (
              <Text weight="semibold" wrap="wrap">
                ◐ {p.content}
              </Text>
            ))}
          </Box>
        ) : runActs.length ? (
          <Box flexDirection="column" gap="xs">
            {runActs.map(a => (
              <Text key={`run-${a.id}`} weight="semibold" wrap="wrap">
                ◐ {a.text}
              </Text>
            ))}
          </Box>
        ) : (
          empty(act0.isWorking ? `${hhmm(act0.since)}부터 작업 중이에요. 작업 목록 없이 진행해서 아래 실행 기록으로 보여요.` : '지금 진행 중인 단계가 없어요.')
        ),
      )}
      {acts.length > 0 &&
        section(
          act0.isWorking ? '이번 턴 실행 기록' : '마지막 턴 실행 기록',
          'inactive',
          acts.length,
          <Box flexDirection="column" gap="xs">
            {acts.map(a => (
              <Box key={`act-${a.id}`} flexDirection="row" gap="sm">
                <Text size="caption" color={a.state === 'run' ? 'claude' : a.state === 'fail' ? 'error' : 'success'}>
                  {a.state === 'run' ? '◐' : a.state === 'fail' ? '✕' : '✓'}
                </Text>
                <Box flexGrow={1} flexShrink={1}>
                  <Text size="caption" color={a.state === 'run' ? undefined : 'inactive'} wrap="wrap">
                    {a.text}
                  </Text>
                </Box>
                <Text size="caption" color="inactive" tabular>
                  {hhmm(a.at)}
                </Text>
              </Box>
            ))}
          </Box>,
        )}
      {section(
        '할 일',
        'inactive',
        todo.length,
        todo.length ? (
          <Box flexDirection="column" gap="xs">
            {todo.map(p => (
              <Text wrap="wrap">○ {p.content}</Text>
            ))}
          </Box>
        ) : (
          empty('남은 단계가 없어요.')
        ),
      )}
      {section(
        '한 일',
        'success',
        doneList.length,
        <Box flexDirection="column" gap="sm">
          {doneTools}
          {doneList.length ? (
            <Box flexDirection="column" gap="xs">
              {doneList.map((it, i) => {
                const key = doneKey(it)
                const isSel = selSet.has(key)
                return (
                  <Box key={`dr-${i}`} flexDirection="row" gap="sm" justifyContent="space-between">
                    <Box flexShrink={1}>
                      <Button key={`d-${i}`} plain onPress={() => act.toggle(key)}>
                        <Text wrap="wrap" color={isSel ? 'suggestion' : 'inactive'} weight={isSel ? 'semibold' : undefined}>
                          {isSel ? '☑' : '●'} {it.content}
                        </Text>
                      </Button>
                    </Box>
                    <Box flexShrink={0}>
                      <Text size="caption" color="inactive" tabular>
                        {hhmm(it.at)}
                      </Text>
                    </Box>
                  </Box>
                )
              })}
            </Box>
          ) : (
            empty('이번 세션에서 끝낸 단계가 아직 없어요.')
          )}
        </Box>,
      )}
    </Box>
  )
}

// ── 메인 패널 ──

export function renderMainPane($: EngineInterface, e: RenderInput<'Pane'>, d: PaneData, act: PaneActions): JSX.Element {
  const { Box, Text, Button } = $.ui.resolve(e)
  const isGui = e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile'
  let svg: (source: string, alt: string, height: number, isInteractive?: boolean, width?: number) => JSX.Element | null = () => null
  if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
    const { Svg } = $.ui.resolve(e)
    svg = (source, alt, height, isInteractive, width) =>
      isInteractive ? (
        <Svg source={source} alt={alt} height={height} width={width} isInteractive />
      ) : (
        <Svg source={source} alt={alt} height={height} width={width} />
      )
  }
  const width = e.props.bodyColumns ?? 40
  const { now, plan: steps, turns: tlist, usage: days, scanState: sc, snap: s, forecast: fc, env: ev, week: view, metric: mt, shareView: sv, hudOn: isHudOn, folded: foldedList, agents: arows, agentsGone: gone, bg } = d
  const { shareBy: sb, projNames: names, curProj: cp } = d

  const limits = [...(s?.limits ?? [])].sort((a, b) => LIMIT_ORDER.indexOf(a.kind) - LIMIT_ORDER.indexOf(b.kind))
  const current = steps.find(p => p.status === 'in_progress')
  const isCost = mt === 'cost'
  const valueAll = (u: DayUse | undefined) => (isCost ? (u?.c ?? 0) : total(u))
  const projValue = (u: DayUse | undefined, k: string) => (isCost ? (u?.p?.[k] ?? 0) : (u?.pt?.[k] ?? 0))
  // 프로젝트를 골랐으면 요일별 막대와 합계는 그 프로젝트 몫만 센다(프로젝트로 볼 때만).
  const pf = sb === 'project' ? d.projFilter : ''
  const valueOf = (u: DayUse | undefined) => (pf ? projValue(u, pf) : valueAll(u))
  const show = (v: number) => (isCost ? usd(v) : fmt(v))

  // 접힌 위젯: 한눈에 보는 두 줄
  if (e.props.placement === 'widget') {
    const top = limits.reduce<{ kind: string; pct: number } | undefined>((m, x) => (!m || x.pct > m.pct ? x : m), undefined)
    const eta = top ? fc[top.kind]?.eta : undefined
    const today = days[localDay(now)]
    const valueOf = valueAll
    return (
      <Box flexDirection="column">
        <Text weight="semibold" wrap="truncate-end">
          {current ? `◐ ${current.content}` : `오늘 ${show(valueOf(today))}${isCost ? ' (API 환산)' : ' 토큰'}`}
        </Text>
        {top && (
          <Text size="caption" color={eta !== undefined ? 'error' : LEVEL_TEXT[level(top.pct)]} tabular>
            {LIMIT_NAME[top.kind] ?? top.kind} 한도 {Math.round(top.pct)}%{eta !== undefined ? ` · ${whenText(eta, now)} 소진` : ''}
          </Text>
        )}
      </Box>
    )
  }

  const toggleFold = (id: string) => () => act.toggleFold(id)
  const card = (id: string, title: string, right: JSX.Element | string | undefined, body: JSX.Element, peek?: JSX.Element) => {
    const isFolded = foldedList.includes(id)
    return (
      <Box key={`card-${id}`} flexDirection="column" gap="sm" borderStyle="round" borderColor="subtle" paddingX="md" paddingY="sm">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          <Button key={`fold-${id}`} plain onPress={toggleFold(id)}>
            <Text size="caption" weight="semibold" color="inactive">
              {isFolded ? '▸' : '▾'} {title}
            </Text>
          </Button>
          {typeof right === 'string' ? (
            <Text size="caption" color="inactive" tabular wrap="truncate-end">
              {right}
            </Text>
          ) : (
            right
          )}
        </Box>
        {isFolded ? peek : body}
      </Box>
    )
  }
  const seg = <T extends string>(key: string, cur: T, v: T, label: string, set: (v: T) => Promise<unknown>) => (
    <Button key={`${key}-${v}`} plain onPress={() => set(v)}>
      <Text size="caption" weight={cur === v ? 'semibold' : 'regular'} color={cur === v ? undefined : 'inactive'} underline={cur === v}>
        {label}
      </Text>
    </Button>
  )

  // ── 1. 한도와 예측 ──
  const tile = (label: string, pct: number, sub: string | undefined, subTone?: Level, projected?: number) => {
    const lv = level(pct)
    return (
      <Box key={`t-${label}`} flexDirection="column" flexGrow={1} width={0} minWidth={12} gap={0}>
        <Text size="caption" color="inactive">
          {label}
        </Text>
        <Text size="title" weight="semibold" color={LEVEL_TEXT[lv]} tabular>
          {Math.round(pct)}%
        </Text>
        {isGui ? svg(meterSvg(pct, LEVEL_HEX[lv], projected), `${label} ${Math.round(pct)}%`, 10) : <Text color={LEVEL_TEXT[lv]}>{textMeter(pct, 10)}</Text>}
        {sub && (
          <Text size="caption" color={subTone ? (LEVEL_TEXT[subTone] ?? 'inactive') : 'inactive'} wrap="wrap">
            {sub}
          </Text>
        )}
      </Box>
    )
  }
  const verdicts: { text: string; tone: Level; label: string }[] = []
  const tiles = limits.map(l => {
    const f = fc[l.kind]
    const reset = l.resetsAt ? Date.parse(l.resetsAt) - now : NaN
    const v = forecastText(f, now)
    if (v) verdicts.push({ ...v, label: `${LIMIT_NAME[l.kind] ?? l.kind} 한도` })
    const projected = f?.peak ?? (f?.eta !== undefined ? 100 : undefined)
    return tile(`${LIMIT_NAME[l.kind] ?? l.kind} 한도`, l.pct, Number.isFinite(reset) ? `${spanText(reset)} 뒤 초기화` : undefined, undefined, projected)
  })
  if (s?.contextPct !== undefined) tiles.push(tile('컨텍스트', s.contextPct, s.contextPct >= 80 ? '곧 압축될 수 있어요' : undefined, s.contextPct >= 80 ? 'warn' : undefined))

  const rank = (t: Level) => ['ok', 'warn', 'danger'].indexOf(t)
  const worst = verdicts.reduce<(typeof verdicts)[number] | undefined>((w, v) => (!w || rank(v.tone) > rank(w.tone) ? v : w), undefined)
  const hasProjection = limits.some(l => fc[l.kind]?.eta !== undefined || fc[l.kind]?.peak !== undefined)
  const limitsCard = card(
    'limits',
    '한도',
    s ? `${hhmm(s.at)} 기준` : undefined,
    tiles.length > 0 ? (
      <Box flexDirection="column" gap="sm">
        <Box flexDirection="row" gap="md" flexWrap="wrap">
          {tiles}
        </Box>
        {verdicts.length > 0 && (
          <Box flexDirection="column" gap={0}>
            {verdicts.map(v => (
              <Text size="footnote" color={LEVEL_TEXT[v.tone] ?? 'inactive'} wrap="wrap">
                {v.tone === 'ok' ? '✓' : '⚠'} {v.label} · {v.text}
              </Text>
            ))}
          </Box>
        )}
        {hasProjection && (
          <Text size="caption" color="inactive" wrap="wrap">
            빗금은 지금 속도로 초기화 전까지 더 쓸 양이에요. 5시간 한도는 최근 1시간, 7일 한도는 최근 24시간 속도로 계산해요.
          </Text>
        )}
      </Box>
    ) : (
      <Text size="caption" color="inactive">
        첫 턴이 끝나면 한도와 컨텍스트가 보여요.
      </Text>
    ),
    limits.length > 0 ? (
      <Text size="caption" color={worst ? (LEVEL_TEXT[worst.tone] ?? 'inactive') : 'inactive'} wrap="truncate-end">
        {limits.map(l => `${LIMIT_NAME[l.kind] ?? l.kind} ${Math.round(l.pct)}%`).join(' · ')}
        {worst && worst.tone !== 'ok' ? ` — ${worst.text}` : ''}
      </Text>
    ) : undefined,
  )

  // ── 2. Claude 작업 ──
  let planCard: JSX.Element | undefined
  if (steps.length > 0) {
    const n = steps.length
    const completed = steps.filter(p => p.status === 'completed').length
    const upcoming = steps.find(p => p.status === 'pending')
    const isAllDone = completed === n
    planCard = card(
      'plan',
      'Claude 작업',
      <Box flexDirection="row" gap="sm" alignItems="center">
        <Text size="caption" color="inactive" tabular>
          {completed}/{n}
        </Text>
        <Button key="open-plan" plain onPress={() => $.ui.open({ id: PLAN_PANE, title: 'Claude 작업' })}>
          <Text size="caption" color="suggestion">
            자세히 보기 ↗
          </Text>
        </Button>
      </Box>,
      <Box flexDirection="column" gap="xs">
        {isGui ? svg(meterSvg((completed / n) * 100, isAllDone ? C_DONE : C_TODAY), `Claude 작업 ${completed}/${n}단계`, 10) : null}
        {isAllDone ? (
          <Text color="success">✓ 끝났어요 · {n}단계</Text>
        ) : (
          <Box flexDirection="column">
            <Text weight="semibold" wrap="wrap">
              {current ? `◐ ${current.content}` : '대기 중'}
            </Text>
            {upcoming && (
              <Text size="caption" color="inactive" wrap="truncate-end">
                다음 · {upcoming.content}
              </Text>
            )}
          </Box>
        )}
      </Box>,
      <Text size="caption" color={isAllDone ? 'success' : undefined} wrap="truncate-end">
        {isAllDone ? `✓ 끝났어요 · ${n}단계` : `◐ ${current?.content ?? '대기 중'}`}
      </Text>,
    )
  } else {
    // 작업 목록이 아직 없어도 카드는 둔다: 한 일을 보거나, 목록이 생기면 여기 뜬다는 걸 알 수 있게.
    // 목록 없이 일하는 세션(클라우드 등)은 이번 턴의 도구 호출을 대신 보여 준다.
    const doneN = d.doneLog.length
    const act0 = d.activity ?? { isWorking: false, since: 0, steps: [] }
    const actSteps = act0.steps
    const runStep = [...actSteps].reverse().find(st => st.state === 'run') ?? actSteps[actSteps.length - 1]
    planCard = card(
      'plan',
      'Claude 작업',
      <Button key="open-plan" plain onPress={() => $.ui.open({ id: PLAN_PANE, title: 'Claude 작업' })}>
        <Text size="caption" color="suggestion">
          자세히 보기 ↗
        </Text>
      </Button>,
      actSteps.length > 0 ? (
        <Box flexDirection="column" gap="xs">
          <Text size="caption" color={act0.isWorking ? 'claude' : 'inactive'} wrap="truncate-end">
            {act0.isWorking ? `◐ ${hhmm(act0.since)}부터 작업 중 · 작업 목록 없이 진행해서 하는 일을 바로 보여 줘요` : `마지막 턴에서 한 일${doneN > 0 ? ` · 이번 세션에 끝낸 단계 ${doneN}개` : ''}`}
          </Text>
          {actSteps.slice(-5).map(st => (
            <Box key={`act-${st.id}`} flexDirection="row" gap="sm">
              <Text size="caption" color={st.state === 'run' ? 'claude' : st.state === 'fail' ? 'error' : 'success'}>
                {st.state === 'run' ? '◐' : st.state === 'fail' ? '✕' : '✓'}
              </Text>
              <Text size="caption" color={st.state === 'run' ? undefined : 'inactive'} wrap="truncate-end">
                {st.text}
              </Text>
              <Text size="caption" color="inactive" tabular>
                {hhmm(st.at)}
              </Text>
            </Box>
          ))}
        </Box>
      ) : (
        <Text size="caption" color="inactive" wrap="wrap">
          {doneN > 0 ? `지금 진행 중인 작업 목록은 없어요 · 이번 세션에 끝낸 일 ${doneN}개` : 'Claude가 작업 목록을 만들거나 도구를 쓰기 시작하면 여기에 진행 상황이 떠요.'}
        </Text>
      ),
      act0.isWorking && runStep ? (
        <Text size="caption" color="claude" wrap="truncate-end">
          ◐ {runStep.text}
        </Text>
      ) : undefined,
    )
  }

  // ── 3. 요일별 사용량 + 모델 비중 ──
  const todayIdx = weekdayIndex(now)
  const mondayMs = now - todayIdx * DAY_MS
  const dayOf = (weekOffset: number, i: number) => localDay(mondayMs + (i - weekOffset * 7) * DAY_MS)
  const firstRecord = Object.keys(days).sort()[0] ?? ''
  const avgOf = (i: number) => {
    let sum = 0
    let cnt = 0
    for (let w = 1; w <= 4; w++) {
      const key = dayOf(w, i)
      // 기록이 시작된 뒤의 날은 안 쓴 날도 0으로 센다(쓴 날만 세면 평균이 부풀려진다).
      if (!firstRecord || key < firstRecord) continue
      sum += valueOf(days[key])
      cnt += 1
    }
    return cnt ? sum / cnt : 0
  }
  const off = view === 'last' ? 1 : 0
  const weekDays = (o: number, upto: number) => WEEKDAYS.slice(0, upto + 1).map((_, i) => days[dayOf(o, i)])
  // 보는 범위: 이번 주는 오늘까지, 지난주는 7일, 4주 평균은 지난 4주
  const scope: (DayUse | undefined)[] = view === 'avg' ? [1, 2, 3, 4].flatMap(w => weekDays(w, 6)) : view === 'last' ? weekDays(1, 6) : weekDays(0, todayIdx)

  // 프로젝트 순위(보는 범위에서 많이 쓴 순): 위 5개에 색을 주고 나머지는 하나로 묶는다.
  const firstDay: Record<string, string> = {}
  for (const day of Object.keys(days).sort()) for (const k of Object.keys(days[day]?.p ?? {})) firstDay[k] ??= day
  const projSum: Record<string, number> = {}
  let scopeAll = 0
  for (const u of scope) {
    if (!u) continue
    scopeAll += valueAll(u)
    for (const k of Object.keys((isCost ? u.p : u.pt) ?? {})) projSum[k] = (projSum[k] ?? 0) + projValue(u, k)
  }
  const ranked = Object.keys(projSum)
    .filter(k => projSum[k]! > 0)
    .sort((a, b) => projSum[b]! - projSum[a]!)
  if (pf && !ranked.includes(pf)) ranked.unshift(pf)
  const topKeys = ranked.slice(0, PROJ_COLORS.length)
  const projColor = (k: string) => PROJ_COLORS[topKeys.indexOf(k)] ?? PROJ_REST
  const nameOf = (k: string) => projLabel(k, names, firstDay[k])

  const partsOf = (u: DayUse | undefined, isToday: boolean): Bar['parts'] => {
    if (!u) return []
    if (pf) return [{ v: projValue(u, pf), color: projColor(pf), opacity: isToday ? 1 : 0.85 }]
    if (isCost) return MODEL_ORDER.filter(k => (u.mc?.[k] ?? 0) > 0).map(k => ({ v: u.mc[k]!, color: MODEL_COLOR[k]!, opacity: isToday ? 1 : 0.85 }))
    const c = isToday ? C_TODAY : C_ACCENT
    return [
      { v: fresh(u), color: c },
      { v: u.cr, color: c, opacity: 0.38 },
    ]
  }
  const tipOf = (key: string, wd: string, u: DayUse | undefined) => {
    const head = `${key.slice(5).replace('-', '/')} (${wd}) · ${show(valueOf(u))}`
    if (!u) return `${head} · 기록 없음`
    if (pf) return `${head} · ${nameOf(pf)} · 전체 ${show(valueAll(u))}`
    if (isCost) {
      const byModel = MODEL_ORDER.filter(k => (u.mc?.[k] ?? 0) > 0).map(k => `${k} ${usd(u.mc[k]!)}`)
      return `${head} — ${byModel.join(' · ')} · 토큰 ${fmt(total(u))}`
    }
    return `${head} — 새 입력 ${fmt(u.in + u.cw)} · 출력 ${fmt(u.out)} · 캐시 읽기 ${fmt(u.cr)}`
  }
  const bars: Bar[] = WEEKDAYS.map((wd, i) => {
    if (view === 'avg') {
      const v = avgOf(i)
      return { parts: [{ v, color: C_ACCENT }], tip: `${wd}요일 4주 평균 · ${show(v)}`, isEmpty: v === 0 }
    }
    const key = dayOf(off, i)
    const u = days[key]
    const isToday = off === 0 && i === todayIdx
    const ghost = valueOf(days[dayOf(off + 1, i)])
    return { parts: partsOf(u, isToday), ghost: ghost || undefined, isEmpty: !u, isMarked: isToday, tip: tipOf(key, wd, u) }
  })
  const sumOf = (list: (DayUse | undefined)[]) => list.reduce((a, u) => a + valueOf(u), 0)
  const thisSum = sumOf(weekDays(0, todayIdx))
  const lastSame = sumOf(weekDays(1, todayIdx))
  // 기록을 처음부터 읽는 중이면 값이 덜 모인 것이라 지난주 비교를 하지 않는다.
  const isReading = sc.busy && sc.role === 'scan'
  const delta = lastSame > 0 && !isReading ? Math.round(((thisSum - lastSame) / lastSame) * 100) : undefined
  const hasHistory = Object.keys(days).length > 0

  // 보는 범위의 모델 비중과 캐시 적중률
  const models: Record<string, number> = {}
  let inAll = 0
  let crAll = 0
  for (const u of scope) {
    if (!u) continue
    for (const [k, v] of Object.entries((isCost ? u.mc : u.m) ?? {})) models[k] = (models[k] ?? 0) + v
    inAll += u.in + u.cw + u.cr
    crAll += u.cr
  }
  const modelParts = MODEL_ORDER.filter(k => (models[k] ?? 0) > 0).map(k => ({ label: k, v: models[k]!, color: MODEL_COLOR[k]! }))
  const hitRate = inAll > 0 ? Math.round((100 * crAll) / inAll) : undefined

  // 프로젝트 비중: 위 5개 + 나머지(다른 프로젝트와 작업 폴더를 모르는 기록)
  type SharePart = { label: string; v: number; color: string; key?: string }
  const topSum = topKeys.reduce((a, k) => a + (projSum[k] ?? 0), 0)
  const projParts: SharePart[] = topKeys.filter(k => (projSum[k] ?? 0) > 0).map(k => ({ key: k, label: nameOf(k), v: projSum[k]!, color: projColor(k) }))
  if (scopeAll - topSum > scopeAll * 0.005) projParts.push({ label: ranked.length > topKeys.length ? `그 밖의 ${ranked.length - topKeys.length}곳` : '그 밖', v: scopeAll - topSum, color: PROJ_REST })
  const isProj = sb === 'project'
  const shareParts: SharePart[] = isProj ? projParts : modelParts
  const shareSum = shareParts.reduce((a, p) => a + p.v, 0) || 1
  const shareAlt = `${isProj ? '프로젝트' : '모델'}별 비중: ${shareParts.map(p => `${p.label} ${Math.round((100 * p.v) / shareSum)}%`).join(', ')}`
  const shareRow = (p: SharePart, i: number) => {
    const isOn = p.key !== undefined && p.key === pf
    const pct = (
      <Text size="caption" color="inactive" tabular>
        {Math.round((100 * p.v) / shareSum)}% · {show(p.v)}
      </Text>
    )
    return (
      <Box key={`mp-${i}`} flexDirection="row" gap="xs" alignItems="center">
        <Text color={p.color}>{isOn ? '◉' : '●'}</Text>
        {p.key !== undefined ? (
          <Button key={`pj-${i}`} plain onPress={() => act.setProjFilter(p.key!)}>
            <Text size="caption" weight={isOn ? 'semibold' : 'regular'} underline={isOn} wrap="truncate-end">
              {p.label}
            </Text>
          </Button>
        ) : (
          <Text size="caption" wrap="truncate-end">
            {p.label}
          </Text>
        )}
        {pct}
      </Box>
    )
  }

  let headline: string
  let sub: string
  if (view === 'this') {
    headline = show(thisSum)
    sub = delta !== undefined ? `이번 주 · 지난주 같은 기간보다 ${delta >= 0 ? '+' : ''}${delta}%` : isReading ? `이번 주 · 기록 읽는 중 ${sc.done}/${sc.files}` : '이번 주'
  } else if (view === 'last') {
    headline = show(sumOf(weekDays(1, 6)))
    sub = '지난주 합계'
  } else {
    headline = show(WEEKDAYS.reduce((a, _, i) => a + avgOf(i), 0) / 7)
    sub = '지난 4주 하루 평균'
  }
  if (pf) sub = `${nameOf(pf)}만 · ${sub}`
  const maxBar = Math.max(...bars.map(x => x.parts.reduce((a, p) => a + p.v, 0)), 1e-9)
  const legend =
    view === 'avg'
      ? '지난 4주 같은 요일의 평균'
      : pf
        ? '고른 프로젝트 몫만, 점선은 그 전 주 같은 요일'
        : isCost
        ? '색은 모델, 점선은 그 전 주 같은 요일'
        : '진한 부분은 새 입력·출력, 옅은 부분은 캐시 읽기, 점선은 그 전 주'

  const weekCard = card(
    'week',
    '요일별 사용량',
    <Box flexDirection="row" gap="sm">
      {seg('w', view, 'this' as WeekView, '이번 주', act.setWeek)}
      {seg('w', view, 'last' as WeekView, '지난주', act.setWeek)}
      {seg('w', view, 'avg' as WeekView, '4주 평균', act.setWeek)}
    </Box>,
    !hasHistory ? (
      <Text size="caption" color="inactive">
        {sc.role === 'follow'
          ? '다른 세션이 대화 기록을 읽는 중이에요.'
          : sc.busy
            ? `대화 기록을 읽는 중이에요 (${sc.done}/${sc.files})`
            : sc.at !== undefined
              ? '이 컴퓨터에는 아직 최근 35일의 대화 기록이 없어요. 이 세션이 쌓이면 보여요.'
              : '대화 기록을 찾는 중이에요.'}
      </Text>
    ) : (
      <Box flexDirection="column" gap="sm">
        <Box flexDirection="row" justifyContent="space-between" alignItems="flex-end" gap="sm">
          <Box flexDirection="row" alignItems="flex-end" gap="sm" flexShrink={1}>
            <Text size="title" weight="semibold" tabular>
              {headline}
            </Text>
            <Text size="footnote" color={delta !== undefined && view === 'this' && delta > 30 ? 'warning' : 'inactive'} wrap="wrap">
              {sub}
            </Text>
          </Box>
          <Box flexDirection="row" gap="sm">
            {seg('m', mt, 'cost' as Metric, 'API 환산', act.setMetric)}
            {seg('m', mt, 'tokens' as Metric, '토큰', act.setMetric)}
          </Box>
        </Box>
        {isGui ? (
          <Box flexDirection="column" gap="xs">
            {svg(barsSvg(bars, 92), `${view === 'avg' ? '4주 요일 평균' : view === 'last' ? '지난주' : '이번 주'} 요일별 ${isCost ? 'API 환산 비용' : '토큰'}`, 92, true)}
            <Box flexDirection="row">
              {WEEKDAYS.map((wd, i) => (
                <Box flexGrow={1} width={0} alignItems="center">
                  <Text
                    size="caption"
                    weight={view === 'this' && i === todayIdx ? 'semibold' : 'regular'}
                    color={view === 'this' && i === todayIdx ? 'claude' : 'inactive'}
                  >
                    {wd}
                  </Text>
                </Box>
              ))}
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column">
            {bars.map((b, i) => {
              const v = b.parts.reduce((a, p) => a + p.v, 0)
              const label = show(v)
              const room = Math.max(4, width - cellWidth(WEEKDAYS[i]!) - cellWidth(label) - 4)
              return (
                <Text tabular color={view === 'this' && i === todayIdx ? 'claude' : undefined}>
                  {WEEKDAYS[i]} {'█'.repeat(Math.round((room * v) / maxBar)) || '·'} {label}
                </Text>
              )
            })}
          </Box>
        )}
        {hasHistory && (
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
              <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
                <Text size="caption" weight="medium">
                  비중
                </Text>
                {seg('sb', sb, 'model' as ShareBy, '모델', act.setShareBy)}
                {seg('sb', sb, 'project' as ShareBy, '프로젝트', act.setShareBy)}
              </Box>
              {isGui && (
                <Box flexDirection="row" gap="sm" alignItems="center">
                  {seg('sv', sv, 'bar' as ShareView, '막대', act.setShareView)}
                  {seg('sv', sv, 'donut' as ShareView, '도넛', act.setShareView)}
                </Box>
              )}
            </Box>
            {shareParts.length === 0 ? (
              <Text size="caption" color="inactive" wrap="wrap">
                이 기간에는 아직 사용량이 없어요. 다른 기간을 고르면 비중이 보여요.
              </Text>
            ) : isGui && sv === 'donut' ? (
              <Box flexDirection="row" gap="lg" alignItems="center">
                {svg(donutSvg(shareParts), shareAlt, 100, true, 100)}
                <Box flexDirection="column" gap="xs" flexShrink={1}>
                  {shareParts.map(shareRow)}
                </Box>
              </Box>
            ) : (
              <Box flexDirection="column" gap="xs">
                {isGui && shareParts.length > 0 && svg(shareSvg(shareParts), shareAlt, 10, true)}
                <Box flexDirection="column" gap="xs">
                  {shareParts.map(shareRow)}
                </Box>
              </Box>
            )}
            {hitRate !== undefined && !isProj && (
              <Text size="caption" color="inactive" tabular>
                캐시 적중 {hitRate}%
              </Text>
            )}
            {isProj && (
              <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
                <Text size="caption" color="inactive" wrap="wrap">
                  {shareParts.length === 0
                    ? '프로젝트별 기록을 모으는 중이에요.'
                    : pf
                      ? `${nameOf(pf)}만 막대에 보여요.`
                      : '이름을 누르면 그 프로젝트만 막대로 봐요. 폴더 없이 연 세션은 세션마다 따로 셉니다.'}
                </Text>
                {pf && (
                  <Button key="pj-all" plain onPress={() => act.setProjFilter(pf)}>
                    <Text size="caption" color="suggestion">
                      전체 보기
                    </Text>
                  </Button>
                )}
              </Box>
            )}
          </Box>
        )}
        <Text size="caption" color="inactive" wrap="wrap">
          {legend}
          {isCost ? ' · API 가격으로 환산한 추정치라 구독 한도와 똑같이 깎이진 않아요' : ''} · 이 컴퓨터의 Claude Code 세션 기준
          {isReading ? ` · 기록 읽는 중 ${sc.done}/${sc.files}(다 읽으면 값이 맞춰져요)` : ''}
        </Text>
      </Box>
    ),
    hasHistory ? (
      <Text size="caption" color="inactive" tabular>
        이번 주 {show(thisSum)}
        {delta !== undefined ? ` · 지난주 대비 ${delta >= 0 ? '+' : ''}${delta}%` : ''}
      </Text>
    ) : undefined,
  )

  // ── 4. 이번 세션 ──
  const recent = tlist.slice(-24)
  // 턴 수와 합계는 따로 더해 둔 값(막대 기록은 최근 60턴뿐이다)
  const ts = d.turnSum.n >= tlist.length ? d.turnSum : { n: tlist.length, input: tlist.reduce((a, t) => a + t.input, 0), cache: tlist.reduce((a, t) => a + t.cache, 0), output: tlist.reduce((a, t) => a + t.output, 0) }
  const turnN = ts.n
  const sumIn = ts.input
  const sumCache = ts.cache
  const sumOut = ts.output
  const firstNo = turnN - recent.length + 1
  const peak = recent.reduce((m, t) => Math.max(m, t.input + t.cache + t.output), 0)
  const model = modelLabel(ev.model)
  // 세션 비용(엔진 집계)에는 하위 에이전트 몫이 들어 있다: 메인과 에이전트로 나눠 보여 준다.
  // 목록에서 치운 에이전트(gone)도 이번 세션 합계에는 넣는다.
  const agentN = arows.length + gone.n
  const agentUsd = arows.reduce((a, r) => a + (r.usd ?? 0), 0) + gone.usd
  const agentTok = arows.reduce((a, r) => a + r.tokens, 0) + gone.tokens
  const agentSplit =
    agentN === 0
      ? undefined
      : s?.costUsd !== undefined && agentUsd > 0
        ? `메인 ${usd(Math.max(0, s.costUsd - agentUsd))} + 하위 에이전트 ${agentN}개 ${usd(agentUsd)} (에이전트 토큰 ${fmt(agentTok)}은 위 토큰에 안 들어가요)`
        : `하위 에이전트 ${agentN}개 · 토큰 ${fmt(agentTok)} (위 토큰에 안 들어가요)`
  // 이 세션이 속한 프로젝트의 이번 주 합계(폴더 없이 연 세션은 이 세션 자체)
  const cpWeek = cp ? weekDays(0, todayIdx).reduce((a, u) => a + projValue(u, cp), 0) : 0
  const cpLine =
    cpWeek > 0
      ? `${cp.startsWith('s:') ? '이 세션(폴더 없음)' : `이 프로젝트(${nameOf(cp)})`} 이번 주 ${show(cpWeek)} · 오늘 ${show(projValue(days[localDay(now)], cp))}${scopeAll > 0 && view === 'this' ? ` · 전체의 ${Math.round((100 * cpWeek) / scopeAll)}%` : ''}`
      : undefined
  const sessionRight = [model, `${turnN}턴`, s?.costUsd !== undefined ? usd(s.costUsd) : undefined].filter(Boolean).join(' · ')
  const sessionCard =
    tlist.length > 0
      ? card(
          'session',
          '이번 세션',
          sessionRight,
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row" alignItems="flex-end" gap="sm">
              <Text size="title" weight="semibold" tabular>
                {fmt(sumIn + sumCache + sumOut)}
              </Text>
              <Text size="footnote" color="inactive">
                토큰
              </Text>
            </Box>
            <Text size="caption" color="inactive" tabular wrap="wrap">
              업무판이 켜진 뒤 {turnN}턴 · 새 입력 {fmt(sumIn)} · 출력 {fmt(sumOut)} · 캐시 읽기 {fmt(sumCache)}
            </Text>
            {s?.costUsd !== undefined && (
              <Text size="caption" color="inactive" tabular wrap="wrap">
                세션을 처음 연 뒤 전체 API 환산 {usd(s.costUsd)} (Claude Code가 알려 준 값 · 위 토큰보다 범위가 넓어요)
              </Text>
            )}
            {agentSplit && (
              <Text size="caption" color="inactive" tabular wrap="wrap">
                {agentSplit}
              </Text>
            )}
            {cpLine && (
              <Text size="caption" color="inactive" tabular wrap="wrap">
                {cpLine}
              </Text>
            )}
            {isGui &&
              svg(
                barsSvg(
                  recent.map((t, i) => ({
                    parts: [
                      { v: t.input + t.output, color: C_ACCENT },
                      { v: t.cache, color: C_CACHE, opacity: 0.45 },
                    ],
                    tip: `${firstNo + i}턴 · 새 입력 ${fmt(t.input)} · 출력 ${fmt(t.output)} · 캐시 읽기 ${fmt(t.cache)}`,
                  })),
                  56,
                ),
                `이번 세션 턴별 토큰, 최대 ${fmt(peak)}`,
                56,
                true,
              )}
            {isGui && (
              <Box flexDirection="row" justifyContent="space-between">
                <Text size="caption" color="inactive" tabular>
                  {firstNo}턴
                </Text>
                <Text size="caption" color="inactive" tabular>
                  최대 {fmt(peak)}
                </Text>
                <Text size="caption" color="inactive" tabular>
                  {turnN}턴
                </Text>
              </Box>
            )}
          </Box>,
          <Text size="caption" color="inactive" tabular>
            {fmt(sumIn + sumCache + sumOut)} 토큰
          </Text>,
        )
      : s?.costUsd !== undefined
        ? // 업무판이 켜진 뒤 끝난 턴이 아직 없다(설치 직후 등): 엔진이 알려 준 비용만 먼저 보여 준다.
          card(
            'session',
            '이번 세션',
            [model, usd(s.costUsd)].filter(Boolean).join(' · '),
            <Box flexDirection="column" gap="xs">
              <Text size="title" weight="semibold" tabular>
                {usd(s.costUsd)}
              </Text>
              <Text size="caption" color="inactive" wrap="wrap">
                API 환산 비용{s.contextPct !== undefined ? ` · 컨텍스트 ${Math.round(s.contextPct)}%` : ''} · 턴별 토큰은 업무판이 켜진 뒤 끝난 턴부터 쌓여요.
              </Text>
              {agentSplit && (
                <Text size="caption" color="inactive" tabular wrap="wrap">
                  {agentSplit}
                </Text>
              )}
              {cpLine && (
                <Text size="caption" color="inactive" tabular wrap="wrap">
                  {cpLine}
                </Text>
              )}
            </Box>,
            <Text size="caption" color="inactive" tabular>
              {usd(s.costUsd)}
            </Text>,
          )
        : // 아직 끝난 턴도 비용 정보도 없을 때도 카드는 둔다.
          card(
            'session',
            '이번 세션',
            model || '대기 중',
            <Text size="caption" color="inactive" wrap="wrap">
              첫 턴이 끝나면 턴별 토큰과 API 환산 비용이 여기에 쌓여요.
            </Text>,
            undefined,
          )

  // ── 5. 에이전트·백그라운드 ──
  const live = arows.filter(isLive)
  // 끝난 에이전트는 30분 안쪽 것만 최근 5개 보여 준다. 나머지는 합계에만 남는다.
  const allDone = arows.filter(r => !isLive(r))
  const finished = allDone.filter(r => now - (r.end ?? r.start) <= RECENT_MS).slice(-5).reverse()
  const hiddenDone = allDone.length - finished.length
  const bgList = bg?.list ?? []
  // 실행 중인 것: 워크플로별로 묶고, 묶음 안에서는 부모 아래로 들여 쓴다. 너무 많으면 앞의 8개만.
  const liveGroups: { wf?: string; items: { row: AgentRow; depth: number }[] }[] = []
  let shownLive = 0
  for (const wf of [undefined, ...new Set(live.map(r => r.wf).filter((x): x is string => !!x))]) {
    const items = treeOf(live.filter(r => r.wf === wf)).slice(0, Math.max(0, 8 - shownLive))
    if (items.length === 0) continue
    shownLive += items.length
    liveGroups.push({ wf, items })
  }
  const totals = modelTotals(arows)
  for (const [k, v] of Object.entries(gone.mc)) totals[k] = (totals[k] ?? 0) + v
  const agentModels = MODEL_ORDER.map(k => [k, totals[k] ?? 0] as const).filter(([, v]) => v > 0.005)
  const MARK: Record<AgentState, { icon: string; color: 'claude' | 'inactive' | 'success' | 'error' | 'warning' }> = {
    run: { icon: '◐', color: 'claude' },
    wait: { icon: '◌', color: 'warning' },
    done: { icon: '✓', color: 'success' },
    fail: { icon: '✕', color: 'error' },
    stop: { icon: '■', color: 'inactive' },
  }
  const agentLine = (r: AgentRow, depth = 0) => {
    const m = MARK[r.state]
    const pad = depth <= 0 ? 0 : depth === 1 ? 'md' : depth === 2 ? 'lg' : 'xl'
    const isOn = isLive(r)
    // 윗줄은 하는 일과 경과 시간만, 아랫줄에 종류·모델·토큰·비용: 좁은 패널에서도 줄이 꺾이지 않게
    const facts = [
      r.wfIdx !== undefined ? `#${r.wfIdx}` : undefined,
      r.type,
      modelLabel(r.model),
      r.tokens > 0 ? `${fmt(r.tokens)} 토큰` : undefined,
      r.usd ? usd(r.usd) : undefined,
      r.state === 'wait' ? '기다리는 중' : r.state === 'fail' ? '실패' : r.state === 'stop' ? '멈춤' : undefined,
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <Box key={`ag-${r.id}`} flexDirection="column" gap={0} paddingLeft={pad}>
        <Box flexDirection="row" justifyContent="space-between" gap="sm">
          <Box flexDirection="row" gap="xs" flexShrink={1}>
            {depth > 0 && <Text color="inactive">└</Text>}
            {r.model && family(r.model) && <Text color={MODEL_COLOR[family(r.model)!] ?? undefined}>●</Text>}
            <Text color={m.color}>{m.icon}</Text>
            <Text weight={isOn ? 'semibold' : 'regular'} color={isOn ? undefined : 'inactive'} wrap="truncate-end">
              {r.desc}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text size="caption" color="inactive" tabular>
              {elapsedText((r.end ?? now) - r.start)}
            </Text>
          </Box>
        </Box>
        <Box paddingLeft="lg" flexDirection="column" gap={0}>
          <Text size="caption" color="inactive" tabular wrap="truncate-end">
            {facts}
          </Text>
          {isOn && r.label && (
            <Text size="caption" color="inactive" wrap="truncate-end">
              {r.label}
            </Text>
          )}
        </Box>
      </Box>
    )
  }
  const agentsCard =
    agentN > 0 || bgList.length > 0
      ? card(
          'agents',
          '에이전트·백그라운드',
          live.length > 0 ? `${live.length}개 실행 중` : bgList.length > 0 ? `백그라운드 ${bgList.length}개` : '모두 끝났어요',
          <Box flexDirection="column" gap="sm">
            {live.length > 0 && (
              <Box flexDirection="column" gap="xs">
                {liveGroups.map(g => (
                  <Box key={`wf-${g.wf ?? 'main'}`} flexDirection="column" gap="xs">
                    {g.wf && (
                      <Text size="caption" weight="medium" color="inactive">
                        워크플로 {g.wf.length > 14 ? `${g.wf.slice(0, 14)}…` : g.wf} · {g.items.length}개
                      </Text>
                    )}
                    {g.items.map(x => agentLine(x.row, x.depth))}
                  </Box>
                ))}
                {live.length > shownLive && (
                  <Text size="caption" color="inactive">
                    외 {live.length - shownLive}개 실행 중
                  </Text>
                )}
              </Box>
            )}
            {allDone.length > 0 && (
              <Box flexDirection="column" gap="xs">
                <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
                  <Text size="caption" weight="medium" color="inactive">
                    {finished.length > 0 ? '최근 끝난 에이전트' : '30분 안에 끝난 에이전트는 없어요'}
                  </Text>
                  <Button key="ag-clear" plain onPress={act.clearAgents}>
                    <Text size="caption" color="suggestion">
                      끝난 목록 비우기
                    </Text>
                  </Button>
                </Box>
                {finished.map(r => agentLine(r))}
                {hiddenDone > 0 && (
                  <Text size="caption" color="inactive">
                    그 전에 끝난 {hiddenDone}개는 아래 합계에만 들어 있어요
                  </Text>
                )}
              </Box>
            )}
            {bgList.length > 0 && (
              <Box flexDirection="column" gap="xs">
                <Text size="caption" weight="medium" color="inactive">
                  백그라운드 작업 · {hhmm(bg!.at)} 턴 끝 기준
                </Text>
                {bgList.map(t => (
                  <Box key={`bg-${t.id}`} flexDirection="row" gap="xs">
                    <Text color="suggestion">▸</Text>
                    <Text size="caption" color="inactive">
                      {BG_NAME[t.type] ?? t.type}
                    </Text>
                    <Box flexShrink={1}>
                      <Text wrap="truncate-end">{t.desc}</Text>
                    </Box>
                  </Box>
                ))}
              </Box>
            )}
            {agentN > 0 && (
              <Box flexDirection="column" gap={0}>
                <Text size="caption" color="inactive" wrap="wrap">
                  이번 세션 하위 에이전트 {agentN}개 · {fmt(agentTok)} 토큰{agentUsd > 0 ? ` · API 환산 ${usd(agentUsd)}` : ''}
                </Text>
                {agentModels.length > 0 && (
                  <Box flexDirection="row" gap="md" flexWrap="wrap">
                    {agentModels.map(([k, v]) => (
                      <Box key={`am-${k}`} flexDirection="row" gap="xs" alignItems="center">
                        <Text color={MODEL_COLOR[k]}>●</Text>
                        <Text size="caption">{k}</Text>
                        <Text size="caption" color="inactive" tabular>
                          {usd(v)}
                        </Text>
                      </Box>
                    ))}
                  </Box>
                )}
              </Box>
            )}
          </Box>,
          <Text size="caption" color={live.length > 0 ? 'claude' : 'inactive'} wrap="truncate-end">
            {live.length > 0
              ? `◐ ${live.length}개 실행 중 · ${live.map(r => r.desc).join(', ')}`
              : `${agentN > 0 ? `에이전트 ${agentN}개 끝남${agentUsd > 0 ? ` · ${usd(agentUsd)}` : ''}` : ''}${agentN > 0 && bgList.length > 0 ? ' · ' : ''}${bgList.length > 0 ? `백그라운드 ${bgList.length}개` : ''}`}
          </Text>,
        )
      : // 아직 없어도 카드는 둔다(기능이 사라진 것처럼 보이지 않게).
        card(
          'agents',
          '에이전트·백그라운드',
          '없음',
          <Text size="caption" color="inactive" wrap="wrap">
            이번 세션에는 아직 하위 에이전트나 백그라운드 작업이 없어요. 생기면 여기에 진행 상황과 비용이 떠요.
          </Text>,
          undefined,
        )

  // 시간이 UTC로 나오는데 따로 정하지 않았으면(클라우드 컴퓨터 등) 알려 준다.
  const tzNow = tzOffsetMin(now)
  const tzNote = d.tz ? `${d.tz} · ` : tzNow === 0 ? 'UTC 기준(/board tz +9) · ' : ''

  // ── 바닥줄: 새로고침과 HUD 켜고 끄기 ──
  const upd = d.upd ?? { state: 'idle', latest: '', msg: '' }
  const updLabel =
    upd.state === 'checking'
      ? '확인 중…'
      : upd.state === 'available'
        ? `↑ v${upd.latest} 업데이트`
        : upd.state === 'updating'
          ? '업데이트 중…'
          : upd.state === 'done'
            ? '다시 시작하면 적용'
            : '업데이트 확인'
  const footer = (
    <Box key="footer" flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingX="xs">
      <Text size="caption" color="inactive" wrap="truncate-end">
        {d.version ? `업무판 v${d.version} · ` : ''}
        {tzNote}
        {sc.role === 'follow' ? `다른 세션이 읽은 기록${sc.at ? ` · ${hhmm(sc.at)}` : ''}` : sc.at ? `기록 확인 ${hhmm(sc.at)}` : '기록 준비 중'}
      </Text>
      <Box flexDirection="row" gap="md">
        <Button key="refresh" plain onPress={act.refresh}>
          <Text size="caption" color="suggestion">
            ↻ 새로고침
          </Text>
        </Button>
        <Button key="hud-toggle" plain onPress={() => act.setHud(!isHudOn)}>
          <Text size="caption" color="suggestion">
            {isHudOn ? 'HUD 끄기' : 'HUD 켜기'}
          </Text>
        </Button>
        <Button key="upd" plain onPress={() => (upd.state === 'available' ? act.runUpdate() : upd.state === 'checking' || upd.state === 'updating' || upd.state === 'done' ? undefined : act.checkUpdate())}>
          <Text size="caption" color={upd.state === 'available' ? 'claude' : upd.state === 'done' ? 'success' : 'suggestion'} weight={upd.state === 'available' ? 'semibold' : undefined}>
            {updLabel}
          </Text>
        </Button>
      </Box>
    </Box>
  )
  const updLine =
    upd.msg !== '' ? (
      <Text key="upd-msg" size="caption" color={upd.state === 'error' ? 'warning' : upd.state === 'done' || upd.state === 'latest' ? 'success' : 'inactive'} wrap="wrap">
        {upd.msg}
      </Text>
    ) : undefined

  // 진행 중인 작업이 있으면 맨 위, 끝났으면 한도 아래
  const isPlanActive = steps.some(p => p.status !== 'completed') || (steps.length === 0 && !!d.activity?.isWorking)
  return (
    <Box flexDirection="column" gap="md">
      {d.oldMod && (
        <Text key="old-mod" size="caption" color="warning" wrap="wrap">
          ⚠ 예전 이름의 업무판(work-board)이 같이 켜져 있어서 패널·HUD가 두 벌일 수 있어요. 터미널에서 claude plugin uninstall work-board 로 지워 주세요.
        </Text>
      )}
      {isPlanActive && planCard}
      {live.length > 0 && agentsCard}
      {limitsCard}
      {!isPlanActive && planCard}
      {weekCard}
      {sessionCard}
      {live.length === 0 && agentsCard}
      {footer}
      {updLine}
    </Box>
  )
}
