/**
 * patchHwp 레코드 정합: PARA_TEXT 분해, 개체 앵커 문단, soft-wrap LINE_SEG 정리, 글이 바뀐 문단의 LINE_SEG 삭제, 압축 스트림 꼬리.
 * 합성 빌더는 fixtures/hwp5-patch-fixture.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { patchHwp, splitParaText } from "../src/roundtrip/hwp5-patch.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE } from "../src/hwp5/record.js"
import { FLAG_COMPRESSED } from "../src/hwp5/record.js"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { CFB, rec, utf16, lineSeg36, paragraph, table2x2, anchorParagraph, buildHwp } from "./fixtures/hwp5-patch-fixture.js"

describe("splitParaText — PARA_TEXT 분해 무손실/안전", () => {
  it("선두 개체(0x0b 16B) + 텍스트 + 문단끝 → 무손실 분해 + prefixUnits=8(WCHAR)", () => {
    const anchor = Buffer.alloc(16)
    anchor.writeUInt16LE(0x0b, 0); anchor.writeUInt16LE(0x0b, 14)
    const data = Buffer.concat([anchor, utf16("본문 텍스트"), Buffer.from([0x0d, 0x00])])
    const seg = splitParaText(data)
    assert.ok(seg)
    assert.equal(seg!.prefixUnits, 8)   // 개체 16바이트 = 8 WCHAR (control 확장 포함)
    assert.equal(seg!.suffixUnits, 1)   // 문단끝 0x0d
    assert.equal(seg!.core, "본문 텍스트")
    // 무손실 재조립 — prefix + core + suffix == 원본 (한컴 변조감지 방지의 근간)
    const re = Buffer.concat([seg!.prefix, Buffer.from(seg!.core, "utf16le"), seg!.suffix])
    assert.ok(re.equals(data))
  })

  it("탭 등 가시 control이 텍스트와 섞이면 null (보수적 미지원)", () => {
    const tab = Buffer.alloc(16); tab.writeUInt16LE(0x09, 0)
    const data = Buffer.concat([utf16("A"), tab, utf16("B"), Buffer.from([0x0d, 0x00])])
    assert.equal(splitParaText(data), null)
  })

  it("일반 텍스트 문단(control 없음)도 동일 경로로 무손실 분해", () => {
    const data = Buffer.concat([utf16("순수 텍스트 문단"), Buffer.from([0x0d, 0x00])])
    const seg = splitParaText(data)
    assert.ok(seg)
    assert.equal(seg!.prefixUnits, 0)
    assert.equal(seg!.core, "순수 텍스트 문단")
    const re = Buffer.concat([seg!.prefix, Buffer.from(seg!.core, "utf16le"), seg!.suffix])
    assert.ok(re.equals(data))
  })

  it("문단끝(0x0d)만 있는 빈 문단 → 빈 코어 분해 (suffix=문단끝)", () => {
    const seg = splitParaText(Buffer.from([0x0d, 0x00]))
    assert.ok(seg)
    assert.equal(seg!.core, "")
    assert.equal(seg!.prefixUnits, 0)
    assert.equal(seg!.suffixUnits, 1)
    assert.ok(Buffer.concat([seg!.prefix, seg!.suffix]).equals(Buffer.from([0x0d, 0x00])))
  })

  it("개체(0x0b)만 + 문단끝 빈 문단 → 개체는 prefix (새 텍스트가 개체 뒤에 붙도록)", () => {
    const anchor = Buffer.alloc(16)
    anchor.writeUInt16LE(0x0b, 0); anchor.writeUInt16LE(0x0b, 14)
    const data = Buffer.concat([anchor, Buffer.from([0x0d, 0x00])])
    const seg = splitParaText(data)
    assert.ok(seg)
    assert.equal(seg!.core, "")
    assert.equal(seg!.prefixUnits, 8)
    assert.equal(seg!.suffixUnits, 1)
    const re = Buffer.concat([seg!.prefix, Buffer.from(seg!.core, "utf16le"), seg!.suffix])
    assert.ok(re.equals(data))
  })

  it("탭(가시 control)만 있는 빈 문단 → null 유지 (보수적 미지원)", () => {
    const tab = Buffer.alloc(16); tab.writeUInt16LE(0x09, 0)
    assert.equal(splitParaText(Buffer.concat([tab, Buffer.from([0x0d, 0x00])])), null)
  })

  it("완전 빈 데이터 → 빈 코어 분해", () => {
    const seg = splitParaText(Buffer.alloc(0))
    assert.ok(seg)
    assert.equal(seg!.core, "")
    assert.equal(seg!.prefixUnits, 0)
    assert.equal(seg!.suffixUnits, 0)
  })

  it("코어 중간 강제 줄바꿈(0x0a)도 코어로 무손실 분해 (다중줄 지원)", () => {
    const data = Buffer.concat([utf16("가나"), Buffer.from([0x0a, 0x00]), utf16("다라"), Buffer.from([0x0d, 0x00])])
    const seg = splitParaText(data)
    assert.ok(seg)
    assert.equal(seg.core, "가나\n다라")
    assert.equal(seg.prefixUnits, 0)
    assert.equal(seg.suffixUnits, 1)
    const re = Buffer.concat([seg.prefix, Buffer.from(seg.core, "utf16le"), seg.suffix])
    assert.ok(re.equals(data), "무손실 재조립")
  })
})

describe("patchHwp — 개체 앵커 문단 (선두 control 보존)", () => {
  /** 패치본 Section0 레코드에서 개체 문단의 PARA_HEADER/PARA_TEXT/CHAR_SHAPE 정합 검증 */
  function inspectAnchorPara(data: Uint8Array) {
    const cfb = CFB.read(Buffer.from(data), { type: "buffer" })
    const si = cfb.FullPaths.findIndex((x: string) => /BodyText\/Section0$/i.test(x))
    const recs = readRecords(Buffer.from(cfb.FileIndex[si].content as Uint8Array))
    for (let i = 0; i < recs.length; i++) {
      if (recs[i].tagId !== TAG_PARA_HEADER || !(recs[i].data.readUInt32LE(4) & (1 << 11))) continue
      let text: Buffer | null = null, cs: Buffer | null = null
      for (let j = i + 1; j < recs.length && recs[j].level > recs[i].level; j++) {
        if (recs[j].level !== recs[i].level + 1) continue
        if (recs[j].tagId === TAG_PARA_TEXT && !text) text = recs[j].data
        else if (recs[j].tagId === TAG_CHAR_SHAPE && !cs) cs = recs[j].data
      }
      if (text) return { nChars: recs[i].data.readUInt32LE(0) & 0x7fffffff, charShapeCount: recs[i].data.readUInt16LE(12), text, cs: cs! }
    }
    throw new Error("개체 문단 없음")
  }

  it("선두 개체 + 본문 — 길이 변경 수정 시 개체 16바이트 보존 + nChars=WCHAR수 정합", async () => {
    const hwp = buildHwp([anchorParagraph("개체가 앞에 붙은 본문 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("개체가 앞에 붙은 본문 문단"), `렌더 확인: ${md}`)

    const r = await patchHwp(hwp, md.replace("개체가 앞에 붙은 본문 문단", "개체가 앞에 붙은 문단을 훨씬 더 길게 고친 본문"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)

    const re = parseHwp5Document(Buffer.from(r.data!))
    assert.ok(re.markdown.includes("훨씬 더 길게 고친 본문"))

    const { nChars, text } = inspectAnchorPara(r.data!)
    // nChars는 control 확장 WCHAR 포함 전체 WCHAR 수와 일치해야 한컴 변조감지를 통과
    assert.equal(nChars, text.length / 2, "nChars == PARA_TEXT WCHAR 총수")
    // 선두 개체 16바이트 원본 보존 (0x0b … 0x0b)
    assert.equal(text.readUInt16LE(0), 0x0b)
    assert.equal(text.readUInt16LE(14), 0x0b)
  })

  it("multi-run CHAR_SHAPE — 선두 개체 run 보존 + 코어 서식 유지, position < nChars", async () => {
    const hwp = buildHwp([anchorParagraph("서식 보존 검증 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("서식 보존 검증 문단", "서식 보존 검증 문단 수정"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)

    const { nChars, charShapeCount, cs } = inspectAnchorPara(r.data!)
    assert.equal(charShapeCount, cs.length / 8, "charShapeCount == CHAR_SHAPE run 수")
    // 개체 run(pos0,shape100) 보존 + 코어 run(pos8,shape200) 유지
    assert.equal(cs.readUInt32LE(0), 0)
    assert.equal(cs.readUInt32LE(4), 100)
    assert.equal(cs.readUInt32LE(8), 8)
    assert.equal(cs.readUInt32LE(12), 200)
    // 마지막 run position이 nChars 미만 (한컴 정합 요건)
    const lastPos = cs.readUInt32LE((cs.length / 8 - 1) * 8)
    assert.ok(lastPos < nChars, `CHAR_SHAPE 마지막 pos(${lastPos}) < nChars(${nChars})`)
  })

  it("keepLineseg: 개체 문단 LINE_SEG는 원본 그대로 보존 (단일화하지 않음)", async () => {
    const hwp = buildHwp([anchorParagraph("줄 레이아웃 보존 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("줄 레이아웃 보존 문단", "줄 레이아웃 보존"), { keepLineseg: true })
    assert.equal(r.applied, 1)
    // LINE_SEG(0x45) 레코드 바이트가 원본과 동일해야 함
    const orig = CFB.read(Buffer.from(hwp), { type: "buffer" })
    const patched = CFB.read(Buffer.from(r.data!), { type: "buffer" })
    const so = orig.FullPaths.findIndex((x: string) => /Section0$/i.test(x))
    const sp = patched.FullPaths.findIndex((x: string) => /Section0$/i.test(x))
    const ro = readRecords(Buffer.from(orig.FileIndex[so].content as Uint8Array))
    const rp = readRecords(Buffer.from(patched.FileIndex[sp].content as Uint8Array))
    const lsO = ro.find(r => r.tagId === 0x45)!
    const lsP = rp.find(r => r.tagId === 0x45)!
    assert.ok(lsO.data.equals(lsP.data), "LINE_SEG 원본 바이트 보존")
  })
})

// ─── soft-wrap LINE_SEG 정리 + 압축 꼬리 (#71) ───────────

/** 자동 줄바꿈(soft-wrap) 문단 — 줄바꿈 문자 없이 LINE_SEG 세그먼트만 다수 (셀 폭 개행 상태) */
function softWrapParagraph(text: string, segStarts: number[], level = 0): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length + 1, 0)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(segStarts.length, 16)      // lineSegCount
  const textData = Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])
  const segs = segStarts.map((pos, k) => {
    const ls = lineSeg36(k * 1320)
    ls.writeUInt32LE(pos, 0)                      // textpos
    return ls
  })
  return Buffer.concat([
    rec(0x42, level, header),
    rec(0x43, level + 1, textData),
    rec(0x44, level + 1, Buffer.alloc(8)),
    rec(0x45, level + 1, Buffer.concat(segs)),
  ])
}

/** 테스트용 CRC-32 (IEEE) — 소스 구현과 독립 산출 (반사 테이블 방식 대신 비트 루프) */
function crc32Ref(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

describe("patchHwp — soft-wrap LINE_SEG 정리 (#71, keepLineseg)", () => {
  const section0Records = (data: Uint8Array) =>
    readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0")!.content))

  it("keepLineseg: 2세그 문단의 단일행 축소 치환 — 범위 밖 세그먼트 제거 + lineSegCount 갱신", async () => {
    const hwp = buildHwp([softWrapParagraph("닭가슴살샌드위치일이삼사오육", [0, 10])]) // 14자, nChars 15
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("닭가슴살샌드위치일이삼사오육", "닭가슴살샌드위치"), { keepLineseg: true }) // 8자, nChars 9
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const recs = section0Records(r.data!)
    const hi = recs.findIndex(rc => rc.tagId === TAG_PARA_HEADER)
    const ls = recs.find(rc => rc.tagId === 0x45)!
    const nChars = recs[hi].data.readUInt32LE(0) & 0x7fffffff
    assert.equal(nChars, 9)
    assert.equal(ls.data.length, 36, "범위 밖 둘째 세그먼트가 제거되어 1세그")
    assert.equal(recs[hi].data.readUInt16LE(16), 1, "PARA_HEADER lineSegCount = 1")
    for (let o = 0; o < ls.data.length; o += 36) {
      assert.ok(ls.data.readUInt32LE(o) < nChars, "모든 세그 textpos < nChars")
    }
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("닭가슴살샌드위치"))
  })

  it("keepLineseg: 3세그 문단 축소 — 유효 범위 세그는 보존, 초과분만 제거", async () => {
    const text = "가나다라마바사아자차카타파하일이삼사오육칠팔구십" // 24자, nChars 25
    const hwp = buildHwp([softWrapParagraph(text, [0, 10, 20])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const shorter = "가나다라마바사아자차카타파하" // 14자 → nChars 15: seg 10 유효, seg 20 제거
    const r = await patchHwp(hwp, md.replace(text, shorter), { keepLineseg: true })
    assert.equal(r.success, true)
    const recs = section0Records(r.data!)
    const hi = recs.findIndex(rc => rc.tagId === TAG_PARA_HEADER)
    const ls = recs.find(rc => rc.tagId === 0x45)!
    assert.equal(ls.data.length, 72, "유효한 2세그 유지")
    assert.equal(recs[hi].data.readUInt16LE(16), 2)
    assert.equal(ls.data.readUInt32LE(36), 10, "유효한 둘째 세그 textpos 보존")
  })

  it("keepLineseg: 확장 치환은 LINE_SEG 원본 유지 — 전 세그 유효 범위", async () => {
    const hwp = buildHwp([softWrapParagraph("닭가슴살샌드위치일이삼사오육", [0, 10])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const longer = "닭가슴살샌드위치일이삼사오육칠팔구십" // 18자
    const r = await patchHwp(hwp, md.replace("닭가슴살샌드위치일이삼사오육", longer), { keepLineseg: true })
    assert.equal(r.success, true)
    const recs = section0Records(r.data!)
    const hi = recs.findIndex(rc => rc.tagId === TAG_PARA_HEADER)
    const ls = recs.find(rc => rc.tagId === 0x45)!
    assert.equal(ls.data.length, 72, "확장은 세그 원본 유지")
    assert.equal(recs[hi].data.readUInt16LE(16), 2)
  })
})

describe("patchHwp — 글이 바뀐 문단의 LINE_SEG 삭제 (#167)", () => {
  const section0Records = (data: Uint8Array) =>
    readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0")!.content))
  /** 문단 머리 hi 의 LINE_SEG 자식 레코드 (없으면 undefined) */
  const segOf = (recs: ReturnType<typeof readRecords>, hi: number) => {
    for (let j = hi + 1; j < recs.length && recs[j].level > recs[hi].level; j++) {
      if (recs[j].tagId === 0x45 && recs[j].level === recs[hi].level + 1) return recs[j]
    }
    return undefined
  }
  const text = "닭가슴살샌드위치일이삼사오육" // 14자, 원본 줄 나눔 [0, 10]

  for (const [label, next] of [["축소", "다른글로바꿈"], ["같은 길이", "가나다라마바사아자차카타파하"], ["확장", "가나다라마바사아자차카타파하일이삼사"]]) {
    it(`${label} 치환 — 바뀐 문단은 LINE_SEG 를 빼고 lineSegCount 0, 손대지 않은 문단은 바이트 그대로`, async () => {
      const hwp = buildHwp([softWrapParagraph(text, [0, 10]), paragraph("그대로 둘 문단")])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      const r = await patchHwp(hwp, md.replace(text, next))
      assert.equal(r.success, true)
      assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
      const before = section0Records(hwp)
      const recs = section0Records(r.data!)
      const [h0, h1] = recs.flatMap((rc, i) => rc.tagId === TAG_PARA_HEADER ? [i] : [])
      assert.equal(segOf(recs, h0), undefined, "바뀐 문단의 LINE_SEG 제거")
      assert.equal(recs[h0].data.readUInt16LE(16), 0, "PARA_HEADER lineSegCount = 0")
      const [, b1] = before.flatMap((rc, i) => rc.tagId === TAG_PARA_HEADER ? [i] : [])
      assert.ok(segOf(recs, h1)!.data.equals(segOf(before, b1)!.data), "손대지 않은 문단의 LINE_SEG 보존")
      assert.equal(recs[h1].data.readUInt16LE(16), 1)
      assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes(next))
    })
  }

  it("LINE_SEG 를 뺀 패치본도 다시 패치된다", async () => {
    const hwp = buildHwp([softWrapParagraph(text, [0, 10])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r1 = await patchHwp(hwp, md.replace(text, "첫 번째 수정"))
    const md1 = parseHwp5Document(Buffer.from(r1.data!)).markdown
    const r2 = await patchHwp(r1.data!, md1.replace("첫 번째 수정", "두 번째 수정"))
    assert.equal(r2.applied, 1, `${JSON.stringify(r2.skipped)}`)
    assert.ok(parseHwp5Document(Buffer.from(r2.data!)).markdown.includes("두 번째 수정"))
  })

  it("<br> 다중줄도 합성 대신 LINE_SEG 를 뺀다 — 강제 줄바꿈은 0x000a 로 남음", async () => {
    const hwp = buildHwp([paragraph("주소 입력란")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("주소 입력란", "서울시 광진구<br>아차산로 123"))
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const recs = section0Records(r.data!)
    const hi = recs.findIndex(rc => rc.tagId === TAG_PARA_HEADER)
    assert.equal(segOf(recs, hi), undefined)
    assert.equal(recs[hi].data.readUInt16LE(16), 0)
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("서울시 광진구\n아차산로 123"))
  })

  it("빈 문단(PARA_TEXT 생략형) 셀 채움도 LINE_SEG 를 뺀다", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 채운 값 |"))
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const recs = section0Records(r.data!)
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("채운 값"))
    assert.ok(ti > 0)
    assert.equal(segOf(recs, ti - 1), undefined)
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 0)
  })
})

describe("patchHwp — 압축 스트림 꼬리 (#71)", () => {
  /** 실파일 형식대로 raw deflate + 8바이트 꼬리(CRC32 LE + 비압축 크기 LE)로 압축 섹션 구성 */
  function buildCompressedHwp(sectionParts: Buffer[]): Uint8Array {
    const raw = Buffer.concat(sectionParts)
    const tail = Buffer.alloc(8)
    tail.writeUInt32LE(crc32Ref(raw), 0)
    tail.writeUInt32LE(raw.length >>> 0, 4)
    const fileHeader = Buffer.alloc(256)
    fileHeader.write("HWP Document File", 0, "ascii")
    fileHeader[35] = 5
    fileHeader.writeUInt32LE(FLAG_COMPRESSED, 36)
    const cfb = CFB.utils.cfb_new()
    CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
    CFB.utils.cfb_add(cfb, "/DocInfo", Buffer.alloc(0))
    CFB.utils.cfb_add(cfb, "/BodyText/Section0", Buffer.concat([deflateRawSync(raw), tail]))
    CFB.utils.cfb_add(cfb, "/PrvText", utf16("미리보기"))
    return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
  }

  it("재작성 압축 스트림에 한컴 8바이트 꼬리(CRC32+비압축 크기)가 복원된다", async () => {
    const hwp = buildCompressedHwp([paragraph("압축 문단 하나"), paragraph("바뀔 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("바뀔 문단", "수정된 문단"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)

    const stream = Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content)
    const body = stream.subarray(0, stream.length - 8)
    const inflated = inflateRawSync(body)          // 꼬리를 제외해도 온전한 deflate 스트림
    const t = stream.subarray(stream.length - 8)
    assert.equal(t.readUInt32LE(4), inflated.length, "꼬리 비압축 크기 필드")
    assert.equal(t.readUInt32LE(0), crc32Ref(inflated), "꼬리 CRC32 필드")
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("수정된 문단"), "꼬리 포함 스트림 재파싱 정상")
  })
})
