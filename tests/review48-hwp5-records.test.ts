/**
 * 48차 리뷰 재현: HWP5 레코드 수 상한·구역 블록 펼침.
 * - 레코드 50만 개에서 경고 없이 멈춰 뒤 문단을 버렸다(코퍼스 hwp5/big_file.hwp 문단 32,768개 중 25,640개). 가리기도 같은 함수라
 *   50만 번째 뒤 개인정보가 가린 사본에 그대로 남았다
 * - 블록 12만 개 넘는 구역이 push(...) 펼침 호출 스택 넘침으로 통째로 빠졌다(success true, 본문 0자)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateRawSync } from "node:zlib"
import { parseHwp5Document, openHwp5Container, readHwp5SectionStreams, readHwp5SectionRecords } from "../src/hwp5/parser.js"
import { redactDocument } from "../src/redact-doc.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import type { ParseWarning } from "../src/types.js"
import { paraHeader, paraText, charShape, rec, ctrlHeader, shapeComponent } from "./fixtures/hwp5-records.js"
import { packHwp5, CFB } from "./review48-hwp5.js"

/** 문단 n 개: 문단마다 PARA_HEADER·PARA_TEXT·CHAR_SHAPE + 빈 영역 태그 extra 개 */
function paras(n: number, extra: number, text = (i: number) => `문단${i}끝`): HwpRecord[] {
  const out: HwpRecord[] = []
  for (let i = 0; i < n; i++) {
    out.push(paraHeader(0), paraText(1, [text(i)]), charShape(1, [[0, 0]]))
    for (let k = 0; k < extra; k++) out.push(rec(0x46, 1, Buffer.alloc(0)))
  }
  return out
}

describe("HWP5 레코드 수 상한", () => {
  it("레코드 54만 개 구역도 끝 문단까지 읽는다 (종전 50만에서 경고 없이 멈춤)", () => {
    const N = 90_000 // 문단당 6레코드
    const r = parseHwp5Document(packHwp5([paras(N, 3)], { compressed: true }))
    assert.ok(r.markdown.includes("문단0끝"))
    assert.ok(r.markdown.includes(`문단${N - 1}끝`), "마지막 문단이 빠졌다")
    assert.equal((r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE").length, 0)
  })

  it("문서 레코드 상한은 구역을 합쳐 세고, 닿으면 그 구역에 PARTIAL_PARSE 경고", () => {
    const buf = packHwp5([paras(3, 0, i => `앞${i}`), paras(3, 0, i => `뒤${i}`)], { compressed: true })
    const c = openHwp5Container(buf)
    const warnings: ParseWarning[] = []
    const recs = readHwp5SectionRecords(c, readHwp5SectionStreams(c), warnings, 12)
    assert.deepEqual(recs.map(r => r?.length), [9, 3])
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0].code, "PARTIAL_PARSE")
    assert.equal(warnings[0].page, 2)
  })

  it("가리기: 50만 번째 레코드 뒤 문단의 전화번호도 가린다", async () => {
    const recs = paras(90_000, 3)
    recs.push(paraHeader(0), paraText(1, ["연락처 010-2345-6789"]), charShape(1, [[0, 0]]))
    const res = await redactDocument(packHwp5([recs], { compressed: true }))
    const out = CFB.read(Buffer.from(res.data!), { type: "buffer" })
    const sec = inflateRawSync(Buffer.from(CFB.find(out, "/BodyText/Section0").content))
    assert.equal(sec.indexOf(Buffer.from("010-2345-6789", "utf16le")), -1, "가린 사본에 전화번호가 남았다")
    assert.deepEqual(res.residual, [])
  })

  const big = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "hwp5", "big_file.hwp")
  it("코퍼스 hwp5/big_file.hwp(한 구역 레코드 638,984개) 문단 32,768개를 다 읽는다", { skip: !existsSync(big) }, () => {
    const r = parseHwp5Document(readFileSync(big))
    assert.equal(r.markdown.split("테스트합니다.").length - 1, 32768)
    assert.equal(r.warnings, undefined)
  })
})

describe("HWP5 구역 블록 펼침", () => {
  it("문단 12만 5천 개 구역이 호출 스택 넘침 없이 처음부터 끝까지 나온다", () => {
    const N = 125_000
    const r = parseHwp5Document(packHwp5([paras(N, 0)], { compressed: true }))
    assert.ok(r.markdown.includes("문단0끝") && r.markdown.includes(`문단${N - 1}끝`), `본문 ${r.markdown.length}자, 경고 ${JSON.stringify(r.warnings)}`)
  })

  it("글상자 하나에 문단 12만 5천 개여도 구역이 빠지지 않는다", () => {
    const N = 125_000
    const recs: HwpRecord[] = [paraHeader(0), paraText(1, ["앞글", { ctrl: "gso " }]), charShape(1, [[0, 0]]), ctrlHeader(1, "gso ", { tac: true, w: 1000, h: 1000 }),
      shapeComponent(2, "$rec", { orgW: 1000, orgH: 1000 }), rec(0x48, 2, Buffer.alloc(16))]
    for (let i = 0; i < N; i++) recs.push(paraHeader(2), paraText(3, [`글${i}끝`]), charShape(3, [[0, 0]]))
    const r = parseHwp5Document(packHwp5([recs], { compressed: true }))
    assert.ok(r.markdown.includes("앞글") && r.markdown.includes("글0끝") && r.markdown.includes(`글${N - 1}끝`), `본문 ${r.markdown.length}자, 경고 ${JSON.stringify(r.warnings)}`)
  })
})
