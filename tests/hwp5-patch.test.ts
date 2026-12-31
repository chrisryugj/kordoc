/**
 * patchHwp (HWP5 서식 보존 라운드트립 패치) 테스트 — 합성 CFB 컨테이너 기반.
 *
 * 검증 항목: 문단 텍스트 교체(nChars/CHAR_SHAPE/LINE_SEG 연쇄 갱신), 표 셀 수정,
 * no-op 바이트 동일성, 컨트롤 문단 graceful skip, 암호화 거부, 특수문자/길이 변화,
 * 비수정 스트림 바이트 보존.
 *
 * 이 파일은 본문 문단 글·서식. 표는 hwp5-patch-tables, 레코드 정합은 hwp5-patch-records,
 * 안전 게이트·실파일은 hwp5-patch-safety. 합성 빌더는 fixtures/hwp5-patch-fixture.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_TEXT } from "../src/hwp5/record.js"
import { CFB, rec, utf16, lineSeg36, paragraph, table2x2, buildHwp } from "./fixtures/hwp5-patch-fixture.js"

// ─── 테스트 ──────────────────────────────────────────

describe("patchHwp — 문단 텍스트 교체", () => {
  it("문단 수정이 적용되고 재파싱에 반영된다", async () => {
    const hwp = buildHwp([paragraph("첫 번째 문단입니다"), paragraph("두 번째 문단입니다")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const edited = md.replace("두 번째 문단입니다", "수정된 두 번째 문단")

    const r = await patchHwp(hwp, edited)
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const reparsed = parseHwp5Document(Buffer.from(r.data!))
    assert.ok(reparsed.markdown.includes("수정된 두 번째 문단"))
    assert.ok(reparsed.markdown.includes("첫 번째 문단입니다"))
    assert.equal(r.verification?.stats.added, 0)
    assert.equal(r.verification?.stats.removed, 0)
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("길이가 크게 달라져도 nChars/레코드 크기가 정합 (축소/확장)", async () => {
    const hwp = buildHwp([paragraph("원래 텍스트"), paragraph("바뀔 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const long = "이 텍스트는 원본보다 훨씬 길어서 레코드 크기 재계산을 시험합니다 ".repeat(20).trim()

    const r1 = await patchHwp(hwp, md.replace("바뀔 문단", long))
    assert.equal(r1.success, true)
    assert.equal(r1.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(r1.data!)).markdown.includes("시험합니다"))

    const r2 = await patchHwp(hwp, md.replace("바뀔 문단", "짧"))
    assert.equal(r2.success, true)
    assert.equal(r2.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(r2.data!)).markdown.includes("짧"))
  })

  it("특수문자/이모지(서로게이트 페어) 텍스트가 보존된다", async () => {
    const hwp = buildHwp([paragraph("교체 대상 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const special = "조건 x < 3 & \"y\" > 5 😀 별점"
    const r = await patchHwp(hwp, md.replace("교체 대상 문단", special))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("😀"))
  })

  it("no-op 패치는 원본과 바이트 동일", async () => {
    const hwp = buildHwp([paragraph("그대로인 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md)
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
  })
})

describe("patchHwp — 글머리표 문단 (#179)", () => {
  // 문단 모양 0 보통 · 1 글머리표 1번. 글머리표 글자는 PUA(U+F09F) — 파서는 IR 글 앞에 그대로 붙이고 마크다운엔 표시값 "•" 로 낸다
  const paraShape = (headType: number, numberingId: number): Buffer => {
    const b = Buffer.alloc(54); b.writeUInt32LE((headType << 23) >>> 0, 0); b.writeUInt16LE(numberingId, 30); return b
  }
  const bulletRec = Buffer.alloc(20); bulletRec.writeUInt16LE(0xf09f, 12)
  const docInfo = Buffer.concat([rec(0x19, 0, paraShape(0, 0)), rec(0x19, 0, paraShape(3, 1)), rec(0x18, 0, bulletRec)])
  const bulleted = (text: string): Buffer => { const p = paragraph(text); p.writeUInt16LE(1, 4 + 8); return p } // PARA_HEADER paraShapeId
  const hwp = buildHwp([paragraph("첫 문단"), bulleted("구축된 A 기반"), paragraph("끝 문단")], 0, docInfo)
  const md = parseHwp5Document(Buffer.from(hwp)).markdown
  const reread = (data: Uint8Array): string => parseHwp5Document(Buffer.from(data)).markdown

  it("마크다운의 글머리표(표시값)는 떼고 글만 고친다 — 글머리표가 두 번 나오지 않는다", async () => {
    assert.ok(md.includes("• 구축된 A 기반"), md)
    const r = await patchHwp(hwp, md.replace("• 구축된 A 기반", "• 구축된 A 기반 B"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    const out = reread(r.data!)
    assert.ok(out.includes("• 구축된 A 기반 B"), out)
    assert.ok(!out.includes("• •"), out)
  })

  it("글머리표 앞에 넣은 글은 글머리표 뒤에 넣고 알린다 — 기호는 문단 모양", async () => {
    const r = await patchHwp(hwp, md.replace("• 구축된 A 기반", "[표시] • 구축된 A 기반"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.ok(r.skipped.length > 0 && r.skipped.every(s => s.partial && s.reason.includes("앞에 넣은 글")), JSON.stringify(r.skipped))
    const out = reread(r.data!)
    assert.ok(out.includes("• [표시] 구축된 A 기반") && !out.includes("• •"), out)
  })

  it("글머리표를 지운 줄은 글만 적용하고 알린다 — 글머리표는 문단 모양이라 남는다", async () => {
    const r = await patchHwp(hwp, md.replace("• 구축된 A 기반", "구축된 A 기반 C"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.ok(r.skipped.every(s => s.partial), JSON.stringify(r.skipped))
    assert.ok(reread(r.data!).includes("• 구축된 A 기반 C"))
  })
})

describe("patchHwp — 붙인 글의 서식은 마크다운대로", () => {
  const charShape = (attr: number): Buffer => { const b = Buffer.alloc(74); b.writeUInt32LE(100, 42); b.writeUInt32LE(attr, 46); return b }
  // 글자 모양 0 보통 · 1 굵게 · 2 위첨자
  const docInfo = Buffer.concat([rec(0x15, 0, charShape(0)), rec(0x15, 0, charShape(0x02)), rec(0x15, 0, charShape(1 << 15))])
  function styled(text: string, runs: Array<[number, number]>): Buffer {
    const header = Buffer.alloc(24)
    header.writeUInt32LE(text.length + 1, 0)
    header.writeUInt16LE(runs.length, 12)
    header.writeUInt16LE(1, 16)
    const cs = Buffer.alloc(runs.length * 8)
    runs.forEach(([p, id], k) => { cs.writeUInt32LE(p, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])), rec(0x44, 1, cs), rec(0x45, 1, lineSeg36())])
  }
  const reread = (data: Uint8Array): string => parseHwp5Document(Buffer.from(data)).markdown

  it("굵은 문단 끝 표지 밖에 붙인 글은 굵게를 물려받지 않는다 — 표지 안이면 굵게", async () => {
    const hwp = buildHwp([paragraph("첫 문단"), styled("굵은 제목입니다", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("**굵은 제목입니다**"), md)
    const r = await patchHwp(hwp, md.replace("**굵은 제목입니다**", "**굵은 제목입니다** 붙인 글"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("**굵은 제목입니다** 붙인 글"), reread(r.data!))
    const r2 = await patchHwp(hwp, md.replace("**굵은 제목입니다**", "**굵은 제목입니다 안쪽**"))
    assert.ok(reread(r2.data!).includes("**굵은 제목입니다 안쪽**"))
  })

  it("굵게만 뺀 짝 글자 모양이 없으면 DocInfo 에 만들어 붙이고 ID_MAPPINGS 개수를 올린다", async () => {
    // 글자 모양 0 굵게(크기 100) · 1 보통(크기 200) — 0 의 굵게 뺀 짝이 없다
    const big = (attr: number): Buffer => { const b = charShape(attr); b.writeUInt32LE(200, 42); return b }
    const idMappings = Buffer.alloc(72); idMappings.writeInt32LE(2, 36)
    const di = Buffer.concat([rec(0x11, 0, idMappings), rec(0x15, 0, charShape(0x02)), rec(0x15, 0, big(0)), rec(0x19, 0, Buffer.alloc(54))])
    const hwp = buildHwp([paragraph("첫 문단"), styled("굵은 제목입니다", [[0, 0]]), paragraph("끝 문단")], 0, di)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("**굵은 제목입니다**"), md)
    const r = await patchHwp(hwp, md.replace("**굵은 제목입니다**", "**굵은 제목입니다** 붙인 글"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("**굵은 제목입니다** 붙인 글"), reread(r.data!))
    const out = CFB.read(Buffer.from(r.data!), { type: "buffer" })
    const recs = readRecords(Buffer.from(CFB.find(out, "/DocInfo").content))
    assert.equal(recs.filter(x => x.tagId === 0x15).length, 3)
    assert.equal(recs.find(x => x.tagId === 0x11)!.data.readInt32LE(36), 3)
    assert.equal(recs[3].tagId, 0x15) // 마지막 CHAR_SHAPE 바로 뒤
    assert.equal(recs[3].data.readUInt32LE(46), 0) // 굵게 뺀 사본
  })

  const pairsOf = (data: Uint8Array, startsWith: string): number[][] => {
    const recs = readRecords(Buffer.from(CFB.find(CFB.read(Buffer.from(data), { type: "buffer" }), "/BodyText/Section0").content))
    const ti = recs.findIndex(x => x.tagId === TAG_PARA_TEXT && x.data.toString("utf16le").startsWith(startsWith))
    const cs = recs[ti + 1].data
    const out: number[][] = []
    for (let o = 0; o + 8 <= cs.length; o += 8) out.push([cs.readUInt32LE(o), cs.readUInt32LE(o + 4)])
    return out
  }

  it("굵게 없던 문단에 새로 쓴 굵은 낱말은 굵게로 — DocInfo 에 굵게를 더한 글자 모양을 만든다", async () => {
    const idMappings = Buffer.alloc(72); idMappings.writeInt32LE(1, 36)
    const di = Buffer.concat([rec(0x11, 0, idMappings), rec(0x15, 0, charShape(0)), rec(0x19, 0, Buffer.alloc(54))])
    const hwp = buildHwp([paragraph("첫 문단"), styled("보통 문단입니다", [[0, 0]]), paragraph("끝 문단")], 0, di)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("보통 문단입니다", "보통 **강조** 문단입니다"))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("보통 **강조** 문단입니다"), reread(r.data!))
    const recs = readRecords(Buffer.from(CFB.find(CFB.read(Buffer.from(r.data!), { type: "buffer" }), "/DocInfo").content))
    assert.equal(recs.filter(x => x.tagId === 0x15).length, 2)
    assert.equal(recs.find(x => x.tagId === 0x11)!.data.readInt32LE(36), 2)
    assert.equal(recs[2].data.readUInt32LE(46) & 0x2, 0x2) // 새 글자 모양은 굵게
    assert.deepEqual(pairsOf(r.data!, "보통"), [[0, 0], [3, 1], [5, 0]])
  })

  it("바뀌지 않은 글의 강조를 뗀 편집은 글만 고치고 부분 적용으로 알린다 (HWPX 와 같다)", async () => {
    const hwp = buildHwp([paragraph("첫 문단"), styled("굵은 제목입니다", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("**굵은 제목입니다**", "굵은 제목입니다 수정"))
    assert.equal(r.applied, 1)
    assert.ok(r.skipped.some(s => s.partial && /강조/.test(s.reason)), JSON.stringify(r.skipped))
  })

  it("한 문단 두 곳을 고쳐도 사이 글의 글자 모양은 그대로 — 바뀐 낱말 자리만 고친다", async () => {
    // "가운데"만 큰 글자(마크다운에 안 보이는 모양) — 종전엔 처음~끝을 한 덩어리로 다시 써 가운데 run 이 사라졌다
    const big = (attr: number): Buffer => { const b = charShape(attr); b.writeUInt32LE(200, 42); return b }
    const di = Buffer.concat([rec(0x15, 0, charShape(0)), rec(0x15, 0, big(0))])
    const hwp = buildHwp([paragraph("첫 문단"), styled("처음 가운데 끝", [[0, 0], [3, 1], [6, 0]]), paragraph("끝 문단")], 0, di)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("처음 가운데 끝"), md)
    const r = await patchHwp(hwp, md.replace("처음 가운데 끝", "앞변경 가운데 뒤변경"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.ok(reread(r.data!).includes("앞변경 가운데 뒤변경"), reread(r.data!))
    assert.deepEqual(pairsOf(r.data!, "앞변경"), [[0, 0], [4, 1], [7, 0]])
  })

  it("문단 끝에 붙인 글의 글자 모양은 끝 표시까지 덮는다 — 끝 표시만 남은 run 을 두지 않는다", async () => {
    // 끝 표시만 남은 run 이 생기면 run 수가 늘어 파서의 대표 글자 모양(run 최빈값)이 바뀌고 제목 판정이 뒤집혔다
    const hwp = buildHwp([paragraph("첫 문단"), styled("굵은 제목", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("**굵은 제목**", "**굵은 제목** 붙인 글"))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("**굵은 제목** 붙인 글"), reread(r.data!))
    assert.deepEqual(pairsOf(r.data!, "굵은 제목"), [[0, 1], [5, 0]])
  })

  it("한컴 PUA 기호가 든 문단도 바뀐 자리만 고친다 — 기호는 원문 그대로, 굵은 기호 뒤에 붙인 글은 보통", async () => {
    // U+F02B1 은 IR 에 "①" 로 보인다 — 종전엔 원문과 맞대지 못해 문단을 통째 다시 써 기호가 "①" 로 바뀌고 문단 전체가 굵어졌다
    const hwp = buildHwp([paragraph("첫 문단"), styled("\u{F02B1} 대금 지급기한 단축", [[0, 1], [2, 0]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("**①** 대금 지급기한 단축"), md)
    const r = await patchHwp(hwp, md.replace("**①** 대금 지급기한 단축", "**①** 대금 지급기한 단축 수정"))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("**①** 대금 지급기한 단축 수정"), reread(r.data!))
    assert.deepEqual(pairsOf(r.data!, "\u{F02B1}"), [[0, 1], [2, 0]])
  })

  it("강제 줄바꿈 문단 끝에 붙인 글 — 마크다운 맨 줄바꿈을 줄바꿈으로 맞대 바뀐 자리만 고친다", async () => {
    // 줄바꿈 문단도 강조 표지를 줄마다 낸다. 표지 안에 붙인 글은 굵게, 밖에 붙인 글은 보통 글이다
    const hwp = buildHwp([paragraph("첫 문단"), styled("붙임 1. 지침\n2. 질의응답", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("**붙임 1. 지침**\n**2. 질의응답**"), md)
    for (const [to, pairs] of [["**2. 질의응답 수정**", [[0, 1]]], ["**2. 질의응답** 수정", [[0, 1], ["붙임 1. 지침\n2. 질의응답".length, 0]]]] as const) {
      const r = await patchHwp(hwp, md.replace("**2. 질의응답**", to))
      assert.deepEqual(r.skipped, [])
      assert.equal(r.verification?.stats.modified, 0, reread(r.data!))
      assert.deepEqual(pairsOf(r.data!, "붙임"), pairs)
      assert.ok(reread(r.data!).includes(`**붙임 1. 지침**\n${to}`), reread(r.data!))
    }
  })

  it("이중 공백이 마크다운에 그대로 보이는 문단도 고친다 — 원문 띄어쓰기는 그대로", async () => {
    const hwp = buildHwp([paragraph("첫 문단"), styled("Ι  세금포인트 혜택  Ι", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("**Ι  세금포인트 혜택  Ι**"), md)
    const r = await patchHwp(hwp, md.replace("**Ι  세금포인트 혜택  Ι**", "**Ι  세금포인트 혜택  Ι** 수정"))
    assert.deepEqual(r.skipped, [])
    assert.ok(reread(r.data!).includes("**Ι  세금포인트 혜택  Ι** 수정"), reread(r.data!))
  })

  it("문단 끝 표시만 위첨자인 문단 끝에 붙인 글은 마지막 글자 모양을 받는다", async () => {
    const hwp = buildHwp([paragraph("첫 문단"), styled("보통 글자 문단입니다", [[0, 0], [11, 2]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("보통 글자 문단입니다") && !md.includes("<sup>"), md)
    const r = await patchHwp(hwp, md.replace("보통 글자 문단입니다", "보통 글자 문단입니다 수정"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const out = reread(r.data!)
    assert.ok(out.includes("보통 글자 문단입니다 수정") && !out.includes("<sup>"), out)
  })
})

describe("patchHwp — 같은 글 문단", () => {
  it("같은 글이 본문과 표 칸에 함께 있어도 본문끼리 등장 순서로 짝짓는다 (칸은 표 경로 몫)", async () => {
    const hwp = buildHwp([paragraph("연구소장 귀하"), table2x2([["연구소장 귀하", "가"], ["나", "다"]]), paragraph("연구소장 귀하")])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.equal(md.split("연구소장 귀하").length - 1, 3, md)
    const i = md.lastIndexOf("연구소장 귀하")
    const edited = md.slice(0, i) + "연구소장 귀하 수정" + md.slice(i + "연구소장 귀하".length)
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, edited)
  })
})

describe("patchHwp — 본문 문단 다중줄 (<br> 규약, §4b)", () => {
  it("keepLineseg: 단일줄 문단을 <br> 다중줄로 수정 — 0x000a 기록 + LINE_SEG 합성", async () => {
    const hwp = buildHwp([paragraph("주소 입력란")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("주소 입력란", "서울시 광진구<br>아차산로 123"), { keepLineseg: true })
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("서울시 광진구\n아차산로 123"), `다중줄 반영: ${re}`)
    const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content))
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("서울시"))
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 2, "PARA_HEADER lineSegCount=2")
    const ls = recs.slice(ti).find(rc => rc.tagId === 0x45)!
    assert.equal(ls.data.length, 72, "LINE_SEG 2세그 합성")
    assert.equal(ls.data.readInt32LE(36), 8, "seg1 textpos=8 (서울시 광진구=7 + 줄바꿈 1)")
  })

  it("원본 다중줄 문단 no-op은 바이트 동일", async () => {
    const hwp = buildHwp([paragraph("가나\n다라")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md)
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp), "no-op 바이트 불변")
  })

  it("원본 다중줄 문단 수정에 <br> 없어도 바뀐 자리만 고쳐 줄바꿈을 지킨다 (원문 글로 찾아 고치기)", async () => {
    const hwp = buildHwp([paragraph("가나\n다라")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("다라", "다라 수정"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("가나\n다라 수정"))
  })

  it("원본 다중줄 문단을 <br> 표기로 수정하면 적용된다", async () => {
    const hwp = buildHwp([paragraph("가나\n다라")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("가나\n다라", "가나<br>다라 수정"))
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("가나\n다라 수정"), `반영: ${re}`)
  })
})

describe("다중줄 <br> 표기 회귀 (hwp5-1/2/4)", () => {
  it("hwp5-1: 내용 동일 표기 변경(\\n→<br>)은 no-op — 문단 재기록·서식 파괴 방지", async () => {
    const hwp = buildHwp([paragraph("가나\n다라")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const edited = md.replace("가나\n다라", "가나<br>다라") // 표기만, 내용 동일
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 0, "내용 동일 표기 변경은 적용하지 않아야(no-op)")
    assert.deepEqual(new Uint8Array(r.data ?? hwp), hwp, "바이트 불변")
  })
  it("hwp5-2: 다중줄 <br> 패치 성공 시 verification 잔차가 없다", async () => {
    const hwp = buildHwp([paragraph("주소")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("주소", "서울시 광진구<br>아차산로 123"))
    assert.equal(r.applied, 1)
    assert.equal(r.verification?.stats.modified, 0, "완전 적용인데 modified 잔차가 나오면 안 됨")
  })
  it("hwp5-4: <br><br> 는 문단 분열 없이 단일 줄바꿈으로 기록", async () => {
    const hwp = buildHwp([paragraph("값")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("값", "첫줄<br><br>셋째줄"))
    assert.equal(r.applied, 1)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.doesNotMatch(re, /첫줄\n\n셋째줄/, "빈 줄로 문단이 분열되면 안 됨")
    assert.match(re, /첫줄\n셋째줄/, "단일 줄바꿈으로 유지")
  })
})

describe("patchHwp: 균등 띄어쓰기·글자 모양 run (바뀐 자리만 고친다)", () => {
  /** 여러 글자 모양 run 문단: runs: [시작 위치, 글자 모양 id] */
  function styledParagraph(text: string, runs: Array<[number, number]>): Buffer {
    const header = Buffer.alloc(24)
    header.writeUInt32LE(text.length + 1, 0)
    header.writeUInt16LE(runs.length, 12)
    header.writeUInt16LE(1, 16)
    const cs = Buffer.alloc(runs.length * 8)
    runs.forEach(([p, id], k) => { cs.writeUInt32LE(p, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return Buffer.concat([
      rec(0x42, 0, header),
      rec(0x43, 1, Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])),
      rec(0x44, 1, cs),
      rec(0x45, 1, lineSeg36()),
    ])
  }

  function paraRecords(data: Uint8Array, needle: string): { text: string; cs: Array<[number, number]> } {
    const cfb = CFB.read(Buffer.from(data), { type: "buffer" })
    const si = cfb.FullPaths.findIndex((x: string) => /BodyText\/Section0$/i.test(x))
    const recs = readRecords(Buffer.from(cfb.FileIndex[si].content as Uint8Array))
    for (let i = 0; i < recs.length; i++) {
      if (recs[i].tagId !== TAG_PARA_TEXT) continue
      const text = recs[i].data.toString("utf16le").replace(/\r$/, "")
      if (!text.includes(needle)) continue
      const csRec = recs[i + 1]
      const cs: Array<[number, number]> = []
      for (let o = 0; o + 8 <= csRec.data.length; o += 8) cs.push([csRec.data.readUInt32LE(o), csRec.data.readUInt32LE(o + 4)])
      return { text, cs }
    }
    throw new Error(`문단 없음: ${needle}`)
  }

  it("마크다운이 접어 보인 \"대    상\" 은 고치지 않은 자리에서 원문 띄어쓰기 그대로, 굵은 값 run 은 위치만 밀린다", async () => {
    // "대    상: " 8자 보통(1) · "9세 " 굵게(2) · "여성" 보통(1)
    const hwp = buildHwp([styledParagraph("대    상: 9세 여성", [[0, 1], [8, 2], [11, 1]]), paragraph("다음 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("대 상: 9세 여성"), md)
    const r = await patchHwp(hwp, md.replace("대 상: 9세 여성", "대 상: 12세 여성"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const { text, cs } = paraRecords(r.data!, "여성")
    assert.equal(text, "대    상: 12세 여성", "균등 띄어쓰기 보존")
    assert.deepEqual(cs, [[0, 1], [8, 2], [12, 1]], "굵은 값 run 유지, 뒤 run 은 길이 차만큼")
  })
})

describe("patchHwp — 미기입 누름틀 문단 (안내문은 파서처럼 빼고 맞대고, 그 자리에 쓴 값은 누름틀에 채운다)", () => {
  const GUIDE = "이곳을 마우스로 누르고 내용을 입력하세요."
  function clickHereParagraph(label: string, level = 0, command = `Clickhere:set:${GUIDE.length + 38}:Direction:wstring:${GUIDE.length}:${GUIDE} HelpState:wstring:0:  `): Buffer {
    const ext = (ch: number): Buffer => { const b = Buffer.alloc(16); b.writeUInt16LE(ch, 0); b.write("klc%", 2, "ascii"); b.writeUInt16LE(ch, 14); return b }
    const textData = Buffer.concat([utf16(label), ext(0x03), utf16(GUIDE), ext(0x04), Buffer.from([0x0d, 0x00])])
    const header = Buffer.alloc(24)
    header.writeUInt32LE(textData.length / 2, 0)
    header.writeUInt32LE((1 << 3) | (1 << 4), 4) // ctrlMask: 필드 시작·끝
    header.writeUInt16LE(3, 12)
    header.writeUInt16LE(1, 16)
    // 글자 모양: 라벨 0 · 안내문 7(한글이 빨간 기울임을 따로 건다) · 누름틀 끝부터 0
    const cs = Buffer.alloc(24)
    cs.writeUInt32LE(0, 0); cs.writeUInt32LE(0, 4)
    cs.writeUInt32LE(label.length + 8, 8); cs.writeUInt32LE(7, 12)
    cs.writeUInt32LE(label.length + 8 + GUIDE.length, 16); cs.writeUInt32LE(0, 20)
    const head = Buffer.alloc(7)
    head.writeUInt32LE(1, 0) // 속성 bit 15(내용 수정됨) 꺼짐 — 미기입
    head.writeUInt16LE(command.length, 5)
    return Buffer.concat([
      rec(0x42, level, header),
      rec(0x43, level + 1, textData),
      rec(0x44, level + 1, cs),
      rec(0x45, level + 1, lineSeg36()),
      rec(0x47, level + 1, Buffer.concat([Buffer.from("klc%", "ascii"), head, utf16(command), Buffer.alloc(4)])),
    ])
  }

  /** 2×2 표 — 칸 문단을 레코드째 받는다 (table2x2 와 같은 꼴) */
  function tableOf(cellParas: Buffer[][]): Buffer {
    const anchorHeader = Buffer.alloc(24)
    const ctrlChar = Buffer.alloc(16)
    ctrlChar.writeUInt16LE(0x0b, 0)
    ctrlChar.write(" lbt", 2, "ascii")
    ctrlChar.writeUInt16LE(0x0b, 14)
    const anchorText = Buffer.concat([ctrlChar, Buffer.from([0x0d, 0x00])])
    anchorHeader.writeUInt32LE(anchorText.length / 2, 0)
    anchorHeader.writeUInt32LE(1 << 11, 4)
    anchorHeader.writeUInt16LE(1, 12)
    anchorHeader.writeUInt16LE(1, 16)
    const tableData = Buffer.alloc(8)
    tableData.writeUInt16LE(2, 4)
    tableData.writeUInt16LE(2, 6)
    const parts = [rec(0x42, 0, anchorHeader), rec(0x43, 1, anchorText), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36)),
      rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, tableData)]
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
      const lh = Buffer.alloc(34)
      lh.writeUInt16LE(1, 0); lh.writeUInt16LE(c, 8); lh.writeUInt16LE(r, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
      parts.push(rec(0x48, 2, lh), cellParas[r][c])
    }
    return Buffer.concat(parts)
  }

  const section = (data: Uint8Array) => {
    const cfb = CFB.read(Buffer.from(data), { type: "buffer" })
    const si = cfb.FullPaths.findIndex((x: string) => /BodyText\/Section0$/i.test(x))
    return readRecords(Buffer.from(cfb.FileIndex[si].content as Uint8Array))
  }

  it("라벨 옆에 쓴 값은 안내문 대신 누름틀 안에 넣고 수정 표시를 켠다 — 한글에서 눌러 입력한 것과 같다", async () => {
    const hwp = buildHwp([paragraph("머리 문단"), clickHereParagraph("성명 : "), paragraph("끝 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("성명 :") && !md.includes(GUIDE), md)
    const r = await patchHwp(hwp, md.replace("성명 :", "성명 : 홍길동"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("성명 : 홍길동"))
    const recs = section(r.data!)
    const text = recs.find(x => x.tagId === TAG_PARA_TEXT && x.data.toString("utf16le").startsWith("성명"))!.data
    // "성명 : " + 누름틀 시작(8) + 값 + 누름틀 끝(8) + 문단 끝 — 안내문은 값으로 바뀐다
    assert.equal(text.subarray(10 + 16, 10 + 16 + 6).toString("utf16le"), "홍길동")
    assert.equal(text.readUInt16LE(10 + 16 + 6), 0x04)
    assert.ok(!text.toString("utf16le").includes(GUIDE))
    const ctrl = recs.find(x => x.tagId === 0x47 && x.data.subarray(0, 4).toString("ascii") === "klc%")!
    assert.ok(ctrl.data.readUInt32LE(4) & (1 << 15), "수정됨 비트")
    // 값은 안내문의 빨간 기울임(7)이 아니라 앞 라벨 모양(0) — 한글이 직접 채운 누름틀처럼 한 run 으로 합쳐진다
    const csRec = recs[recs.indexOf(recs.find(x => x.tagId === TAG_PARA_TEXT && x.data.toString("utf16le").startsWith("성명"))!) + 1]
    assert.deepEqual([...csRec.data], [0, 0, 0, 0, 0, 0, 0, 0])
  })

  it("누름틀만 든 표 칸(마크다운에선 빈칸)에 쓴 값도 누름틀에 채운다", async () => {
    const hwp = buildHwp([tableOf([[paragraph("성명", 2), clickHereParagraph("", 2)], [paragraph("직업", 2), paragraph("회사원", 2)]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(!md.includes(GUIDE), md)
    const edited = md.replace(/\| 성명 \|\s*\|/, "| 성명 | 홍길동 |")
    assert.notEqual(edited, md, md)
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.ok(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown.includes("| 성명 | 홍길동 |"))
    const recs = section(r.data!)
    assert.ok(!recs.some(x => x.tagId === TAG_PARA_TEXT && x.data.toString("utf16le").includes(GUIDE)))
    assert.ok(recs.find(x => x.tagId === 0x47 && x.data.subarray(0, 4).toString("ascii") === "klc%")!.data.readUInt32LE(4) & (1 << 15))
  })

  it("옛 꼴 명령(안내문;메모;)의 누름틀에도 채운다", async () => {
    const hwp = buildHwp([clickHereParagraph("성명 : ", 0, `${GUIDE};성명을 적는 자리;`)])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("성명 :") && !md.includes(GUIDE), md)
    const r = await patchHwp(hwp, md.replace("성명 :", "성명 : 홍길동"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const recs = section(r.data!)
    assert.ok(!recs.find(x => x.tagId === TAG_PARA_TEXT)!.data.toString("utf16le").includes(GUIDE))
    assert.ok(recs.find(x => x.tagId === 0x47)!.data.readUInt32LE(4) & (1 << 15))
  })

  it("누름틀과 떨어진 자리를 고치면 안내문은 그대로 둔다", async () => {
    const hwp = buildHwp([clickHereParagraph("신청인 성명 : ")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("신청인 성명 :", "대표자 성명 :"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const recs = section(r.data!)
    assert.ok(recs.find(x => x.tagId === TAG_PARA_TEXT)!.data.toString("utf16le").includes(GUIDE))
    assert.equal(recs.find(x => x.tagId === 0x47)!.data.readUInt32LE(4) & (1 << 15), 0)
  })
})
