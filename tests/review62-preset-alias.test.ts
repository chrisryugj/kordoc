// 62차: gongmunGate·runLintSuite·lintBlocks 가 ※ 줄 반각 줄표(U+2013) 허용(refEnDash)을 preset === "gwangjin" 원문 비교로만 켜,
// 별칭("광진구"·"광진"·앞뒤 공백)으로 부르면 문체·구성은 광진구로 도는데 ※ 줄의 반각 줄표는 AI 줄표로 잡혔다.
// 시험 글의 반각 줄표는 판정 대상 자료다
import { test } from "node:test"
import assert from "node:assert/strict"
import { gongmunGate, runLintSuite, lintBlocks } from "../src/index.js"

const TEXT = "□ 추진 배경\n  ○ 주민 불편 해소\n    ※ 근거 – 「주차장법」 제12조\n"
const dash = (fs: Array<{ rule: string }>) => fs.filter(f => f.rule === "AI_EM_DASH").length

const ref = gongmunGate(TEXT, { preset: "gwangjin" })
const refDash = dash([...ref.blocking, ...ref.advisory])

for (const alias of ["광진구", "광진", "광진구보고서", " gwangjin "]) {
  test(`프리셋 별칭 ${JSON.stringify(alias)}: gwangjin 과 같은 줄표 판정`, () => {
    const g = gongmunGate(TEXT, { preset: alias })
    assert.equal(dash([...g.blocking, ...g.advisory]), refDash)
    const s = runLintSuite(TEXT, { preset: alias as never })
    assert.equal(dash(s.findings), 0)
    const b = lintBlocks([{ id: "c", text: "※ 근거 – 「주차장법」 제12조" }], { preset: alias as never })
    assert.equal(dash(b.findings as never), 0)
  })
}

test("광진구가 아닌 프리셋은 그대로 ※ 줄 반각 줄표를 잡는다", () => {
  assert.equal(refDash, 0)
  const g = gongmunGate(TEXT, { preset: "보고서" })
  assert.ok(dash([...g.blocking, ...g.advisory]) > 0)
  assert.ok(dash(runLintSuite(TEXT, {}).findings) > 0)
})
