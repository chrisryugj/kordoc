/**
 * 65차 리뷰: 깨진 HWP 에서 구역이 통째로 빠져도 success + 경고 0건이던 자리. 배포용 구역은 한 바이트만 달라도 해제가 실패하는데 압축 바이트를
 * 레코드로 읽거나 그 구역부터 뒤를 모두 버렸고, 보통 문서는 첫 빈 구역 번호에서 멈췄으며, DocInfo 를 못 읽어 번호가 사라져도 조용했다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createCipheriv } from "node:crypto"
import { deflateRawSync } from "node:zlib"
import { convertToHwpx, parse } from "../src/index.js"
import { _decryptDistributePayload, _extractAesKey } from "../src/hwp5/crypto.js"
import { collectSections, openHwp5Container, sectionLimitWarning } from "../src/hwp5/parser.js"
import { docInfo, pack, para, rec, sectionXmls } from "./review65-hwp5.js"

const texts = ["첫째 구역 글", "둘째 구역 글", "셋째 구역 글"]
const raw = texts.map(t => deflateRawSync(para([t])))
const lossOf = (r: { warnings?: Array<{ code: string; message: string }> }): string[] => (r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE").map(w => w.message)

/** 배포용 구역 스트림: DISTRIBUTE_DOC_DATA(256바이트) + AES-128 ECB 본문 */
function viewText(body: Buffer): Buffer {
  const payload = Buffer.alloc(256, 7)
  const cipher = createCipheriv("aes-128-ecb", _extractAesKey(_decryptDistributePayload(payload)), null)
  cipher.setAutoPadding(false)
  const padded = Buffer.concat([body, Buffer.alloc((16 - body.length % 16) % 16)])
  return Buffer.concat([rec(28, 0, payload), cipher.update(padded), cipher.final()])
}
const distribution = (views: Buffer[], compressed = true): Buffer =>
  pack([], { compressed, flags: 4, info: docInfo({ sections: views.length }), rawSections: [], extra: Object.fromEntries(views.map((v, i) => [`/ViewText/Section${i}`, v])) })

test("배포용: 가운데 구역이 깨지면 그 구역만 빠지고 알린다, 변환도 partial", async () => {
  const views = raw.map(viewText)
  const ok = await parse(distribution(views))
  assert.ok(ok.success && texts.every(t => ok.markdown.includes(t)), "멀쩡한 배포용 문서")
  assert.deepEqual(lossOf(ok), [])
  views[1] = Buffer.from(views[1])
  views[1][260] ^= 1 // 본문 첫 AES 블록
  const r = await parse(distribution(views))
  assert.ok(r.success)
  assert.ok(r.markdown.includes(texts[0]) && r.markdown.includes(texts[2]), r.markdown)
  assert.match(lossOf(r).join(), /섹션 2 배포용 복호 실패/)
  const c = await convertToHwpx(distribution(views))
  assert.equal(c.partial, true)
  assert.ok((await sectionXmls(c.data)).includes(texts[2]))
})

test("배포용: 풀 수 있는 구역이 하나도 없으면 parse·convertToHwpx 모두 실패(빈 HWPX 를 내지 않는다)", async () => {
  const view = viewText(raw[0])
  view[260] ^= 1
  const r = await parse(distribution([view]))
  assert.equal(r.success, false)
  await assert.rejects(convertToHwpx(distribution([view])), /본문 구역을 하나도 복호하지 못했습니다/)
})

test("배포용: 압축 표시인데 압축하지 않은 본문은 종전대로 읽는다", async () => {
  const r = await parse(distribution([viewText(para([texts[0]]))]))
  assert.ok(r.success && r.markdown.includes(texts[0]))
  assert.deepEqual(lossOf(r), [])
})

test("보통 문서: 사이 구역 스트림이 없으면 뒤 구역은 읽고 알린다, 끝 구역이 없으면 문서 정보의 구역 수로 알린다", async () => {
  const extra = { "/BodyText/Section0": raw[0], "/BodyText/Section2": raw[2] }
  const gap = pack([], { compressed: true, info: docInfo({ sections: 3 }), rawSections: [], extra })
  const r = await parse(gap)
  assert.ok(r.success)
  assert.ok(r.markdown.includes(texts[0]) && r.markdown.includes(texts[2]), r.markdown)
  assert.match(lossOf(r).join(), /섹션 2 스트림을 찾지 못해/)
  assert.equal((await convertToHwpx(gap)).partial, true)

  const short = pack([], { compressed: true, info: docInfo({ sections: 3 }), rawSections: raw.slice(0, 2) })
  const s = await parse(short)
  assert.ok(s.success)
  assert.deepEqual(lossOf(s), ["구역 3개 중 2개만 찾아 나머지 구역 내용이 빠졌습니다"])
  assert.equal((await convertToHwpx(short)).partial, true)
  assert.deepEqual(lossOf(await parse(pack([], { compressed: true, info: docInfo({ sections: 2 }), rawSections: raw.slice(0, 2) })) as never), [])
})

test("DocInfo 압축이 깨지면 번호·서식이 빠졌다고 알린다", async () => {
  const info = docInfo({ shapes: [{ head: 2, num: 1 }], numberings: [{ formats: ["^1."] }] })
  assert.match((await parse(pack([para(["사업 개요"])], { compressed: true, info })) as { markdown: string }).markdown, /1\\?\. 사업 개요/)
  const r = await parse(pack([para(["사업 개요"])], { compressed: true, rawInfo: Buffer.concat([Buffer.from([0xff, 0xff]), deflateRawSync(info)]) }))
  assert.ok(r.success && r.markdown.includes("사업 개요"))
  assert.match(lossOf(r).join(), /문서 정보\(DocInfo\)를 읽지 못해/)
})

test("비압축 구역이 레코드 중간에서 잘리면 알린다", async () => {
  const body = Buffer.concat([para([texts[0]]), para([texts[1]])])
  const r = await parse(pack([], { rawSections: [body.subarray(0, body.length - 30)] }))
  assert.ok(r.success && r.markdown.includes(texts[0]))
  assert.match(lossOf(r).join(), /섹션 1: 레코드가 중간에 잘려/)
  assert.deepEqual(lossOf(await parse(pack([body])) as never), [])
})

test("압축하지 않은 배포용 구역: 복호문 끝 0 채움(AES 블록)은 잘린 레코드로 보지 않는다", async () => {
  for (const compressed of [true, false]) for (const t of ["가", "가나", "가나다", "가나다라"]) {
    const r = await parse(distribution([viewText(para([t]))], compressed))
    assert.ok(r.success && r.markdown === t)
    assert.deepEqual(lossOf(r), [], `${t} compressed=${compressed}`)
  }
})

test("변경 추적 구역 찾기: 적힌 구역 수가 65,535 여도 100번 뒤 첫 빈 번호에서 멈춘다, 100구역 넘는 사본은 다 읽는다", () => {
  let reads = 0
  const has = (n: number) => (i: number): Buffer | null => { reads++; return i < n ? Buffer.from([1]) : null }
  assert.equal(collectSections(has(1), [], 65_535).length, 1)
  assert.ok(reads <= 101, `${reads}번 찾음`)
  assert.equal(collectSections(has(150), [], 65_535).length, 150)
  const c = openHwp5Container(pack([para(["가"])]))
  assert.equal(sectionLimitWarning(c, 150, 200)?.message, "구역 200개 중 150개만 찾아 나머지 구역 내용이 빠졌습니다")
})
