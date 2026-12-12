// 작업 목록 없이 일할 때 보여 줄 도구 실행 한 줄

const SILENT = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch', 'mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up'])
const fileName = (p: unknown) => (typeof p === 'string' ? (p.split(String.fromCharCode(92)).join('/').split('/').pop() ?? '') : '')
const cut = (t: string, n = 70) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
/** 설명 없는 명령: 앞의 `cd 경로 &&`는 떼고 실제로 하는 명령을 보인다. */
export function cmdText(command: string): string {
  let c = command.split('\n')[0]?.trim() ?? ''
  let dir = ''
  for (let i = 0; i < 5; i++) {
    const m = /^cd\s+("[^"]*"|'[^']*'|[^&;|]+?)\s*(&&|;)\s*/.exec(c)
    if (!m) break
    dir = m[1] ?? dir
    c = c.slice(m[0].length)
  }
  const only = /^cd\s+(.+)$/.exec(c)
  if (only) return `폴더 이동 ${fileName(only[1]!.replace(/["']/g, '').replace(/\/+$/, ''))}`
  return c || (dir ? `폴더 이동 ${fileName(dir.replace(/["']/g, '').replace(/\/+$/, ''))}` : '명령 실행')
}
/** 도구 호출 한 번을 한 줄로: Bash는 Claude가 붙인 설명, 파일 도구는 파일 이름 */
export function stepText(e: Record<string, unknown>): string | undefined {
  const tool = typeof e.tool === 'string' ? e.tool : ''
  if (!tool || SILENT.has(tool) || tool.endsWith('__update_plan') || tool.endsWith('__wrap_up')) return undefined
  const str = (k: string) => (typeof e[k] === 'string' ? (e[k] as string).trim() : '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return cut(str('description') || cmdText(str('command')))
    case 'Read':
      return `읽기 ${fileName(e.file_path)}`
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `수정 ${fileName(e.file_path ?? e.notebook_path)}`
    case 'Write':
      return `작성 ${fileName(e.file_path)}`
    case 'Grep':
      return cut(`찾기 "${str('pattern')}"`)
    case 'Glob':
      return cut(`파일 찾기 ${str('pattern')}`)
    case 'Agent':
    case 'Task':
      return cut(`에이전트 · ${str('description') || '하위 작업'}`)
    case 'WebFetch':
      return '웹 페이지 읽기'
    case 'WebSearch':
      return cut(`웹 검색 · ${str('query')}`)
    default:
      return cut(tool.startsWith('mcp__') ? tool.split('__').slice(2).join(' ') || tool : tool)
  }
}
