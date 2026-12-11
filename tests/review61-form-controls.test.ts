/**
 * 61차 리뷰: 양식 개체(선택 상자·라디오 단추) 글.
 * - HWP5 는 양식 개체 컨트롤을 통째로 건너뛰어 rhwp/hwpx/hancom-hwp/form-002.hwp 의 선택 상자가 0개였다. 같은 문서의 HWPX 판은
 *   "☐ 원천기술형" 처럼 나온다. 캡션·값은 FORM_OBJECT 레코드("Caption:wstring:5:원천기술형"·"Value:int:0")에 있다(한컴 PDF "c 원천기술형")
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { parse } from "../src/index.js"

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const FORM_HWPX = new URL("../bench/corpus/rhwp/hwpx/form-002.hwpx", import.meta.url)
const FORM_HWP = new URL("../bench/corpus/rhwp/hwpx/hancom-hwp/form-002.hwp", import.meta.url)
const marks = (md: string): string[] => md.match(/[☐☑○●](?: [^<|\n]*)?/g) ?? []

test("HWP5 양식 선택 상자: 캡션과 체크 상태가 HWPX 판과 같게 나온다", { skip: !(existsSync(FORM_HWP) && existsSync(FORM_HWPX)) && "코퍼스 없음" }, async () => {
  const [h, x] = await Promise.all([parse(ab(readFileSync(FORM_HWP))), parse(ab(readFileSync(FORM_HWPX)))])
  assert.ok(h.success && x.success)
  const hm = marks(h.markdown), xm = marks(x.markdown)
  assert.ok(hm.includes("☐ 원천기술형") && hm.includes("☑ 혁신제품형"), `HWP 상자 ${hm.length}개: ${hm.slice(0, 4).join(", ")}`)
  assert.equal(hm.length, xm.length, `HWP 상자 ${hm.length}개, HWPX ${xm.length}개`)
  const diff = hm.findIndex((m, i) => m !== xm[i])
  assert.equal(diff, -1, `첫 차이 ${diff}: HWP ${hm[diff]} / HWPX ${xm[diff]}`)
})
