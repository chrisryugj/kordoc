/**
 * patchHwp (HWP5 서식 보존 라운드트립 패치) 테스트 — 합성 CFB 컨테이너 기반.
 *
 * 검증 항목: 문단 텍스트 교체(nChars/CHAR_SHAPE/LINE_SEG 연쇄 갱신), 표 셀 수정,
 * no-op 바이트 동일성, 컨트롤 문단 graceful skip, 암호화 거부, 특수문자/길이 변화,
 * 비수정 스트림 바이트 보존.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "module"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { patchHwp, splitParaText } from "../src/roundtrip/hwp5-patch.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { FLAG_ENCRYPTED, readRecords, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE } from "../src/hwp5/record.js"
import { FLAG_COMPRESSED, FLAG_TRACK_CHANGES } from "../src/hwp5/record.js"
import { deflateRawSync, inflateRawSync } from "node:zlib"

const require = createRequire(import.meta.url)
const CFB = require("cfb")

// ─── 합성 HWP 빌더 ───────────────────────────────────

function rec(tagId: number, level: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([header, data])
}

function utf16(s: string): Buffer {
  return Buffer.from(s, "utf16le")
}

/** 현실적 LINE_SEG 1세그(vPos·lineH=1200·textH=1200·lineSpc=120 → pitch 1320) — 다중줄 세그 합성 검증용 */
function lineSeg36(vPos = 0): Buffer {
  const ls = Buffer.alloc(36)
  ls.writeInt32LE(vPos, 4)   // 줄 세로 위치
  ls.writeInt32LE(1200, 8)   // 줄 높이
  ls.writeInt32LE(1200, 12)  // 텍스트 부분 높이
  ls.writeInt32LE(120, 20)   // 줄 간격
  return ls
}

/** PARA_HEADER(24B) + PARA_TEXT(+0x0d) + CHAR_SHAPE(8B) + LINE_SEG(36B) */
function paragraph(text: string, level = 0): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length + 1, 0) // nChars (문단끝 포함)
  header.writeUInt32LE(0, 4)               // ctrlMask
  header.writeUInt16LE(1, 12)              // charShapeCount
  header.writeUInt16LE(0, 14)              // rangeTagCount
  header.writeUInt16LE(1, 16)              // lineSegCount
  const textData = Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])
  return Buffer.concat([
    rec(0x42, level, header),
    rec(0x43, level + 1, textData),
    rec(0x44, level + 1, Buffer.alloc(8)),
    rec(0x45, level + 1, lineSeg36()),
  ])
}

/** 탭(인라인 컨트롤) 포함 문단 — ctrlMask에 탭 비트 세팅 */
function paragraphWithTab(text: string): Buffer {
  const tab = Buffer.alloc(16)
  tab.writeUInt16LE(0x09, 0)
  const textData = Buffer.concat([tab, utf16(text), Buffer.from([0x0d, 0x00])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(textData.length / 2, 0)
  header.writeUInt32LE(1 << 9, 4) // ctrlMask: 탭
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(1, 16)
  return Buffer.concat([
    rec(0x42, 0, header),
    rec(0x43, 1, textData),
    rec(0x44, 1, Buffer.alloc(8)),
    rec(0x45, 1, Buffer.alloc(36)),
  ])
}

/** PARA_TEXT 레코드 자체가 없는 빈 문단 — 한컴의 빈 문단 생략 저장형 (nChars=1, 문단끝만 계상).
 * LINE_SEG는 실파일처럼 실제 기하(lineH·lineSpc) 보유 — 빈 줄도 줄 높이는 있다 (다중줄 합성 검증용) */
function noTextParagraph(level = 0): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(1, 0)  // nChars = 1 (문단끝) — PARA_TEXT 없음
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(1, 16)
  return Buffer.concat([
    rec(0x42, level, header),
    rec(0x44, level + 1, Buffer.alloc(8)),
    rec(0x45, level + 1, lineSeg36()),
  ])
}

/** 2x2 표 (앵커 문단 + tbl 컨트롤 + 셀 4개). 셀 값 null = PARA_TEXT 생략형 빈 문단 */
/** 칸 값: 글 = 문단 하나, 배열 = 칸 안 문단 여럿, null = 빈 문단 */
function table2x2(cells: (string | string[] | null)[][]): Buffer {
  const anchorHeader = Buffer.alloc(24)
  const ctrlChar = Buffer.alloc(16)
  ctrlChar.writeUInt16LE(0x0b, 0)
  ctrlChar.write(" lbt", 2, "ascii") // "tbl " LE on-disk
  ctrlChar.writeUInt16LE(0x0b, 14)
  const anchorText = Buffer.concat([ctrlChar, Buffer.from([0x0d, 0x00])])
  anchorHeader.writeUInt32LE(anchorText.length / 2, 0)
  anchorHeader.writeUInt32LE(1 << 11, 4) // ctrlMask: 개체
  anchorHeader.writeUInt16LE(1, 12)
  anchorHeader.writeUInt16LE(1, 16)

  // HWP 5.0 명세 TABLE: 속성(4)·행 수·열 수·칸 간격·안 여백(4×2)·행별 칸 수(행×2)·테두리(2)·영역 수(2)
  const tableData = Buffer.alloc(18 + 2 * 2 + 4)
  tableData.writeUInt16LE(2, 4)
  tableData.writeUInt16LE(2, 6)
  tableData.writeUInt16LE(2, 18)
  tableData.writeUInt16LE(2, 20)

  const parts = [
    rec(0x42, 0, anchorHeader),
    rec(0x43, 1, anchorText),
    rec(0x44, 1, Buffer.alloc(8)),
    rec(0x45, 1, Buffer.alloc(36)),
    rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])),
    rec(0x4d, 2, tableData),
  ]
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 2; c++) {
      const lh = Buffer.alloc(34)
      const v = cells[r][c]
      lh.writeUInt16LE(Array.isArray(v) ? v.length : 1, 0)  // paraCount
      lh.writeUInt16LE(c, 8)  // colAddr
      lh.writeUInt16LE(r, 10) // rowAddr
      lh.writeUInt16LE(1, 12)
      lh.writeUInt16LE(1, 14)
      parts.push(rec(0x48, 2, lh))
      if (Array.isArray(v)) parts.push(...v.map(t => paragraph(t, 2)))
      else parts.push(v === null ? noTextParagraph(2) : paragraph(v, 2))
    }
  }
  return Buffer.concat(parts)
}

