import type { EngineInterface, RenderInput } from 'claude-code'

import type { DayUse, DoneStep, Env, Forecast, Metric, PlanItem, ScanState, Snapshot, TurnTok, WeekView } from '../types'
import { forecastText } from './limits'
import { barsSvg, meterSvg, shareSvg, textMeter, type Bar } from './svg'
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
  localDay,
  MODEL_COLOR,
  MODEL_ORDER,
  modelLabel,
  PLAN_PANE,
  spanText,
  total,
  usd,
  weekdayIndex,
  whenText,
  WEEKDAYS,
} from './util'

export type PaneActions = {
  refresh: () => Promise<void>
  setHud: (isOn: boolean) => Promise<void>
  setMetric: (m: Metric) => Promise<void>
  setWeek: (v: WeekView) => Promise<void>
  toggleFold: (id: string) => Promise<void>
}

export type PaneData = {
  now: number
  plan: PlanItem[]
  doneLog: DoneStep[]
  turns: TurnTok[]
  usage: Record<string, DayUse>
  scanState: ScanState
  snap: Snapshot | null
  forecast: Record<string, Forecast>
  env: Env
  week: WeekView
  metric: Metric
  hudOn: boolean
  folded: string[]
}

// ── Claude 작업 상세 창 ──

export function renderPlanPane($: EngineInterface, e: RenderInput<'Pane'>, steps: PlanItem[], log: DoneStep[]): JSX.Element {
  const { Box, Text } = $.ui.resolve(e)
  const doing = steps.filter(p => p.status === 'in_progress')
  const todo = steps.filter(p => p.status === 'pending')
  const doneList = [...log].reverse()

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
        ) : (
          empty('지금 진행 중인 단계가 없어요.')
        ),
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
        doneList.length ? (
          <Box flexDirection="column" gap="xs">
            {doneList.map(d => (
              <Box flexDirection="row" gap="sm" justifyContent="space-between">
                <Box flexShrink={1}>
                  <Text wrap="wrap" color="inactive">
                    ● {d.content}
                  </Text>
                </Box>
                <Text size="caption" color="inactive" tabular>
                  {hhmm(d.at)}
                </Text>
              </Box>
            ))}
          </Box>
        ) : (
          empty('이번 세션에서 끝낸 단계가 아직 없어요.')
        ),
      )}
    </Box>
  )
}

// ── 메인 패널 ──

