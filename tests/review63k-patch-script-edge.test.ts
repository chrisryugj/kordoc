/**
 * 63차 리뷰(패치 첨자 가장자리): (1) 닫히지 않은 <sup> 이 문단 끝까지 위첨자였다("새 10<sup>4 원" → "새 10<sup>4 원</sup>").
 * 짝이 맞는 표지만 첨자로 보고 짝 없는 표지는 글자로 둔다(생성기와 같다 → "새 10\<sup>4 원").
 * (2) "x<sup>$a$</sup>" 는 첨자 run 에 리터럴 $ 를 썼지만 HWPX 파서가 $ 든 첨자 글을 감싸지 않아 첨자째 빠졌다("x\$a\$").
 * 글만 든 run 의 $ 는 리터럴이라 감싼다(→ "x<sup>\$a\$</sup>", 생성기 왕복도 같다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"
import { styledInline } from "../src/roundtrip/inline-edit.js"

const ab = (u: ArrayBuffer | Uint8Array): ArrayBuffer => {
  const b = Buffer.from(u instanceof ArrayBuffer ? new Uint8Array(u) : u)
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

async function patched(edit: (md: string) => string): Promise<string> {
  const form = new Uint8Array(await markdownToHwpx("머리 문단\n\n면적은 30m<sup>2</sup> 입니다\n\n| 가 | 나 |\n|---|---|\n| 주소 | 값 |\n\n끝 문단\n"))
  const p0 = await parse(ab(form), { layoutTables: "keep" })
  const r = await patchHwpx(ab(form), edit(p0.markdown))
  assert.ok(r.applied >= 1, JSON.stringify(r.skipped))
  return (await parse(ab(r.data!), { layoutTables: "keep" })).markdown
}
const insert = (t: string) => (s: string) => s.replace("머리 문단\n\n", `머리 문단\n\n${t}\n\n`)

test("닫히지 않은 <sup> 은 글자: 새 문단·새 행 칸·기존 문단", async () => {
  assert.match(await patched(insert("새 10<sup>4 원")), /새 10\\<sup>4 원\n/)
  assert.match(await patched(s => s.replace("| 주소 | 값 |", "| 주소 | 값 |\n| 면적 | 30m<sup>2 |")), /\| 면적 \| 30m\\<sup>2 \|/)
  assert.match(await patched(s => s.replace("면적은 30m<sup>2</sup> 입니다", "면적은 30m<sup>2</sup> 와 10<sub>3 입니다")), /면적은 30m<sup>2<\/sup> 와 10\\<sub>3 입니다/)
})

test("첨자 안 $: 첨자와 글이 함께 남는다(패치·생성기 왕복)", async () => {
  assert.match(await patched(insert("새 x<sup>$a$</sup> 끝")), /새 x<sup>\\\$a\\\$<\/sup> 끝/)
  const gen = await parse(ab(new Uint8Array(await markdownToHwpx("새 x<sup>$a$</sup> 끝"))))
  assert.equal(gen.markdown, "새 x<sup>\\$a\\$</sup> 끝")
})

test("styledInline: 짝이 맞는 표지만 첨자, 겹친 것·이스케이프는 그대로", () => {
  assert.deepEqual(styledInline("10<sup>4 원"), { plain: "10<sup>4 원", segs: ["10<sup>4 원"], flags: [0] })
  assert.deepEqual(styledInline("a</sup>b<sup>c</sup>").plain, "a</sup>bc")
  const nested = styledInline("x<sup>a<sub>b</sub></sup>")
  assert.equal(nested.plain, "xab")
  assert.equal(nested.segs.length, 3)
  assert.deepEqual(styledInline("\\<sup>4\\</sup>").flags, [0], "이스케이프한 표지는 글자")
  assert.equal(styledInline("<sub>1<sup>2</sub>").plain, "1<sup>2")
  assert.deepEqual(styledInline("값<sup>2</sub>3</sup>").segs, ["값", "2</sub>3"], "사이에 낀 짝 없는 닫는 표지가 바깥 짝을 끊지 않는다")
})
