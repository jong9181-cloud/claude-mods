import type { EngineInterface, RenderInput } from 'claude-code'

import type { AgentRow, Env, Forecast, PlanItem, Snapshot } from '../types'
import { isLive } from './agents'
import { cellWidth, LEVEL_TEXT, level, LIMIT_NAME, LIMIT_ORDER, modelLabel, PANE, spanText, whenText } from './util'

// 입력창 위 HUD 한 줄:
// ◆ Opus 5.5 │ ⎇ main ●3 ↑1 │ 컨텍스트 26% │ 7일 87% · 2일 5시간 ⚠ 목 03:10 소진 │ 5시간 12% · 3시간 4분 │ ◐ 작업 3/5 │ ⚙ 에이전트 2
// 좁으면 prio가 큰 것부터 뺀다. 누르면 업무판이 열린다.

type Color = 'claude' | 'inactive' | 'warning' | 'error' | 'success' | 'suggestion' | undefined
type Seg = { text: string; color?: Color; isBold?: boolean }
type Item = { key: string; prio: number; segs: Seg[] }

const SEP = ' │ '

export type HudData = { now: number; snap: Snapshot | null; forecast: Record<string, Forecast>; env: Env; plan: PlanItem[]; agents: AgentRow[] }

export function renderHud($: EngineInterface, e: RenderInput<'AbovePrompt'>, d: HudData): JSX.Element | null {
  if (e.props.hasSurvey || e.props.maxRows < 1) return null
  const { Box, Text, Button } = $.ui.resolve(e)
  const { now, snap: s, forecast: fc, env: ev, plan: steps } = d

  const items: Item[] = []
  const model = modelLabel(ev.model)
  if (model) items.push({ key: 'model', prio: 1, segs: [{ text: `◆ ${model}`, color: 'claude', isBold: true }] })
  if (ev.branch) {
    const segs: Seg[] = [{ text: `⎇ ${ev.branch}` }]
    if (ev.changes) segs.push({ text: ` ●${ev.changes}`, color: 'warning' })
    if (ev.unpublished) segs.push({ text: ` ↑${ev.unpublished}`, color: 'suggestion' })
    items.push({ key: 'branch', prio: 4, segs })
  }
  if (s?.contextPct !== undefined) {
    const pct = Math.round(s.contextPct)
    items.push({
      key: 'ctx',
      prio: 3,
      segs: [
        { text: '컨텍스트 ', color: 'inactive' },
        { text: `${pct}%`, color: LEVEL_TEXT[level(pct)], isBold: true },
      ],
    })
  }
  const limits = [...(s?.limits ?? [])].sort((a, b) => LIMIT_ORDER.indexOf(a.kind) - LIMIT_ORDER.indexOf(b.kind))
  for (const l of limits) {
    const f = fc[l.kind]
    const reset = l.resetsAt ? Date.parse(l.resetsAt) - now : NaN
    const segs: Seg[] = [
      { text: `${LIMIT_NAME[l.kind] ?? l.kind} `, color: 'inactive' },
      { text: `${Math.round(l.pct)}%`, color: LEVEL_TEXT[level(l.pct)], isBold: true },
    ]
    if (Number.isFinite(reset)) segs.push({ text: ` · ${spanText(reset)}`, color: 'inactive' })
    if (f?.eta !== undefined) segs.push({ text: ` ⚠ ${whenText(f.eta, now)} 소진`, color: 'error' })
    items.push({ key: `lim-${l.kind}`, prio: l.kind === 'seven_day' ? 2 : 5, segs })
  }
  if (steps.length > 0) {
    const doneN = steps.filter(p => p.status === 'completed').length
    const isAll = doneN === steps.length
    items.push({ key: 'plan', prio: 6, segs: [{ text: `${isAll ? '✓' : '◐'} 작업 ${doneN}/${steps.length}`, color: isAll ? 'success' : undefined }] })
  }
  // 메시지를 기다리며 쉬는 팀원은 세지 않는다(계속 떠 있으면 HUD가 시끄럽다).
  const live = d.agents.filter(a => isLive(a) && !(a.type === 'teammate' && a.state === 'wait')).length
  if (live > 0) items.push({ key: 'agents', prio: 7, segs: [{ text: `⚙ 에이전트 ${live}`, color: 'claude' }] })
  if (items.length === 0) return null

  // 좁으면 덜 중요한 것부터 뺀다. 한글은 터미널에서 2칸이라 칸 수로 잰다.
  const widthOf = (it: Item) => cellWidth(it.segs.map(g => g.text).join(''))
  const keep = [...items]
  const fits = () => keep.reduce((a, it) => a + widthOf(it), 0) + cellWidth(SEP) * (keep.length - 1) <= e.props.bodyColumns
  while (keep.length > 1 && !fits()) {
    const drop = keep.reduce((w, it) => (it.prio > w.prio ? it : w))
    keep.splice(keep.indexOf(drop), 1)
  }

  return (
    <Box flexDirection="row">
      <Button key="hud-open" plain onPress={() => $.ui.open({ id: PANE, title: '업무판' })}>
        <Text wrap="truncate-end">
          {keep.map((it, i) => (
            <Text key={it.key}>
              {i > 0 && <Text color="inactive">{SEP}</Text>}
              {it.segs.map(g => (
                <Text color={g.color} weight={g.isBold ? 'semibold' : undefined}>
                  {g.text}
                </Text>
              ))}
            </Text>
          ))}
        </Text>
      </Button>
    </Box>
  )
}
