/**
 * 63차 리뷰(패치 새 행 칸의 줄바꿈과 첨자): patchHwpx 가 새 행 칸에 <br> 이 있으면 넘치는 줄을 마지막 문단에 합치면서 그 칸의 서식 조각을
 * 버려 "30m<sup>2</sup><br>10<sub>3</sub>" 가 "30m2 103" 이 됐다. 이제 합친 문단에도 조각 서식을 입히고, 못 입히면 EMPHASIS_ROW_NOTE 로 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"

const ab = (u: ArrayBuffer | Uint8Array): ArrayBuffer => {
  const b = Buffer.from(u instanceof ArrayBuffer ? new Uint8Array(u) : u)
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

async function patched(edit: (md: string) => string) {
  const form = new Uint8Array(await markdownToHwpx("머리 문단\n\n| 가 | 나 |\n|---|---|\n| 주소 | 값 |\n\n끝 문단\n"))
  const p0 = await parse(ab(form), { layoutTables: "keep" })
  const r = await patchHwpx(ab(form), edit(p0.markdown))
  const re = await parse(ab(r.data!), { layoutTables: "keep" })
  return { r, md: re.markdown }
}

test("새 행 칸의 <br> 로 나뉜 첨자 줄: 합친 문단에도 위·아래첨자", async () => {
  const { r, md } = await patched(s => s.replace("| 주소 | 값 |", "| 주소 | 값 |\n| 면적<br>단위 | 30m<sup>2</sup><br>10<sub>3</sub> |"))
  assert.equal(r.applied, 1)
  assert.match(md, /\| 면적 단위 \| 30m<sup>2<\/sup> 10<sub>3<\/sub> \|/)
  assert.ok(!r.skipped.some(s => /첨자·강조 서식을 글자 모양으로 만들지 못함/.test(s.reason)), JSON.stringify(r.skipped))
  assert.ok(r.skipped.some(s => /마지막 문단에 병합/.test(s.reason)), "합친 것은 그대로 알린다")
})

test("새 행 칸 첨자 하나(줄바꿈 없음)는 그대로", async () => {
  const { md } = await patched(s => s.replace("| 주소 | 값 |", "| 주소 | 값 |\n| 면적 | 10<sup>3</sup> |"))
  assert.match(md, /\| 면적 \| 10<sup>3<\/sup> \|/)
})
