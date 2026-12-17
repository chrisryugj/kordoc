/**
 * 그림 경고 상한. 없는 그림 파트·읽을 수 없는 그림 번호가 수만 개인 문서에서 그림마다 SKIPPED_IMAGE 를 내 경고가 수만 줄이 됐다
 * (XLSX 없는 파트 2만 개 → 1만 줄). 같은 코드·같은 사유는 문서마다 처음 MAX_SAME_WARNINGS 건만 그대로 싣고, 그 뒤는 그 자리에 둔
 * 요약 한 줄("… N건을 더 읽지 못했습니다 (같은 사유: …)")의 수만 늘린다. 사유 가짓수가 MAX_WARNING_REASONS 를 넘으면 나머지 사유는
 * 처음부터 "그 밖 사유" 한 줄로 센다. 줄 수가 사유 가짓수 × 상한을 넘지 않는다
 */
import type { ParseWarning } from "../types.js"

export const MAX_SAME_WARNINGS = 10
export const MAX_WARNING_REASONS = 20

const OTHER = "\0other"

export class WarningCap {
  private readonly groups = new Map<string, { n: number; summary?: ParseWarning }>()

  /** label 은 요약 줄 머리(예: "XLSX 그림") */
  constructor(private readonly label: string) {}

  /** reason(사유)이 같은 경고끼리 센다. warning 은 상한 안이면 그대로 싣는다 */
  push(warnings: ParseWarning[], reason: string, warning: ParseWarning): void {
    const own = `${warning.code}\0${reason}`
    const key = this.groups.has(own) || this.groups.size < MAX_WARNING_REASONS ? own : OTHER
    let group = this.groups.get(key)
    if (!group) this.groups.set(key, (group = { n: 0 }))
    group.n++
    if (key !== OTHER && group.n <= MAX_SAME_WARNINGS) { warnings.push(warning); return }
    const more = key === OTHER ? group.n : group.n - MAX_SAME_WARNINGS
    const message = `${this.label} ${more}건을 더 읽지 못했습니다 (${key === OTHER ? "그 밖 사유" : `같은 사유: ${reason}`})`
    if (group.summary) { group.summary.message = message; return }
    const summary: ParseWarning = { code: warning.code, message }
    group.summary = summary
    warnings.push(summary)
  }
}
