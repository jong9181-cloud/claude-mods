import { C_GHOST } from './util'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 가로 막대: 채움, 예측 연장(빗금). 글자는 넣지 않는다. */
export function meterSvg(pct: number, color: string, projected?: number): string {
  const cl = (v: number) => Math.max(0, Math.min(100, v)) * 10
  const w = cl(pct)
  const pw = projected !== undefined ? cl(projected) : 0
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10" viewBox="0 0 1000 10" preserveAspectRatio="none">` +
    `<defs><pattern id="h" width="14" height="10" patternUnits="userSpaceOnUse" patternTransform="skewX(-35)"><rect width="7" height="10" fill="${color}" fill-opacity="0.45"/></pattern></defs>` +
    `<rect x="0" y="1" width="1000" height="8" rx="4" fill="${C_GHOST}" fill-opacity="0.2"/>` +
    (pw > w ? `<rect x="${w.toFixed(1)}" y="1" width="${(pw - w).toFixed(1)}" height="8" fill="url(#h)"/>` : '') +
    `<rect x="0" y="1" width="${w.toFixed(1)}" height="8" rx="4" fill="${color}"/>` +
    `</svg>`
  )
}

export type Bar = { parts: { v: number; color: string; opacity?: number }[]; ghost?: number; tip: string; isEmpty?: boolean; isMarked?: boolean }

/** 쌓은 막대. ghost는 비교용 점선, isEmpty는 기록 없는 날의 빈 자리, isMarked는 오늘 표시 점. */
export function barsSvg(bars: Bar[], height: number): string {
  const W = 1000
  const top = 6
  const n = Math.max(bars.length, 1)
  const max = Math.max(...bars.map(b => Math.max(b.parts.reduce((a, p) => a + p.v, 0), b.ghost ?? 0)), 1e-9)
  const slot = W / n
  const bw = Math.min(slot * 0.62, 110)
  const room = height - top
  const body = bars
    .map((b, i) => {
      const x = i * slot + (slot - bw) / 2
      let out = ''
      if (b.isEmpty) out += `<rect x="${x.toFixed(1)}" y="${height - 3}" width="${bw.toFixed(1)}" height="3" fill="${C_GHOST}" fill-opacity="0.25"/>`
      let y = height
      for (const p of b.parts) {
        const h = (room * p.v) / max
        if (h <= 0) continue
        y -= h
        out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(2)}" width="${bw.toFixed(1)}" height="${h.toFixed(2)}" fill="${p.color}" fill-opacity="${p.opacity ?? 1}"/>`
      }
      if (b.ghost) {
        const gh = (room * b.ghost) / max
        out += `<rect x="${x.toFixed(1)}" y="${(height - gh).toFixed(2)}" width="${bw.toFixed(1)}" height="${gh.toFixed(2)}" fill="none" stroke="${C_GHOST}" stroke-opacity="0.8" stroke-dasharray="5 4" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`
      }
      if (b.isMarked) out += `<rect x="${(x + bw / 2 - 6).toFixed(1)}" y="0" width="12" height="3" rx="1.5" fill="#D97757"/>`
      return `<g><title>${esc(b.tip)}</title><rect x="${(i * slot).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${height}" fill="transparent"/>${out}</g>`
    })
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none">` +
    `<line x1="0" y1="${height - 0.5}" x2="${W}" y2="${height - 0.5}" stroke="${C_GHOST}" stroke-opacity="0.35"/>` +
    body +
    `</svg>`
  )
}

/** 비중 막대(가로 100%) */
export function shareSvg(parts: { label: string; v: number; color: string }[]): string {
  const sum = parts.reduce((a, p) => a + p.v, 0) || 1
  let x = 0
  const rects = parts
    .map(p => {
      const w = (1000 * p.v) / sum
      const r = `<rect x="${x.toFixed(1)}" y="0" width="${Math.max(0, w - 3).toFixed(1)}" height="10" rx="3" fill="${p.color}"><title>${esc(p.label)} ${Math.round((100 * p.v) / sum)}%</title></rect>`
      x += w
      return r
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10" viewBox="0 0 1000 10" preserveAspectRatio="none">${rects}</svg>`
}

export function textMeter(pct: number, width: number): string {
  const room = Math.max(6, width)
  const fill = Math.round((room * Math.max(0, Math.min(100, pct))) / 100)
  return '█'.repeat(fill) + '░'.repeat(room - fill)
}

/**
 * 비중 도넛. 아주 작은 조각도 보이게 최소 1.5%만큼은 그리고(마우스를 올리면 실제 %),
 * 가운데에는 가장 큰 조각의 %와 이름을 적는다.
 */
export function donutSvg(parts: { label: string; v: number; color: string }[]): string {
  const sum = parts.reduce((a, p) => a + p.v, 0) || 1
  const R = 38
  const C = 2 * Math.PI * R
  const GAP = parts.length > 1 ? 1.6 : 0
  const shown = parts.map(p => Math.max(p.v / sum, p.v > 0 ? 0.015 : 0))
  const shownSum = shown.reduce((a, x) => a + x, 0) || 1
  let at = 0
  const rings = parts
    .map((p, i) => {
      const len = (C * shown[i]!) / shownSum
      const dash = Math.max(0.5, len - GAP)
      const seg =
        `<circle cx="50" cy="50" r="${R}" fill="none" stroke="${p.color}" stroke-width="14" ` +
        `stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}" transform="rotate(-90 50 50)">` +
        `<title>${esc(p.label)} ${Math.round((100 * p.v) / sum)}%</title></circle>`
      at += len
      return seg
    })
    .join('')
  const top = parts.reduce<(typeof parts)[number] | undefined>((m, p) => (!m || p.v > m.v ? p : m), undefined)
  const center = top
    ? `<text x="50" y="50" text-anchor="middle" font-size="17" font-weight="600" fill="${top.color}" font-family="system-ui, sans-serif">${Math.round((100 * top.v) / sum)}%</text>` +
      `<text x="50" y="65" text-anchor="middle" font-size="10" fill="${C_GHOST}" font-family="system-ui, sans-serif">${esc(top.label.length > 8 ? `${top.label.slice(0, 7)}…` : top.label)}</text>`
    : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">` +
    `<circle cx="50" cy="50" r="${R}" fill="none" stroke="${C_GHOST}" stroke-opacity="0.15" stroke-width="14"/>` +
    rings +
    center +
    `</svg>`
  )
}
