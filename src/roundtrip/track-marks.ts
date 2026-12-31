/** 변경 추적 표지(deleteBegin·deleteEnd·insertBegin·insertEnd)를 다루는 도구: 문단·행을 지우거나 복제할 때 쓴다 */

const TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)((?:[\w.-]+:)?)([\w.-]+)(?:"[^"]*"|'[^']*'|[^>"'])*>|<[^>]*>|[^<]+/g
const MARK_RE = /<(?:[\w.-]+:)?(delete|insert)(Begin|End)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/g
const MARK_NAME = /^(?:delete|insert)(?:Begin|End)$/
/** hp:t 안에서 글자 노릇을 하는 요소. 지운 구간이면 글처럼 뺀다 */
const T_CHAR = new Set(["tab", "lineBreak", "br", "fwSpace", "hwSpace", "nbSpace", "hypen", "hyphen", "titleMark"])

export const isTracked = (xml: string): boolean => xml.search(MARK_RE) >= 0

/** 짝이 없는 변경 추적 표지 목록. 짝이 다 맞으면 빈 글이다 */
export function unpairedMarks(xml: string): string {
  const open = new Map<string, number>(), stray: string[] = []
  for (const m of xml.matchAll(MARK_RE)) {
    const key = `${m[1]}:${/\bId\s*=\s*["']([^"']*)/.exec(m[3])?.[1] ?? ""}`, n = open.get(key) ?? 0
    if (m[2] === "Begin") open.set(key, n + 1)
    else if (n) open.set(key, n - 1)
    else stray.push(`/${key}`)
  }
  for (const [key, n] of open) for (let i = 0; i < n; i++) stray.push(key)
  return stray.sort().join(" ")
}

/** 변경을 반영한 조각: 지운 글과 변경 추적 표지를 뺀다. 견본 문단·행을 복제할 때 지운 글과 같은 번호의 표지까지 복제하지 않게 */
export function withoutTracked(xml: string): string {
  if (!isTracked(xml)) return xml
  let out = "", deleted = 0
  for (const m of xml.matchAll(TOKEN_RE)) {
    const name = m[3]
    if (name && MARK_NAME.test(name)) {
      if (!m[1] && name === "deleteBegin") deleted++
      else if (!m[1] && name === "deleteEnd") deleted = Math.max(0, deleted - 1)
    } else if (!deleted || name && !T_CHAR.has(name)) out += m[0]
  }
  return out.replace(/<((?:[\w.-]+:)?)ctrl>\s*<\/\1ctrl>/g, "")
}
