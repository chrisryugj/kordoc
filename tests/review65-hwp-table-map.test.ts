/**
 * 65차 리뷰: HWP 패치가 짝 없는 IR 표(여러 쪽 본문 상자를 풀어 위로 올라온 안쪽 표, 다른 표 안 제목 상자)를 크기만 같은 뒤쪽 표와 짝지었다.
 * 안쪽 표의 빈칸에 쓴 값이 뒤쪽 표 빈칸에 들어가 applied 1 로 알리고, 그 사이 표들은 짝을 잃어 고치지 못했다.
 * 칸 글이 맞는 표끼리만 짝짓는다. 바이트는 모두 합성
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, patchHwp } from "../src/index.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const keepMd = async (b: Uint8Array): Promise<string> => {
  const r = await parse(ab(b), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

const FILL = Array.from({ length: 12 }, (_, i) => `본문 상자의 ${i + 1}째 줄은 상자를 본문으로 보게 할 만큼 길게 쓴 안내 글이다. 여러 쪽에 걸친 본문 상자의 한 줄이다.`).join("<br>")

/** 첫 표(2×1 본문 상자)의 아래 칸 높이를 A4 보다 크게 해 파서가 상자를 풀고 안쪽 표를 최상위로 올리게 한다 */
async function doc(): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx([
    `<table><tr><td>머리 글</td></tr><tr><td>${FILL}<table><tr><td>성명</td><td></td></tr><tr><td>생년</td><td>1990</td></tr></table></td></tr></table>`,
    "사이 문단",
    "| 구분 | 수량 | 비고 |\n| --- | --- | --- |\n| 책상 | 3 |  |\n| 의자 | 4 |  |",
    "둘째 사이",
    "| 상호 |  |\n| --- | --- |\n| 주소 | 서울 |",
    "끝 문단",
  ].join("\n\n")))
  const sec = await z.file("Contents/section0.xml")!.async("text")
  const at = sec.lastIndexOf("<hp:cellSz ", sec.indexOf("사이 문단"))
  z.file("Contents/section0.xml", sec.slice(0, at) + sec.slice(at).replace(/height="\d+"/, 'height="200000"'))
  return hwpxToHwp(await z.generateAsync({ type: "uint8array" }))
}

test("짝 없는 안쪽 표의 빈칸에 쓴 값이 크기만 같은 뒤쪽 표에 들어가지 않는다", async () => {
  const hwp = await doc()
  const md = await keepMd(hwp)
  assert.ok(md.includes("| 성명 |  |") && md.includes("| 상호 |  |"), `시험 전제: 안쪽 표가 최상위로 올라왔다\n${md}`)
  const r = await patchHwp(hwp, md.replace("| 성명 |  |", "| 성명 | 새값 |"))
  assert.ok(r.success, r.error)
  const out = await keepMd(r.data!)
  assert.ok(out.includes("| 상호 |  |"), out)
  assert.equal(r.applied, 0)
  assert.equal(r.skipped.length, 1, JSON.stringify(r.skipped))
})

test("짝 없는 표 뒤의 표들은 제 표와 짝지어져 빈칸까지 고쳐진다", async () => {
  const hwp = await doc()
  const md = await keepMd(hwp)
  const want = md.replace("| 책상 | 3 |  |", "| 책상 | 3 | 새것 |").replace("| 상호 |  |", "| 상호 | 새 상호 |")
  const r = await patchHwp(hwp, want)
  assert.ok(r.success, r.error)
  assert.equal(r.applied, 2, JSON.stringify(r.skipped))
  assert.deepEqual(r.skipped, [])
  assert.equal(await keepMd(r.data!), want)
})
