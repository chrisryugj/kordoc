/** 마크다운 → HWPX: 링크 대상의 제목 글과 꺾쇠는 주소에 들지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"

async function roundtrip(md: string, options?: Parameters<typeof markdownToHwpx>[1]): Promise<string> {
  const r = await parse(await markdownToHwpx(md, options))
  assert.ok(r.success)
  return r.markdown
}

describe("markdownToHwpx 링크 대상", () => {
  it("주소 뒤 제목은 주소에 붙지 않는다", async () => {
    assert.match(await roundtrip(`[누리집](https://a.kr/x "행정 정보") 참고`), /^\[누리집\]\(https:\/\/a\.kr\/x\) 참고$/m)
    assert.match(await roundtrip(`[누리집](https://a.kr/x   '행정 정보')`), /^\[누리집\]\(https:\/\/a\.kr\/x\)$/m)
    assert.match(await roundtrip(`[메일](mailto:a@b.kr "담당자")`), /\]\(mailto:a@b\.kr\)/)
  })

  it("꺾쇠로 감싼 주소도 링크다: 빈칸은 %20 으로", async () => {
    assert.match(await roundtrip(`[자료](<https://a.kr/자료 1.pdf>)`), /^\[자료\]\(https:\/\/a\.kr\/자료%201\.pdf\)$/m)
    assert.match(await roundtrip(`[자료](<https://a.kr/x> "자료")`), /^\[자료\]\(https:\/\/a\.kr\/x\)$/m)
  })

  it("표 칸과 공문서 모드도 같다", async () => {
    assert.match(await roundtrip(`| 이름 | 곳 |\n| --- | --- |\n| 가 | [글](https://a.kr/x "제목") |`), /\[글\]\(https:\/\/a\.kr\/x\)/)
    assert.match(await roundtrip(`# 보고\n\n[글](https://a.kr/x "제목") 참고`, { gongmun: { preset: "report" } }), /\[글\]\(https:\/\/a\.kr\/x\)/)
  })

  it("제목이 없는 주소는 종전 그대로: 따옴표가 든 주소도 잘리지 않는다", async () => {
    assert.match(await roundtrip(`[글](https://a.kr/x_(y)?q="z")`), /\]\(https:\/\/a\.kr\/x_%28y%29\?q=%22z%22\)/)
    assert.match(await roundtrip(`[글](https://a.kr/a b)`), /\]\(https:\/\/a\.kr\/a%20b\)/)
  })

  it("안전하지 않은 주소는 꺾쇠로 감싸도 링크가 되지 않는다", async () => {
    assert.doesNotMatch(await roundtrip(`[글](<javascript:alert> "제목")`), /javascript/)
  })
})