/** 병합셀 표 (HTML 렌더) — (0,0)이 colSpan=2로 첫 행 병합, 둘째 행은 일반 셀 2개. null = PARA_TEXT 생략형 빈 문단 */
function tableMerged(headerText: string, leftText: string | null, rightText: string): Buffer {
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

  // HWP 5.0 명세 TABLE: 행별 칸 수(첫 행 병합 1칸, 둘째 행 2칸)·테두리·영역 수 0
  const tableData = Buffer.alloc(18 + 2 * 2 + 4)
  tableData.writeUInt16LE(2, 4) // rows
  tableData.writeUInt16LE(2, 6) // cols
  tableData.writeUInt16LE(1, 18)
  tableData.writeUInt16LE(2, 20)

  const parts = [
    rec(0x42, 0, anchorHeader),
    rec(0x43, 1, anchorText),
    rec(0x44, 1, Buffer.alloc(8)),
    rec(0x45, 1, Buffer.alloc(36)),
    rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])),
    rec(0x4d, 2, tableData),
  ]
  // (0,0) colSpan=2 (병합), (1,0), (1,1)
  const defs = [
    { col: 0, row: 0, cs: 2, rs: 1, text: headerText },
    { col: 0, row: 1, cs: 1, rs: 1, text: leftText },
    { col: 1, row: 1, cs: 1, rs: 1, text: rightText },
  ]
  for (const d of defs) {
    const lh = Buffer.alloc(34)
    lh.writeUInt16LE(1, 0)       // paraCount
    lh.writeUInt16LE(d.col, 8)   // colAddr
    lh.writeUInt16LE(d.row, 10)  // rowAddr
    lh.writeUInt16LE(d.cs, 12)   // colSpan
    lh.writeUInt16LE(d.rs, 14)   // rowSpan
    parts.push(rec(0x48, 2, lh))
    parts.push(d.text === null ? noTextParagraph(2) : paragraph(d.text, 2))
  }
  return Buffer.concat(parts)
}

/**
 * 선두에 개체(0x0b, 16바이트) 앵커 + 본문 텍스트가 있는 문단.
 * CHAR_SHAPE는 multi-run [(0,id0),(8,id1)] — 개체(pos 0~7) / 텍스트(pos 8~).
 * 정부 보도자료 본문의 전형(도형/이미지가 문단 선두에 앵커)을 합성한다.
 */
