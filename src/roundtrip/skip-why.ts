/**
 * 패치 건너뜀 사유를 나르는 꼴. 사유는 안정된 코드(PatchSkipCode, src/types.ts)와 사람이 읽는 문장의 짝이다.
 * 건너뜀을 알리는 도우미와 사유를 돌려주는 계획 함수가 같은 꼴을 써서, 코드 없이 문장만 나가는 경로가 타입 검사에 걸린다
 */

import type { PatchSkipCode } from "../types.js"

/** 건너뜀 도우미: 코드와 문장을 skipped 에 적고 적용 수 0 을 돌려준다 */
export type SkipFn = (reasonCode: PatchSkipCode, reason: string) => number

/** 계획 함수가 못 한다고 돌려주는 사유 */
export interface SkipWhy {
  reasonCode: PatchSkipCode
  reason: string
}
