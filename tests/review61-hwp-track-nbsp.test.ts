/**
 * 61차 리뷰: HWP 5.x 변경 추적으로 지운 구간의 묶음 빈칸(0x1e)·고정폭 빈칸(0x1f)이 지움에서 빠졌다.
 * 파서(record.ts appendParaText)는 지운 구간에서 0x20 이상 글자·탭·강제 줄 나눔만 숨겨, 지운 "삭제된글 + 0x1e" 의 묶음 빈칸이
 * U+00A0 으로 남았다: "앞글 [삭제된글 + 0x1e]뒷글" 이 빈칸 둘이 든 "앞글", "뒷글" 사이(HWPX 는 deleteBegin~deleteEnd 사이 hp:nbSpace 도 숨긴다).
 * HWP 패치의 지움 수락(hwp5-track-accept.ts)도 같은 규칙이라 패치본에 그 빈칸이 남았다.
 * 지운 구간의 묶음·고정폭 빈칸도 글자로 숨기고(파서), 수락에서 지운다(패치). HWPX 쪽은 review61-track-del-ctrl-hwpx
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parseSection, createHwp5DocState } from "../src/hwp5/body.js"
import { acceptTrackedDeletes } from "../src/roundtrip/hwp5-track-accept.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG } from "../src/hwp5/record.js"

function records(text: number[], del: [number, number]) {
  const t = Buffer.alloc(text.length * 2)
  text.forEach((c, k) => t.writeUInt16LE(c, k * 2))
  const h = Buffer.alloc(24); h.writeUInt32LE(text.length, 0); h.writeUInt16LE(1, 12); h.writeUInt16LE(1, 14)
  const rt = Buffer.alloc(12); rt.writeUInt32LE(del[0], 0); rt.writeUInt32LE(del[1], 4); rt.writeUInt32LE((0x11 << 24) >>> 0, 8)
  const rec = (tagId: number, level: number, data: Buffer) => ({ tagId, level, size: data.length, data })
  return [rec(TAG_PARA_HEADER, 0, h), rec(TAG_PARA_TEXT, 1, t), rec(TAG_CHAR_SHAPE, 1, Buffer.alloc(8)), rec(TAG_PARA_RANGE_TAG, 1, rt)]
}
const codes = (s: string) => [...s].map(c => c.charCodeAt(0))

for (const [name, sp] of [["묶음 빈칸 0x1e", 0x1e], ["고정폭 빈칸 0x1f", 0x1f]] as const) {
  test(`${name}: 지운 구간 안이면 파서가 숨기고 패치 수락도 지운다`, () => {
    // "앞글 " + [삭제된글 + 빈칸] + "뒷글" + 문단 끝, 지운 구간 = 3..8
    const text = [...codes("앞글 "), ...codes("삭제된글"), sp, ...codes("뒷글"), 0x0d]
    const recs = records(text, [3, 8])
    const doc = createHwp5DocState()
    ;(doc as { trackChanges?: boolean }).trackChanges = true
    const blocks = parseSection(recs, null, [], 1, doc)
    assert.equal(blocks[0]?.text, "앞글 뒷글", `파서 글 ${JSON.stringify(blocks[0]?.text)}`)
    const acc = acceptTrackedDeletes(recs)
    const kept = acc!.records.find(r => r.tagId === TAG_PARA_TEXT)!.data
    const left: number[] = []
    for (let o = 0; o + 1 < kept.length; o += 2) left.push(kept.readUInt16LE(o))
    assert.ok(!left.includes(sp), `수락 뒤 남은 글자 ${left.map(c => c.toString(16)).join(" ")}`)
  })
}
