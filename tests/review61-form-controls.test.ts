/**
 * 61차 리뷰: 양식 개체(선택 상자·라디오 단추) 글.
 * - HWP5 는 양식 개체 컨트롤을 통째로 건너뛰어 rhwp/hwpx/hancom-hwp/form-002.hwp 의 선택 상자가 0개였다. 같은 문서의 HWPX 판은
 *   "☐ 원천기술형" 처럼 나온다. 캡션·값은 FORM_OBJECT 레코드("Caption:wstring:5:원천기술형"·"Value:int:0")에 있다(한컴 PDF "c 원천기술형")
 * - HWPX 캡션이 리터럴 $·태그 모양 글자 표지(escapeLiteralDollar·escapeLiteralTags)를 거치지 않아 "$5 미만"·"$10 이상" 이 한 수식,
 *   "<sub>" 가 진짜 첨자가 됐다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const FORM_HWPX = new URL("../bench/corpus/rhwp/hwpx/form-002.hwpx", import.meta.url)
const FORM_HWP = new URL("../bench/corpus/rhwp/hwpx/hancom-hwp/form-002.hwp", import.meta.url)
const marks = (md: string): string[] => md.match(/[☐☑○●](?: [^<|\n]*)?/g) ?? []

async function mdOfRun(runInner: string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  let xml = await zip.file("Contents/section0.xml")!.async("string")
  xml = xml.replace("<hp:t>MARKERTEXT</hp:t></hp:run></hp:p>", () => `</hp:run></hp:p><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${runInner}</hp:run></hp:p>`)
  zip.file("Contents/section0.xml", xml)
  const r = await parse(ab(await zip.generateAsync({ type: "uint8array" })))
  assert.ok(r.success)
  return r.markdown
}
const box = (cap: string, on: boolean, width = 8000) =>
  `<hp:checkBtn caption="${cap}" value="${on ? "CHECKED" : "UNCHECKED"}"><hp:sz width="${width}" height="1000"/></hp:checkBtn>`

test("HWP5 양식 선택 상자: 캡션과 체크 상태가 HWPX 판과 같게 나온다", { skip: !(existsSync(FORM_HWP) && existsSync(FORM_HWPX)) && "코퍼스 없음" }, async () => {
  const [h, x] = await Promise.all([parse(ab(readFileSync(FORM_HWP))), parse(ab(readFileSync(FORM_HWPX)))])
  assert.ok(h.success && x.success)
  const hm = marks(h.markdown), xm = marks(x.markdown)
  assert.ok(hm.includes("☐ 원천기술형") && hm.includes("☑ 혁신제품형"), `HWP 상자 ${hm.length}개: ${hm.slice(0, 4).join(", ")}`)
  assert.equal(hm.length, xm.length, `HWP 상자 ${hm.length}개, HWPX ${xm.length}개`)
  const diff = hm.findIndex((m, i) => m !== xm[i])
  assert.equal(diff, -1, `첫 차이 ${diff}: HWP ${hm[diff]} / HWPX ${xm[diff]}`)
})

test("HWPX 양식 캡션의 리터럴 $·\"<sub>\" 는 본문 글처럼 \\$·\\<sub> (수식·첨자가 되지 않는다)", async () => {
  const a = await mdOfRun(box("$5 미만", false) + `<hp:t> </hp:t>` + box("$10 이상", true))
  assert.match(a, /☐ \\\$5 미만/, a)
  assert.match(a, /☑ \\\$10 이상/, a)
  const b = await mdOfRun(box("&lt;sub&gt;각주&lt;/sub&gt;", false))
  assert.match(b, /\\<sub>/, b)
})