function anchorParagraph(text: string, level = 0): Buffer {
  const anchor = Buffer.alloc(16)        // 개체 inline control: 2 + 14바이트 = 8 WCHAR
  anchor.writeUInt16LE(0x0b, 0)
  anchor.writeUInt16LE(0x0b, 14)
  const textData = Buffer.concat([anchor, utf16(text), Buffer.from([0x0d, 0x00])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(textData.length / 2, 0)  // nChars = 8(개체) + text + 1(문단끝)
  header.writeUInt32LE(1 << 11, 4)              // ctrlMask: 개체
  header.writeUInt16LE(2, 12)                   // charShapeCount = 2 (multi-run)
  header.writeUInt16LE(0, 14)
  header.writeUInt16LE(1, 16)
  const cs = Buffer.alloc(16)                    // [(pos0, shape100), (pos8, shape200)]
  cs.writeUInt32LE(0, 0); cs.writeUInt32LE(100, 4)
  cs.writeUInt32LE(8, 8); cs.writeUInt32LE(200, 12)
  return Buffer.concat([
    rec(0x42, level, header),
    rec(0x43, level + 1, textData),
    rec(0x44, level + 1, cs),
    rec(0x45, level + 1, Buffer.alloc(36)),
  ])
}

/** 합성 HWP 파일 (무압축, CFB) */
function buildHwp(sectionParts: Buffer[], flags = 0, docInfo = Buffer.alloc(0)): Uint8Array {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader[35] = 5
  fileHeader.writeUInt32LE(flags, 36)

  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", docInfo)
  CFB.utils.cfb_add(cfb, "/BodyText/Section0", Buffer.concat(sectionParts))
  CFB.utils.cfb_add(cfb, "/PrvText", utf16("미리보기"))
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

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

describe("patchHwp — 굵은 조각이 있는 표 칸", () => {
  const charShape = (attr: number): Buffer => { const b = Buffer.alloc(74); b.writeUInt32LE(100, 42); b.writeUInt32LE(attr, 46); return b }
  const docInfo = Buffer.concat([rec(0x15, 0, charShape(0)), rec(0x15, 0, charShape(0x02))]) // 글자 모양 0 보통 · 1 굵게
  function styled(text: string, runs: Array<[number, number]>): Buffer {
    const header = Buffer.alloc(24)
    header.writeUInt32LE(text.length + 1, 0)
    header.writeUInt16LE(runs.length, 12)
    header.writeUInt16LE(1, 16)
    const cs = Buffer.alloc(runs.length * 8)
    runs.forEach(([p, id], k) => { cs.writeUInt32LE(p, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return Buffer.concat([rec(0x42, 2, header), rec(0x43, 3, Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])), rec(0x44, 3, cs), rec(0x45, 3, lineSeg36())])
  }
  function table(cells: Buffer[][]): Buffer {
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
      parts.push(rec(0x48, 2, lh), cells[r][c])
    }
    return Buffer.concat(parts)
  }

  it("칸 글의 강조 표지는 걷고 글만 고친다 — 굵은 조각 run 은 그대로", async () => {
    const hwp = buildHwp([table([[styled("구분", [[0, 0]]), styled("성명 홍길동", [[0, 0], [3, 1]])], [styled("가", [[0, 0]]), styled("나", [[0, 0]])]])], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("성명 **홍길동**"), md)
    // 같은 표의 다른 칸도 고친다 — 표 경로가 한 칸이라도 고치면 원문 글 찾기로 넘어가지 않으므로 표 경로가 바뀐 자리만 써야 한다
    const r = await patchHwp(hwp, md.replace("성명 **홍길동**", "성명 **김철수**").replace("| 구분 |", "| 구분2 |"))
    assert.equal(r.applied, 2, JSON.stringify(r.skipped))
    const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
    assert.ok(out.includes("성명 **김철수**"), out)
  })

  it("칸 굵은 조각 끝 표지 밖에 붙인 글은 굵게를 물려받지 않는다", async () => {
    const hwp = buildHwp([table([[styled("구분", [[0, 0]]), styled("성명 홍길동", [[0, 0], [3, 1]])], [styled("가", [[0, 0]]), styled("나", [[0, 0]])]])], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const r = await patchHwp(hwp, md.replace("성명 **홍길동**", "성명 **홍길동** 귀하"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.ok(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown.includes("성명 **홍길동** 귀하"))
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
    // 줄바꿈 문단은 HWPX 처럼 강조 표지를 내지 않는다 — 표지가 안 보이니 붙인 글은 들어간 run(굵게) 모양을 받는다
    const hwp = buildHwp([paragraph("첫 문단"), styled("붙임 1. 지침\n2. 질의응답", [[0, 1]]), paragraph("끝 문단")], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("붙임 1. 지침\n2. 질의응답") && !md.includes("**붙임"), md)
    const r = await patchHwp(hwp, md.replace("붙임 1. 지침\n2. 질의응답", "붙임 1. 지침\n2. 질의응답 수정"))
    assert.deepEqual(r.skipped, [])
    assert.equal(r.verification?.stats.modified, 0, reread(r.data!))
    assert.deepEqual(pairsOf(r.data!, "붙임"), [[0, 1]])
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

describe("patchHwp — 1열 표 여러 줄 칸", () => {
  /** 1열 표 — 칸마다 문단 여러 개(줄) */
  function columnTable(rows: string[][]): Buffer {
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
    tableData.writeUInt16LE(rows.length, 4)
    tableData.writeUInt16LE(1, 6)
    const parts = [rec(0x42, 0, anchorHeader), rec(0x43, 1, anchorText), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36)),
      rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, tableData)]
    rows.forEach((lines, r) => {
      const lh = Buffer.alloc(34)
      lh.writeUInt16LE(lines.length, 0); lh.writeUInt16LE(0, 8); lh.writeUInt16LE(r, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
      parts.push(rec(0x48, 2, lh), ...lines.map(l => paragraph(l, 2)))
    })
    return Buffer.concat(parts)
  }

  it("여러 줄 칸(제목 상자)의 한 줄을 표 좌표로 고친다 — builder 처럼 칸 줄을 따로 재현", async () => {
    const hwp = buildHwp([paragraph("머리"), columnTable([["법무부 위원회 발족", "및 조사 권고"], ["- 신뢰 회복의 첫걸음 -"]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("법무부 위원회 발족\n및 조사 권고\n- 신뢰 회복의 첫걸음 -"), JSON.stringify(md))
    const edited = md.replace("및 조사 권고", "및 조사 권고 수정")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.equal(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, edited)
  })
})

const LICBYL = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "licbyl")
const licDoc = existsSync(LICBYL) ? readdirSync(LICBYL).find(f => f.startsWith("16414867_") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 1열 표 여러 줄 칸(실문서)", { skip: !licDoc }, () => {
  it("별지 서식 \"(뒤쪽) 유의사항\" 상자의 줄을 표 좌표로 고친다", async () => {
    const hwp = new Uint8Array(readFileSync(join(LICBYL, licDoc!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const unit = md.split("\n\n").find(u => u.startsWith("(뒤쪽)") && u.includes("유의사항"))
    assert.ok(unit, md.slice(0, 400))
    const edited = md.replace(unit!, unit!.replace(/\s*$/, "") + " 수정")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped.filter(s => !s.partial), [])
  })
})

const KKP2 = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "korea-kr-pairs2")
const kkpDoc = existsSync(KKP2) ? readdirSync(KKP2).find(f => f.startsWith("156775878_") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 끝 빈 열 잘린 표 짝짓기(실문서)", { skip: !kkpDoc }, () => {
  it("앞 표가 끝 빈 열이 잘려 같은 크기 표를 건너뛰지 않아 뒤 표들 칸도 고친다", async () => {
    // 3x3(끝 열 비어 IR 3x2) 두 개 뒤에 진짜 3x2 두 개 — 같은 크기 표부터 찾으면 앞 3x2 가 뒤 짝을 가져가 뒤 표 12개가 짝을 잃었다
    const hwp = new Uint8Array(readFileSync(join(KKP2, kkpDoc!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("87,891") && md.includes("(국내 계약액)"), md.slice(0, 400))
    const edited = md.replace("87,891", "87,892").replace("(국내 계약액)", "(국내 계약 금액)")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 2, JSON.stringify(r.skipped))
    const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
    assert.ok(out.includes("87,892") && out.includes("(국내 계약 금액)"), out.slice(0, 400))
  })
})

const PAIRS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "pairs")
const p05 = existsSync(PAIRS) ? readdirSync(PAIRS).find(f => f.startsWith("pair05-") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 칸 안 중첩 표(실문서)", { skip: !p05 }, () => {
  it("응시원서 칸 안 표의 칸 글을 고친다 — 소스맵 칸의 중첩 표로 재귀 (종전 \"셀 내 중첩표 수정은 HWP5 미지원\")", async () => {
    const hwp = new Uint8Array(readFileSync(join(PAIRS, p05!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const cell = "<th>해외통계포털 업무지원</th>"
    assert.ok(md.includes(cell), "코퍼스 문서 꼴이 바뀜")
    const r = await patchHwp(hwp, md.replace(cell, "<th>해외통계포털 업무지원 수정</th>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped.filter(s => !s.partial), [])
    assert.ok(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown.includes("<th>해외통계포털 업무지원 수정</th>"))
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

describe("patchHwp — 표 셀", () => {
  it("GFM 표 셀 수정이 좌표 기반으로 적용된다", async () => {
    const hwp = buildHwp([
      paragraph("표 앞 문단"),
      table2x2([["항목", "값"], ["점수", "80"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 점수 | 80 |"), `GFM 표 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 | 95 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const reparsed = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(reparsed.includes("| 점수 | 95 |"))
    assert.ok(reparsed.includes("| 항목 | 값 |"))
  })

  it("글이 든 칸을 빈칸으로 만들면 PARA_TEXT 를 쓰지 않는다 (한글 빈 문단과 같은 nChars 1·글 레코드 없음, #236)", async () => {
    const hwp = buildHwp([table2x2([["항목", "값"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 |  |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const recs = readRecords(Buffer.from(CFB.find(CFB.read(Buffer.from(r.data!), { type: "buffer" }), "/BodyText/Section0").content))
    // 끝 문자(0x0d)만 든 PARA_TEXT 가 없다
    assert.ok(!recs.some(x => x.tagId === TAG_PARA_TEXT && x.data.length === 2 && x.data.readUInt16LE(0) === 0x0d))
    const cell = recs.findIndex((x, i) => x.tagId === TAG_PARA_HEADER && (x.data.readUInt32LE(0) & 0x7fffffff) === 1 && recs[i + 1]?.tagId !== TAG_PARA_TEXT)
    assert.ok(cell >= 0, "빈칸 문단 = nChars 1 + PARA_TEXT 없음")
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 값 |") && !re.includes("80"), re)
    // 빈칸에 다시 글을 채우는 패치도 된다
    const back = await patchHwp(r.data!, re.replace("| 점수 |  |", "| 점수 | 90 |"))
    assert.equal(back.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(back.data!)).markdown.includes("| 점수 | 90 |"))
  })

  it("부등호(<) 평문 셀 — HTML 태그로 오인하지 않고 수정 적용", async () => {
    const hwp = buildHwp([
      table2x2([["유의확률", "값"], ["P-value", "<0.01"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<0.01"), `부등호 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("<0.01", "<0.05"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const reparsed = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(reparsed.includes("<0.05"))
  })
})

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

describe("patchHwp — 빈 셀 채우기", () => {
  it("빈 PARA_TEXT([0x0d]) 셀 값 채우기 — 치환 경로", async () => {
    const hwp = buildHwp([table2x2([["항목", ""], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 항목 |  |"), `빈 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 신규값 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 신규값 |"), `채움 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("PARA_TEXT 레코드가 없는(nChars=1 생략형) 셀 값 채우기 — 레코드 삽입 경로", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 항목 |  |"), `빈 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 삽입값 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 삽입값 |"), `삽입 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("삽입된 PARA_TEXT 레코드의 nChars/CHAR_SHAPE 정합", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 정합검증 |"))
    assert.equal(r.applied, 1)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0")!.content)
    const recs = readRecords(stream)
    // 채워진 문단: PARA_HEADER nChars = 4(정합검증) + 1(문단끝), 뒤따르는 PARA_TEXT 존재
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT
      && rc.data.subarray(0, 8).toString("utf16le") === "정합검증")
    assert.ok(idx > 0, "삽입된 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx - 1].tagId, TAG_PARA_HEADER, "PARA_TEXT가 PARA_HEADER 직후에 위치해야 함")
    assert.equal(recs[idx - 1].data.readUInt32LE(0), 5, "nChars = 텍스트 4 + 문단끝 1")
    assert.equal(recs[idx + 1].tagId, TAG_CHAR_SHAPE, "CHAR_SHAPE가 PARA_TEXT 뒤를 따라야 함")
    // 문단끝(0x0d) 포함 확인 — 원본 nChars=1(문단끝 계상)이었으므로
    assert.equal(recs[idx].data.readUInt16LE(recs[idx].data.length - 2), 0x0d)
  })

  it("빈 셀 유지 no-op — 삽입 인프라가 비수정 경로에 영향 없음 (바이트 동일)", async () => {
    for (const cell of ["", null] as const) {
      const hwp = buildHwp([table2x2([["항목", cell], ["점수", "80"]])])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      const r = await patchHwp(hwp, md)
      assert.equal(r.success, true)
      assert.equal(r.applied, 0)
      assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    }
  })

  it("HTML 병합 표의 빈 셀 채우기 — 치환/삽입 양 경로 (applyCellEdit5)", async () => {
    for (const cell of ["", null] as const) {
      const hwp = buildHwp([tableMerged("머리글", cell, "오른쪽")])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      assert.ok(md.includes("<table") && md.includes("<td></td>"), `빈 셀 HTML 렌더 확인: ${md}`)
      const r = await patchHwp(hwp, md.replace("<td></td>", "<td>채운값</td>"))
      assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
      assert.equal(r.applied, 1, `cell=${JSON.stringify(cell)}: ${JSON.stringify(r.skipped)}`)
      assert.equal(r.skipped.length, 0)
      const re = parseHwp5Document(Buffer.from(r.data!)).markdown
      assert.ok(re.includes("채운값"), `채움 반영: ${re}`)
      assert.ok(re.includes("머리글") && re.includes("오른쪽"), "미수정 셀 보존")
    }
  })
})

describe("patchHwp — 셀 다중줄 (강제 줄바꿈 0x0a)", () => {
  it("GFM 단일 문단 셀을 <br> 다중줄 값으로 채움 — 한 문단 안 강제 줄바꿈", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 주소 | 서울 |"), `렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 서울시 강남구<br>테헤란로 123 |"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("서울시 강남구<br>테헤란로 123"), `다중줄 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
  })

  it("다중줄 채움 PARA_TEXT는 강제 줄바꿈을 0x000a 2바이트로 기록 + nChars 정합", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 가나<br>다라 |"))
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0").content)
    const recs = readRecords(stream)
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("가나"))
    assert.ok(idx > 0, "채워진 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx].data.toString("utf16le"), "가나\n다라\r")  // 0x0a=\n, 0x0d=\r
    assert.equal(recs[idx].data.readUInt16LE(4), 0x000a, "3번째 WCHAR가 강제 줄바꿈 0x000a")
    assert.equal(recs[idx - 1].data.readUInt32LE(0), 6, "nChars = 5글자 + 문단끝 1")
  })

  it("keepLineseg: 다중줄 채움은 LINE_SEG를 줄 수만큼 합성 — 1세그면 한컴이 줄바꿈을 씹음(실측)", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 가나<br>다라 |"), { keepLineseg: true })
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const recs = readRecords(Buffer.from(CFB.find(cfb, "/BodyText/Section0").content))
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("가나"))
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 2, "PARA_HEADER lineSegCount=2")
    const ls = recs.slice(ti).find(rc => rc.tagId === 0x45)!  // 이 문단의 LINE_SEG
    assert.equal(ls.data.length, 72, "LINE_SEG 2세그(72B)")
    assert.equal(ls.data.readInt32LE(0), 0, "seg0 textpos=0")
    assert.equal(ls.data.readInt32LE(36), 3, "seg1 textpos=3 (가나=2 + 줄바꿈 1)")
    assert.equal(ls.data.readInt32LE(40) - ls.data.readInt32LE(4), 1320, "seg1이 pitch(lineH+lineSpc=1320)만큼 아래")
  })

  it("HTML 병합셀에 줄 추가 — 새 줄은 새 문단으로 (#249, 종전엔 마지막 문단에 강제 줄바꿈으로 합침)", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<td>오른쪽</td>"), `HTML 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("<td>오른쪽</td>", "<td>오른쪽<br>둘째줄</td>"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("오른쪽") && re.includes("둘째줄"), `병합 반영: ${re}`)
  })

  it("keepLineseg: 빈 문단(PARA_TEXT 생략형) 셀에 <br> 다중줄 채움 — 삽입 경로도 LINE_SEG 합성 (§4b)", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 첫줄<br>둘째줄 |"), { keepLineseg: true })
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("첫줄<br>둘째줄"), `채움 반영: ${re}`)
    const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content))
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("첫줄"))
    assert.ok(ti > 0, "삽입된 PARA_TEXT를 찾지 못함")
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 2, "PARA_HEADER lineSegCount=2")
    const ls = recs.slice(ti).find(rc => rc.tagId === 0x45)!
    assert.equal(ls.data.length, 72, "LINE_SEG 2세그 합성")
    assert.equal(ls.data.readInt32LE(36), 3, "seg1 textpos=3 (첫줄=2 + 줄바꿈 1)")
    assert.equal(ls.data.readInt32LE(40) - ls.data.readInt32LE(4), 1320, "seg1이 pitch만큼 아래")
  })

  it("이미 다중줄인 셀(0x0a 포함)의 no-op 패치는 바이트 동일", async () => {
    const hwp = buildHwp([table2x2([["주소", "가나\n다라"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("가나<br>다라"), `다중줄 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md)
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp), "no-op 바이트 불변")
  })

  it("순수 줄바꿈 삽입(같은 단어) — 정확 비교로 감지(normForMatch로 스킵 안 함)", async () => {
    const hwp = buildHwp([table2x2([["주소", "강남구 테헤란로"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 주소 | 강남구 테헤란로 |"), `렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 주소 | 강남구 테헤란로 |", "| 주소 | 강남구<br>테헤란로 |"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `줄바꿈만 추가돼도 적용돼야 함: ${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0").content)
    const recs = readRecords(stream)
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("강남구"))
    assert.ok(idx > 0, "채워진 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx].data.toString("utf16le"), "강남구\n테헤란로\r")  // 공백이 0x0a로 대체
  })
})

// ─── 실파일 스윕 (bench/corpus/hwp5 — gitignore, 존재할 때만 실행) ───

const HWP5_CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "hwp5")

describe("patchHwp e2e: 실파일 (.hwp)", { skip: !existsSync(HWP5_CORPUS) }, () => {
  it("no-op 패치는 전 실파일 바이트 동일", async () => {
    const files = readdirSync(HWP5_CORPUS).filter(f => f.endsWith(".hwp"))
    for (const f of files) {
      const buf = readFileSync(join(HWP5_CORPUS, f))
      let md: string
      try { md = parseHwp5Document(buf).markdown } catch { continue }
      const r = await patchHwp(new Uint8Array(buf), md)
      assert.equal(r.success, true, `${f}: ${r.error}`)
      assert.equal(r.applied, 0, f)
      assert.deepEqual(Buffer.from(r.data!), buf, `${f}: no-op 바이트 불일치`)
    }
  })

  it("셀 비우기 → 재채움 왕복 — 실제 한컴 빈 문단 구조에서 채우기 검증", async () => {
    const path = join(HWP5_CORPUS, "merging-cell.hwp")
    if (!existsSync(path)) return
    const buf = readFileSync(path)
    const md = parseHwp5Document(buf).markdown
    assert.ok(md.includes("| 1,1 |"), `표 셀 렌더 확인: ${md.slice(0, 120)}`)

    const r1 = await patchHwp(new Uint8Array(buf), md.replace("| 1,1 |", "|  |"))
    assert.equal(r1.applied, 1, `비우기: ${JSON.stringify(r1.skipped)}`)
    const md1 = parseHwp5Document(Buffer.from(r1.data!)).markdown
    assert.ok(md1.includes("|  |"), "비운 셀이 재파싱에 반영")

    const r2 = await patchHwp(new Uint8Array(Buffer.from(r1.data!)), md1.replace("|  |", "| 재채움 |"))
    assert.equal(r2.applied, 1, `재채움: ${JSON.stringify(r2.skipped)}`)
    assert.equal(r2.skipped.length, 0)
    const md2 = parseHwp5Document(Buffer.from(r2.data!)).markdown
    assert.ok(md2.includes("| 재채움 |"), "재채움이 재파싱에 반영")
    assert.equal(r2.verification?.stats.modified, 0)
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

describe("patchHwp — 빈 표 visual 무수정", () => {
  const fill = Buffer.alloc(26)
  for (let k = 0; k < 4; k++) fill[2 + 6 * k] = 1
  const table = Buffer.concat(readRecords(table2x2([["", ""], ["", ""]])).map(r => {
    if (r.tagId === 0x48) r.data.writeUInt16LE(1, 32)
    return rec(r.tagId, r.level, r.data)
  }))
  const hwp = buildHwp([paragraph("첫 안내"), table, paragraph("끝 안내")], 0, rec(0x14, 0, fill))
  const visual = parseHwp5Document(Buffer.from(hwp)).markdown
  const keep = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown

  it("HTML 빈 표를 포함한 동일 visual 출력은 바이트 보존과 잔차 없는 검증", async () => {
    assert.notEqual(keep, visual)
    assert.ok(visual.includes("<table>"), visual)
    const r = await patchHwp(hwp, visual)
    assert.equal(r.success, true, r.error)
    assert.equal(r.applied, 0)
    assert.deepEqual(r.skipped, [])
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    assert.equal(r.verification?.stats.added, 0)
    assert.equal(r.verification?.stats.removed, 0)
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("verify:false도 바이트를 보존하고 검증 필드는 생략", async () => {
    const r = await patchHwp(hwp, visual, { verify: false })
    assert.equal(r.success, true, r.error)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    assert.equal(r.verification, undefined)
  })

  it("실제 visual 편집은 기존 원본 구조 모드 요구를 유지", async () => {
    const r = await patchHwp(hwp, visual.replace("첫 안내", "바꾼 안내"))
    assert.equal(r.success, false)
    assert.equal(r.applied, 0)
    assert.equal(r.data, undefined)
    assert.match(r.error!, /keep-layout-tables/)
  })
})

describe("patchHwp — 안전 게이트", () => {
  it("컨트롤 문자(탭) 포함 문단 — 바뀐 자리가 글자만 덮으면 그 바이트만 바꾸고 탭은 그대로 둔다", async () => {
    const hwp = buildHwp([paragraphWithTab("탭이 있는 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("탭이 있는 문단", "탭이 없는 문단"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content))
    const text = recs.find(x => x.tagId === 0x43)!.data
    assert.equal(text.readUInt16LE(0), 0x09, "앞 탭 보존")
    assert.equal(text.subarray(16).toString("utf16le"), "탭이 없는 문단\r")
    assert.equal(recs.find(x => x.tagId === 0x42)!.data.readUInt32LE(0), text.length / 2, "nChars")
  })

  it("편집이 제어 문자에 걸치면 graceful skip — 파일은 그대로", async () => {
    const tab = Buffer.alloc(16); tab.writeUInt16LE(0x09, 0)
    const textData = Buffer.concat([utf16("앞글"), tab, utf16("뒤글"), Buffer.from([0x0d, 0x00])])
    const header = Buffer.alloc(24)
    header.writeUInt32LE(textData.length / 2, 0)
    header.writeUInt32LE(1 << 9, 4)
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(1, 16)
    const hwp = buildHwp([Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, textData), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36))])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const target = md.split("\n\n").find(u => u.includes("앞글"))!
    const r = await patchHwp(hwp, md.replace(target, "앞글바꿈뒤글"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.ok(r.skipped.length >= 1)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
  })

  it("암호화 문서는 전체 거부", async () => {
    const hwp = buildHwp([paragraph("본문")], FLAG_ENCRYPTED)
    const r = await patchHwp(hwp, "아무 마크다운")
    assert.equal(r.success, false)
    // 열기 암호 문서는 파서와 같은 암호 안내로 거절한다
    assert.match(r.error!, /암호로 보호된 HWP 문서입니다/)
  })

  it("변경 추적 문서는 고친 본문이 한글에 보이도록 추적 표시를 끄고 알린다", async () => {
    const hwp = buildHwp([paragraph("고칠 문단"), paragraph("그대로")], FLAG_TRACK_CHANGES)
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("고칠 문단", "고친 문단"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const flags = Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/FileHeader").content).readUInt32LE(36)
    assert.equal(flags & FLAG_TRACK_CHANGES, 0)
    assert.match(r.warnings?.[0] ?? "", /변경 내용 추적/)
    // 고친 것이 없으면 원본 그대로(추적 표시 유지)
    const noop = await patchHwp(hwp, md)
    assert.deepEqual(Buffer.from(noop.data!), Buffer.from(hwp))
    assert.equal(noop.warnings, undefined)
  })

  it("표 행 더하기·빼기 — 앞 행 칸을 본떠 끼우고, 행 주소·TABLE 행 수를 맞춘다, 짝지어진 행의 칸 고침도 함께", async () => {
    const hwp = buildHwp([table2x2([["항목", "값"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const tableInfo = (data: Uint8Array) => {
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      const t = recs.find(x => x.tagId === 0x4d)!
      return { rows: t.data.readUInt16LE(4), rowAddrs: recs.filter(x => x.tagId === 0x48).map(x => x.data.readUInt16LE(10)) }
    }
    for (const [edited, want, rows, label] of [
      [md.replace("| 점수 | 80 |", "| 점수 | 80 |\n| 등급 | 우수 |"), "| 점수 | 80 |\n| 등급 | 우수 |", 3, "끝에 행 더하기"],
      [md.replace("| 점수 | 80 |", "| 등급 | 우수 |\n| 점수 | 80 |"), "| 등급 | 우수 |\n| 점수 | 80 |", 3, "가운데 행 넣기"],
      [md.replace("| 점수 | 80 |", "| 점수 | 90 |\n| 등급 | 우수 |"), "| 점수 | 90 |\n| 등급 | 우수 |", 3, "더하며 칸 고치기"],
    ] as const) {
      const r = await patchHwp(hwp, edited)
      assert.ok(r.applied >= 1, `${label}: ${r.applied} ${JSON.stringify(r.skipped)}`)
      assert.deepEqual(r.skipped, [], label)
      const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
      assert.ok(out.includes(want), `${label}: ${JSON.stringify(md)} → ${JSON.stringify(out)}`)
      const t = tableInfo(r.data!)
      assert.equal(t.rows, rows, `${label}: TABLE 행 수`)
      assert.deepEqual(t.rowAddrs, Array.from({ length: rows * 2 }, (_, k) => Math.floor(k / 2)), `${label}: 행 주소`)
    }
    const three = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 | 80 |\n| 등급 | 우수 |"))
    const md3 = parseHwp5Document(Buffer.from(three.data!), { layoutTables: "keep" }).markdown
    const del = await patchHwp(three.data!, md3.replace("| 점수 | 80 |\n", ""))
    assert.equal(del.applied, 1)
    assert.doesNotMatch(parseHwp5Document(Buffer.from(del.data!), { layoutTables: "keep" }).markdown, /점수/)
    assert.equal(tableInfo(del.data!).rows, 2)
  })

  it("병합 표(HTML) 행 더하기·빼기 — 머리 행 병합은 그대로, 합친 칸 없는 행을 본뜬다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /<tr><td>왼쪽<\/td><td>오른쪽<\/td><\/tr>/)
    const add = await patchHwp(hwp, md.replace("<tr><td>왼쪽</td><td>오른쪽</td></tr>", "<tr><td>왼쪽</td><td>오른쪽</td></tr>\n<tr><td>새 왼쪽</td><td>새 오른쪽</td></tr>"))
    assert.equal(add.applied, 1, JSON.stringify(add.skipped))
    const out = parseHwp5Document(Buffer.from(add.data!), { layoutTables: "keep" }).markdown
    assert.match(out, /<th colspan="2">머리글<\/th>/)
    assert.match(out, /<tr><td>왼쪽<\/td><td>오른쪽<\/td><\/tr>\n<tr><td>새 왼쪽<\/td><td>새 오른쪽<\/td><\/tr>/)
    const del = await patchHwp(add.data!, out.replace("<tr><td>왼쪽</td><td>오른쪽</td></tr>\n", ""))
    assert.equal(del.applied, 1, JSON.stringify(del.skipped))
    assert.doesNotMatch(parseHwp5Document(Buffer.from(del.data!), { layoutTables: "keep" }).markdown, /<td>왼쪽<\/td>/)
  })

  it("강제 줄바꿈 든 칸 문단 — 문단 안 두 줄 사이는 그 문단 줄로, 문단 사이는 새 문단, 줄이 다 빠진 문단은 지운다 (#249)", async () => {
    const hwp = buildHwp([table2x2([["항목", "경과"], ["기록", ["첫 줄\n둘째 줄", "셋째 줄"]]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /첫 줄<br>둘째 줄<br>셋째 줄/)
    const heads = (data: Uint8Array) => {
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      const li = recs.map(x => x.tagId).lastIndexOf(0x48)
      return { count: recs[li].data.readUInt16LE(0), paras: recs.slice(li + 1).filter(x => x.tagId === 0x42 && x.level === recs[li].level).length }
    }
    for (const [cell, paras, label] of [
      ["첫 줄<br>사이 줄<br>둘째 줄<br>셋째 줄", 2, "문단 안 두 줄 사이"],
      ["첫 줄<br>둘째 줄<br>새 문단<br>셋째 줄", 3, "문단 사이"],
      ["첫 줄<br>둘째 줄", 1, "문단째 지우기"],
      ["첫 줄 고침<br>둘째 줄<br>셋째 줄", 2, "같은 줄 수 고치기"],
    ] as const) {
      const r = await patchHwp(hwp, md.replace("첫 줄<br>둘째 줄<br>셋째 줄", cell))
      assert.equal(r.applied, 1, label)
      assert.deepEqual(r.skipped, [], label)
      assert.match(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, new RegExp(`\\| ${cell} \\|`), label)
      const h = heads(r.data!)
      assert.equal(h.paras, paras, `${label}: 칸 문단 수`)
      assert.equal(h.count, paras, `${label}: 칸 머리 문단 수`)
    }
  })

  it("본문 문단 더하기·빼기 — 평문 새 문단은 앞 문단 모양으로, 맨 문단은 지운다, 서식 든 새 블록은 건너뜀", async () => {
    const hwp = buildHwp([paragraph("첫째 문단입니다"), paragraph("둘째 문단입니다"), paragraph("셋째 문단입니다")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const topHeads = (data: Uint8Array) => readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(data)), "/BodyText/Section0").content))
      .filter(x => x.tagId === 0x42 && x.level === 0)
    for (const [edited, label] of [
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n새로 넣은 문단입니다"), "가운데 더하기"],
      [md + "\n\n끝에 넣은 문단입니다", "끝에 더하기"],
      [md.replace("\n\n둘째 문단입니다", ""), "가운데 빼기"],
      [md.replace("\n\n셋째 문단입니다", ""), "끝 빼기"],
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n[붙임 1] 사업 계획서"), "대괄호 든 평문 더하기"],
      [md.replace("둘째 문단입니다", "둘째 문단입니다\n\n**굵은** 새 문단입니다"), "굵은 조각 든 새 문단"],
    ] as const) {
      const r = await patchHwp(hwp, edited)
      assert.ok(r.applied >= 1, label)
      // 합성 문서는 DocInfo 글자 모양이 없어 굵은 짝을 못 만든다 — 글만 넣고 부분 적용으로 알린다(서식은 실제 문서 시험에서)
      assert.deepEqual(r.skipped.filter(x => !x.partial), [], label)
      assert.equal(parseHwp5Document(Buffer.from(r.data!)).markdown.trim().replace(/\*\*/g, ""), edited.trim().replace(/\*\*/g, ""), label)
      const heads = topHeads(r.data!)
      assert.deepEqual(heads.map(h => h.data.readUInt32LE(0) >>> 31), heads.map((_, k) => (k === heads.length - 1 ? 1 : 0)), `${label}: 마지막 문단 표시`)
    }
    const fmt = await patchHwp(hwp, md + "\n\n## 새 제목")
    assert.ok(fmt.skipped.some(s => s.reason.includes("추가")), "서식 든 새 블록은 건너뜀")
  })

  it("칸 줄(문단) 더하기·빼기 — 새 줄은 제 문단으로, 칸 문단 수·마지막 문단 표시를 맞춘다 (#249)", async () => {
    const hwp = buildHwp([table2x2([["항목", "경과"], ["기록", ["첫째 줄", "둘째 줄", "셋째 줄"]]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.match(md, /첫째 줄<br>둘째 줄<br>셋째 줄/)
    const cases: Array<[string, string]> = [
      ["첫째 줄<br>추가 줄<br>둘째 줄<br>셋째 줄", "가운데 더하기"],
      ["첫째 줄<br>둘째 줄<br>셋째 줄<br>넷째 줄", "끝에 더하기"],
      ["영째 줄<br>첫째 줄<br>둘째 줄<br>셋째 줄", "앞에 더하기"],
      ["첫째 줄<br>셋째 줄", "가운데 빼기"],
      ["첫째 줄<br>둘째 줄", "끝 빼기"],
      ["첫째 줄 고침<br>새 줄<br>둘째 줄<br>셋째 줄", "고치며 더하기"],
    ]
    for (const [cell, label] of cases) {
      const r = await patchHwp(hwp, md.replace("첫째 줄<br>둘째 줄<br>셋째 줄", cell))
      assert.equal(r.applied, 1, label)
      assert.deepEqual(r.skipped, [], label)
      assert.match(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, new RegExp(`\\| ${cell} \\|`), label)
      // 레코드: 칸 머리 문단 수 = 문단 수, 마지막 문단에만 끝 표시
      const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0").content))  // buildHwp 는 압축 안 함
      const li = recs.map(x => x.tagId).lastIndexOf(0x48)
      const heads = recs.slice(li + 1).filter(x => x.tagId === 0x42 && x.level === recs[li].level)
      assert.equal(recs[li].data.readUInt16LE(0), heads.length, label)
      assert.deepEqual(heads.map(h => h.data.readUInt32LE(0) >>> 31), heads.map((_, k) => (k === heads.length - 1 ? 1 : 0)), label)
    }
  })

  it("비수정 스트림(FileHeader·DocInfo)은 바이트 보존, 미리보기 글(PrvText)은 고친 본문으로 (#248)", async () => {
    const hwp = buildHwp([paragraph("수정될 문단"), paragraph("고정 문단")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("수정될 문단", "바뀐 문단"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const c1 = CFB.parse(Buffer.from(hwp))
    const c2 = CFB.parse(Buffer.from(r.data!))
    for (const p of ["/FileHeader", "/DocInfo"]) {
      const a = Buffer.from(CFB.find(c1, p).content)
      const b = Buffer.from(CFB.find(c2, p).content)
      assert.deepEqual(b, a, `${p} 스트림이 변경됨`)
    }
    const prv = Buffer.from(CFB.find(c2, "/PrvText").content).toString("utf16le")
    assert.match(prv, /바뀐 문단/)
    assert.doesNotMatch(prv, /수정될 문단|미리보기/)
    // 이물질 엔트리 미주입 — 원본에 없던 엔트리가 패치본에 생기면 안 됨
    // (합성 원본은 테스트 빌더의 CFB.write가 넣은 Sh33tJ5를 이미 포함 — 그 이상 금지)
    const names1 = new Set<string>(c1.FullPaths)
    for (const p of c2.FullPaths as string[]) {
      assert.ok(names1.has(p), `원본에 없던 엔트리 주입됨: ${JSON.stringify(p)}`)
    }
  })
})

describe("patchHwp — 표 매핑 (시그니처 디스앰비규에이션)", () => {
  it("같은 시그니처 표 2개 — 내용으로 올바른 표에 매핑 (서수 밀림 방지)", async () => {
    const hwp = buildHwp([
      table2x2([["사과", "1"], ["배", "2"]]),
      table2x2([["서울", "9"], ["부산", "8"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 부산 | 8 |", "| 부산 | 88 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 부산 | 88 |"), "둘째 표 셀 수정 반영")
    assert.ok(re.includes("| 사과 | 1 |"), "첫 표는 무변경 보존")
    assert.ok(re.includes("| 서울 | 9 |"))
  })
})

describe("patchHwp — HTML 병합셀 표", () => {
  it("병합셀 표가 HTML로 렌더되고 일반 셀 수정이 적용된다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽 칸", "오른쪽 칸")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<table") && /colspan="2"/i.test(md), `HTML 병합 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("오른쪽 칸", "오른쪽 칸 수정"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("오른쪽 칸 수정"))
    assert.ok(re.includes("왼쪽 칸"), "미편집 셀 보존")
    assert.ok(re.includes("머리글"))
  })

  it("병합 헤더 셀(colspan=2) 수정도 적용된다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("머리글", "새 머리글"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("새 머리글"))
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
  function clickHereParagraph(label: string, level = 0): Buffer {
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
    const command = `Clickhere:set:${GUIDE.length + 38}:Direction:wstring:${GUIDE.length}:${GUIDE} HelpState:wstring:0:  `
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
