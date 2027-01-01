/** CLI 화면 출력: 터미널로 나가는 글에서만 제어 문자를 뺀다(문서 글의 ESC 가 화면을 지우거나 글을 덮어썼다). 파일·파이프는 바이트 그대로 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { plainTerminal } from "../src/cli/plain-terminal.js"

function stream(isTTY: boolean) {
  const out: unknown[] = []
  const s = { isTTY, write: (...args: unknown[]) => { out.push(...args); return true } }
  plainTerminal([s as unknown as NodeJS.WriteStream])
  return { out, write: s.write }
}
const TEXT = "표\t값\n\u001b[2J\u001b]0;제목\u0007\u009b31m지움\r덮음\u007f\u0000 끝\n"

describe("plainTerminal", () => {
  it("터미널이면 줄바꿈·탭만 남기고 제어 문자를 뺀다. 나머지 인자와 바이트 조각은 그대로 넘긴다", () => {
    const t = stream(true), done = () => {}, bytes = Buffer.from(TEXT)
    assert.equal(t.write(TEXT, "utf8", done), true)
    t.write(bytes)
    assert.deepEqual(t.out, ["표\t값\n[2J]0;제목31m지움덮음 끝\n", "utf8", done, bytes])
  })

  it("진행 표시가 줄을 고쳐 쓰는 맨 앞 CR 은 남기고, 파일 이름에 든 CR 은 뺀다", () => {
    const t = stream(true)
    t.write("\r[kordoc] 보고서\r가짜.hwp [1/2]")
    assert.deepEqual(t.out, ["\r[kordoc] 보고서가짜.hwp [1/2]"])
  })

  it("파일·파이프면 글도 그대로다", () => {
    const t = stream(false)
    t.write(TEXT)
    assert.deepEqual(t.out, [TEXT])
  })
})
