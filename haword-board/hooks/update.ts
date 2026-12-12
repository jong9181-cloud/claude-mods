import type { EngineInterface } from 'claude-code'

/** 업데이트 확인·설치 상태 */
export type UpdState = 'idle' | 'checking' | 'latest' | 'available' | 'updating' | 'done' | 'error' | 'dev'
export type Upd = { state: UpdState; latest: string; msg: string }
export const UPD_IDLE: Upd = { state: 'idle', latest: '', msg: '' }

const LATEST_URL = 'https://raw.githubusercontent.com/jong9181-cloud/claude-mods/main/haword-board/.claude-plugin/plugin.json'
const PLUGIN_ID = 'haword-board@claude-mods'
const MARKET = 'claude-mods'
/** 자동 확인은 6시간에 한 번 */
export const AUTO_EVERY = 6 * 3600_000

/** a가 b보다 새 버전이면 양수 */
export function cmpVer(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** 개발용 폴더(dev-mods, --plugin-dir)에서 불러온 업무판은 마켓플레이스로 업데이트하지 않는다. */
export function isDevRoot(root: string): boolean {
  const r = root.split(String.fromCharCode(92)).join('/')
  return r.includes('/dev-mods/') || !r.includes('/plugins/')
}

/** GitHub에 올라간 최신 버전을 읽는다. 실패하면 undefined. */
export async function fetchLatest($: EngineInterface): Promise<string | undefined> {
  try {
    const r = await $.http.fetch(`${LATEST_URL}?t=${Math.floor((await $.clock.now()) / 60_000)}`, { timeoutMs: 10_000 })
    if (!r.ok) return undefined
    const v = (JSON.parse(r.text) as { version?: unknown }).version
    return typeof v === 'string' && /^[0-9]+(\.[0-9]+)*$/.test(v) ? v : undefined
  } catch {
    return undefined
  }
}

export function judge(current: string, latest: string | undefined, isDev: boolean): Upd {
  if (latest === undefined) return { state: 'error', latest: '', msg: '최신 버전을 확인하지 못했어요(인터넷 연결을 확인해 주세요).' }
  if (current && cmpVer(latest, current) <= 0) return { state: 'latest', latest, msg: `최신 버전(v${current})이에요.` }
  if (isDev) return { state: 'dev', latest, msg: `v${latest}가 있어요. 개발용 폴더에서 불러온 업무판이라 직접 반영해야 해요.` }
  return { state: 'available', latest, msg: `v${latest}가 있어요.` }
}

/** claude plugin update 를 돌린다. 적용은 다시 시작한 뒤부터. */
export async function runUpdate($: EngineInterface, latest: string): Promise<Upd> {
  const exe = (await $.env.get('CLAUDE_CODE_EXECPATH').catch(() => undefined)) || 'claude'
  try {
    await $.process.run([exe, 'plugin', 'marketplace', 'update', MARKET], { timeoutMs: 120_000 }).catch(() => undefined)
    const r = await $.process.run([exe, 'plugin', 'update', PLUGIN_ID], { timeoutMs: 180_000 })
    if (r.exitCode === 0) return { state: 'done', latest, msg: `v${latest}로 업데이트했어요. Claude Code를 다시 시작하거나 /reload-plugins 하면 적용돼요(원격·클라우드 세션은 새 세션부터).` }
    const why = (r.stderr || r.stdout).trim().split('\n').pop() ?? ''
    return { state: 'error', latest, msg: `업데이트하지 못했어요${why ? `: ${why.slice(0, 160)}` : ''}. 터미널에서 claude plugin update ${PLUGIN_ID} 를 실행해 주세요.` }
  } catch {
    return { state: 'error', latest, msg: `이 환경에서는 직접 업데이트할 수 없어요. 터미널에서 claude plugin update ${PLUGIN_ID} 를 실행해 주세요.` }
  }
}
