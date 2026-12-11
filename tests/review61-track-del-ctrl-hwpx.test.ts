/**
 * 61차 리뷰: HWPX 변경 추적으로 지운 구간(deleteBegin~deleteEnd) 안의 글자 요소가 지움에서 빠진다.
 * section-walker 는 지운 구간에서 글 노드(hp:t 글)만 숨기고 hp:tab·hp:nbSpace·hp:fwSpace·hp:lineBreak 는 그대로 낸다.
 * "앞글<지움>삭제<hp:tab/>글</지움>뒷글" → "앞글 뒷글"(지운 탭이 빈칸으로), 강제 줄 나눔이면 "앞글\n뒷글". 한컴 최종본은 "앞글뒷글".
 * HWP 5.x 는 탭·강제 줄 나눔은 숨기고 묶음·고정폭 빈칸만 남겨(review61-hwp-track-nbsp) 두 형식의 같은 문서 글이 다르다.
 * 지운 구간의 hp:tab·hp:br·hp:lineBreak·hp:fwSpace·hp:hwSpace·hp:nbSpace 는 최종본 글에 내지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"

const cases: Array<[string, string]> = [
  ["hp:tab", `<hp:tab width="4000" leader="0" type="1"/>`],
  ["hp:nbSpace", "<hp:nbSpace/>"],
  ["hp:fwSpace", "<hp:fwSpace/>"],
  ["hp:hwSpace", "<hp:hwSpace/>"],
  ["hp:lineBreak", "<hp:lineBreak/>"],
]
for (const [name, el] of cases) {
  test(`지운 구간 안 ${name} 는 최종본 글에 나오지 않는다`, async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx("앞글삭제된글뒷글"))
    const sec: string = await z.file("Contents/section0.xml").async("string")
    const next = sec.replace("<hp:t>앞글삭제된글뒷글</hp:t>", `<hp:t>앞글<hp:deleteBegin Id="1" TcId="1"/>삭제${el}글<hp:deleteEnd Id="1" TcId="1"/>뒷글</hp:t>`)
    assert.notEqual(next, sec, "전제: 글 자리를 찾았다")
    z.file("Contents/section0.xml", next)
    const u8: Uint8Array = await z.generateAsync({ type: "uint8array" })
    const r = await parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer)
    assert.equal(r.blocks[0]?.text, "앞글뒷글")
  })
}
