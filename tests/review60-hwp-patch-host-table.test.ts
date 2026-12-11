/**
 * 60차 리뷰: HWP 패치에서 표를 띄운 문단의 글 바로 뒤(표 블록 앞)에 넣은 문단이 표 뒤에 들어가는데 알리지 않던 것.
 * 파서는 표를 담은 문단의 글 뒤에 그 표 블록을 낸다. 새 문단은 레코드로 그 문단(표 컨트롤 포함) 뒤에만 들어갈 수 있어 다시 읽으면
 * 표 뒤에 온다(코퍼스 156776110 농작업 안전 수칙: "새로 넣은 문단" 자리에 표). 적용은 하되 자리가 다르다고 부분 적용으로 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, patchHwp, markdownToHwpx, hwpxToHwp } from "../src/index.js"

const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

/** "표를 띄운 문단 글입니다." 문단에 표 run 을 옮겨 담은 HWP (float: 떠 있는 위아래 배치 표로) */
async function hostHwp(float: boolean): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx("첫 문단입니다.\n\n표를 띄운 문단 글입니다.\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n끝 문단입니다."))
  let sec = await z.file("Contents/section0.xml")!.async("text")
  const ti = sec.indexOf("<hp:tbl ")
  const pStart = sec.lastIndexOf("<hp:p ", ti), pEnd = sec.indexOf("</hp:p>", ti) + "</hp:p>".length
  const para = sec.slice(pStart, pEnd)
  const rs = para.lastIndexOf("<hp:run ", para.indexOf("<hp:tbl ")), re = para.indexOf("</hp:run>", para.indexOf("</hp:tbl>")) + "</hp:run>".length
  let run = para.slice(rs, re)
  if (float) run = run.replace(/treatAsChar="1"/, 'treatAsChar="0"').replace(/textWrap="[A-Z_]+"/, 'textWrap="TOP_AND_BOTTOM"')
  sec = sec.slice(0, pStart) + sec.slice(pEnd)
  const hostEnd = sec.indexOf("</hp:run>", sec.indexOf("표를 띄운 문단 글입니다.")) + "</hp:run>".length
  sec = (sec.slice(0, hostEnd) + run + sec.slice(hostEnd)).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "")
  z.file("Contents/section0.xml", sec)
  return hwpxToHwp(await z.generateAsync({ type: "uint8array" }))
}

for (const float of [false, true]) {
  test(`HWP 패치: 표를 담은 문단 글 뒤에 넣은 문단은 표 뒤에 들어가고 부분 적용으로 알린다 (${float ? "떠 있는 표" : "글자처럼 취급 표"})`, async () => {
    const hwp = await hostHwp(float)
    const p = await parse(ab(hwp), { layoutTables: "keep" })
    assert.ok(p.success)
    if (!p.success) return
    assert.match(p.markdown, /표를 띄운 문단 글입니다\.\n\n\| 가 \| 나 \|/, "시험 전제: 문단 글 바로 뒤에 그 문단의 표")
    const r = await patchHwp(hwp, p.markdown.replace("표를 띄운 문단 글입니다.", "표를 띄운 문단 글입니다.\n\n새로 넣은 문단"))
    assert.ok(r.success)
    assert.equal(r.applied, 1)
    assert.ok(r.skipped.some(s => s.partial && s.after === "새로 넣은 문단" && s.reason.includes("표 뒤")), JSON.stringify(r.skipped))
    const q = await parse(ab(r.data!), { layoutTables: "keep" })
    assert.ok(q.success && q.markdown.includes("| 1 | 2 |\n\n새로 넣은 문단\n\n끝 문단입니다."))
  })
}

test("HWP 패치: 표 뒤(다음 문단 앞)에 넣은 문단은 제자리라 알리지 않는다", async () => {
  const hwp = await hostHwp(true)
  const p = await parse(ab(hwp), { layoutTables: "keep" })
  assert.ok(p.success)
  if (!p.success) return
  const r = await patchHwp(hwp, p.markdown.replace("| 1 | 2 |", "| 1 | 2 |\n\n새로 넣은 문단"))
  assert.equal(r.applied, 1)
  assert.deepEqual(r.skipped, [])
})
