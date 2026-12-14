/**
 * 65차 리뷰: HWP 머리말·꼬리말의 쪽 번호 자리에 나온 차례대로 1, 2, 3 을 찍어, 문서에 없는 번호가 마크다운 첫머리에 나오고 번호가 달라 같은
 * 머리말이 구역마다 되풀이됐다. HWPX 파서처럼 쪽 번호는 글로 내지 않고, 쪽 번호뿐인 머리말은 뺀다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, parse } from "../src/index.js"
import { atno, docInfo, headfoot, pack, para, secd, type Piece } from "./review65-hwp5.js"

const md = async (hwp: Buffer): Promise<string> => {
  const r = await parse(hwp)
  assert.ok(r.success)
  const c = await parse(Buffer.from((await convertToHwpx(hwp)).data))
  assert.ok(c.success)
  assert.equal(r.markdown, c.markdown, "HWPX 변환본과 같은 글")
  return r.markdown
}
const section = (head: Piece[], body: string): Buffer => Buffer.concat([para([secd(), headfoot("head", head), body]), para(["끝줄"])])

test("구역 셋이 같은 머리말: 쪽 번호 없이 한 번만", async () => {
  const hwp = pack([1, 2, 3].map(i => section(["업무계획 ", atno(0, 1)], `본문 ${i}`)), { info: docInfo({ sections: 3 }) })
  assert.equal((await md(hwp)).split("업무계획").length - 1, 1)
  assert.match(await md(hwp), /^업무계획\n/)
})

test("쪽 번호와 전체 쪽수·장식뿐인 머리말은 뺀다", async () => {
  const out = await md(pack([section(["- ", atno(0, 1), " / ", atno(6, 1), " -"], "본문 글")]))
  assert.equal(out, "본문 글\n\n끝줄")
})

test("본문의 쪽 번호 자리도 내지 않고, 표 번호 같은 저장된 번호는 그대로", async () => {
  const out = await md(pack([para(["목록 ", atno(0, 7), "쪽, 표 ", atno(4, 3)])]))
  assert.equal(out, "목록 쪽, 표 3")
})

test("쪽 번호가 없는 글자 아닌 머리말은 그대로 낸다", async () => {
  assert.match(await md(pack([section(["2026. 12. 14."], "본문 글")])), /^2026\\?\. 12\\?\. 14/)
})
