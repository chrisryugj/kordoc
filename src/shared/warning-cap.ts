/**
 * 반복 경고 상한. 없는 그림 파트·읽을 수 없는 그림 번호·건너뛴 개체가 수만 개인 문서에서 하나마다 경고를 내 경고가 수만 줄이 됐다
 * (XLSX 없는 파트 2만 개 → 1만 줄). 같은 경고 목록(문서 하나)에서 같은 머리(label)·코드·사유는 처음 MAX_SAME_WARNINGS 건만 그대로
 * 싣고, 그 뒤는 그 자리에 둔 요약 한 줄("<머리> 경고 N건 생략 (같은 사유: …)")의 수만 늘린다. 머리마다 사유 가짓수가
 * MAX_WARNING_REASONS 를 넘으면 나머지 사유는 처음부터 "그 밖 사유" 한 줄로 센다. 줄 수는 사유 가짓수 × 상한을 넘지 않는다.
 * 상한은 경고 목록(배열)마다 따로 센다: 문서마다 새 목록을 쓰는 파서는 따로 넘길 것이 없다
 */
import type { ParseWarning } from "../types.js"

export const MAX_SAME_WARNINGS = 10
export const MAX_WARNING_REASONS = 20

interface Group { n: number; summary?: ParseWarning }
const OTHER = "\0other"
const caps = new WeakMap<ParseWarning[], Map<string, Map<string, Group>>>()

/** warning 을 warnings 에 싣되, 같은 label·코드·reason 은 처음 MAX_SAME_WARNINGS 건 뒤 요약 한 줄로 */
export function pushCapped(warnings: ParseWarning[], label: string, reason: string, warning: ParseWarning): void {
  let labels = caps.get(warnings)
  if (!labels) caps.set(warnings, (labels = new Map()))
  let groups = labels.get(label)
  if (!groups) labels.set(label, (groups = new Map()))
  const own = `${warning.code}\0${reason}`
  const key = groups.has(own) || groups.size < MAX_WARNING_REASONS ? own : OTHER
  let group = groups.get(key)
  if (!group) groups.set(key, (group = { n: 0 }))
  group.n++
  if (key !== OTHER && group.n <= MAX_SAME_WARNINGS) { warnings.push(warning); return }
  const more = key === OTHER ? group.n : group.n - MAX_SAME_WARNINGS
  const message = `${label} 경고 ${more}건 생략 (${key === OTHER ? "그 밖 사유" : `같은 사유: ${reason}`})`
  if (group.summary) { group.summary.message = message; return }
  const summary: ParseWarning = { code: warning.code, message }
  group.summary = summary
  warnings.push(summary)
}