export function renderMainPane($: EngineInterface, e: RenderInput<'Pane'>, d: PaneData, act: PaneActions): JSX.Element {
  const { Box, Text, Button } = $.ui.resolve(e)
  const isGui = e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile'
  let svg: (source: string, alt: string, height: number, isInteractive?: boolean) => JSX.Element | null = () => null
  if (e.surface === 'desktop' || e.surface === 'vscode' || e.surface === 'mobile') {
    const { Svg } = $.ui.resolve(e)
    svg = (source, alt, height, isInteractive) =>
      isInteractive ? <Svg source={source} alt={alt} height={height} isInteractive /> : <Svg source={source} alt={alt} height={height} />
  }
  const width = e.props.bodyColumns ?? 40
  const { now, plan: steps, turns: tlist, usage: days, scanState: sc, snap: s, forecast: fc, env: ev, week: view, metric: mt, hudOn: isHudOn, folded: foldedList } = d

  const limits = [...(s?.limits ?? [])].sort((a, b) => LIMIT_ORDER.indexOf(a.kind) - LIMIT_ORDER.indexOf(b.kind))
  const current = steps.find(p => p.status === 'in_progress')
  const isCost = mt === 'cost'
  const valueOf = (u: DayUse | undefined) => (isCost ? (u?.c ?? 0) : total(u))
  const show = (v: number) => (isCost ? usd(v) : fmt(v))

  // 접힌 위젯: 한눈에 보는 두 줄
  if (e.props.placement === 'widget') {
    const top = limits.reduce<{ kind: string; pct: number } | undefined>((m, x) => (!m || x.pct > m.pct ? x : m), undefined)
    const eta = top ? fc[top.kind]?.eta : undefined
    const today = days[localDay(now)]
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
  }

  // ── 3. 요일별 사용량 + 모델 비중 ──
  const todayIdx = weekdayIndex(now)
  const mondayMs = now - todayIdx * DAY_MS
  const dayOf = (weekOffset: number, i: number) => localDay(mondayMs + (i - weekOffset * 7) * DAY_MS)
  const avgOf = (i: number) => {
    let sum = 0
    let cnt = 0
    for (let w = 1; w <= 4; w++) {
      const u = days[dayOf(w, i)]
      if (u) {
        sum += valueOf(u)
        cnt += 1
      }
    }
    return cnt ? sum / cnt : 0
  }
  const off = view === 'last' ? 1 : 0
  const partsOf = (u: DayUse | undefined, isToday: boolean): Bar['parts'] => {
    if (!u) return []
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
  const weekDays = (o: number, upto: number) => WEEKDAYS.slice(0, upto + 1).map((_, i) => days[dayOf(o, i)])
  const sumOf = (list: (DayUse | undefined)[]) => list.reduce((a, u) => a + valueOf(u), 0)
  const thisSum = sumOf(weekDays(0, todayIdx))
  const lastSame = sumOf(weekDays(1, todayIdx))
  const delta = lastSame > 0 ? Math.round(((thisSum - lastSame) / lastSame) * 100) : undefined
  const hasHistory = Object.keys(days).length > 0

  // 보는 범위의 모델 비중과 캐시 적중률
  const scope: (DayUse | undefined)[] = view === 'avg' ? [1, 2, 3, 4].flatMap(w => weekDays(w, 6)) : view === 'last' ? weekDays(1, 6) : weekDays(0, todayIdx)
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
  const modelSum = modelParts.reduce((a, p) => a + p.v, 0)
  const hitRate = inAll > 0 ? Math.round((100 * crAll) / inAll) : undefined

  let headline: string
  let sub: string
  if (view === 'this') {
    headline = show(thisSum)
    sub = delta !== undefined ? `이번 주 · 지난주 같은 기간보다 ${delta >= 0 ? '+' : ''}${delta}%` : '이번 주'
  } else if (view === 'last') {
    headline = show(sumOf(weekDays(1, 6)))
    sub = '지난주 합계'
  } else {
    headline = show(WEEKDAYS.reduce((a, _, i) => a + avgOf(i), 0) / 7)
    sub = '지난 4주 하루 평균'
  }
  const maxBar = Math.max(...bars.map(x => x.parts.reduce((a, p) => a + p.v, 0)), 1e-9)
  const legend =
    view === 'avg'
      ? '지난 4주 같은 요일의 평균'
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
        {sc.role === 'follow' ? '다른 세션이 대화 기록을 읽는 중이에요.' : sc.busy ? `대화 기록을 읽는 중이에요 (${sc.done}/${sc.files})` : '대화 기록을 찾는 중이에요.'}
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
        {modelParts.length > 0 && (
          <Box flexDirection="column" gap="xs">
            <Box flexDirection="row" justifyContent="space-between">
              <Text size="caption" weight="medium">
                모델별 비중
              </Text>
              {hitRate !== undefined && (
                <Text size="caption" color="inactive" tabular>
                  캐시 적중 {hitRate}%
                </Text>
              )}
            </Box>
            {isGui && svg(shareSvg(modelParts), `모델별 비중: ${modelParts.map(p => `${p.label} ${Math.round((100 * p.v) / modelSum)}%`).join(', ')}`, 10, true)}
            <Box flexDirection="row" gap="md" flexWrap="wrap">
              {modelParts.map(p => (
                <Box key={`mp-${p.label}`} flexDirection="row" gap="xs" alignItems="center">
                  <Text color={p.color}>●</Text>
                  <Text size="caption">{p.label}</Text>
                  <Text size="caption" color="inactive" tabular>
                    {Math.round((100 * p.v) / modelSum)}% · {show(p.v)}
                  </Text>
                </Box>
              ))}
            </Box>
          </Box>
        )}
        <Text size="caption" color="inactive" wrap="wrap">
          {legend}
          {isCost ? ' · API 가격으로 환산한 추정치라 구독 한도와 똑같이 깎이진 않아요' : ''} · 이 PC의 Claude Code 세션 기준
          {sc.busy && sc.role === 'scan' ? ` · 기록 읽는 중 ${sc.done}/${sc.files}` : ''}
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
  const sumIn = tlist.reduce((a, t) => a + t.input, 0)
  const sumCache = tlist.reduce((a, t) => a + t.cache, 0)
  const sumOut = tlist.reduce((a, t) => a + t.output, 0)
  const firstNo = tlist.length - recent.length + 1
  const peak = recent.reduce((m, t) => Math.max(m, t.input + t.cache + t.output), 0)
  const model = modelLabel(ev.model)
  const sessionRight = [model, `${tlist.length}턴`, s?.costUsd !== undefined ? usd(s.costUsd) : undefined].filter(Boolean).join(' · ')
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
              새 입력 {fmt(sumIn)} · 출력 {fmt(sumOut)} · 캐시 읽기 {fmt(sumCache)}
              {s?.costUsd !== undefined ? ` · API 환산 $${s.costUsd.toFixed(2)}` : ''}
            </Text>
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
                  {tlist.length}턴
                </Text>
              </Box>
            )}
          </Box>,
          <Text size="caption" color="inactive" tabular>
            {fmt(sumIn + sumCache + sumOut)} 토큰
          </Text>,
        )
      : undefined

  // ── 바닥줄: 새로고침과 HUD 켜고 끄기 ──
  const footer = (
    <Box key="footer" flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingX="xs">
      <Text size="caption" color="inactive" wrap="truncate-end">
        {sc.role === 'follow' ? '다른 세션이 읽은 기록' : sc.at ? `기록 확인 ${hhmm(sc.at)}` : '기록 준비 중'}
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
      </Box>
    </Box>
  )

  // 진행 중인 작업이 있으면 맨 위, 끝났으면 한도 아래
  const isPlanActive = steps.some(p => p.status !== 'completed')
  return (
    <Box flexDirection="column" gap="md">
      {isPlanActive && planCard}
      {limitsCard}
      {!isPlanActive && planCard}
      {weekCard}
      {sessionCard}
      {footer}
    </Box>
  )
}
