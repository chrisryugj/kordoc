/**
 * HWP5 ↔ HWPX 쌍 대칭 회귀 — 같은 문서를 두 포맷으로 읽었을 때 IR 이 갈라지던 HWP5 쪽 원인들 (bench HWP5 쌍 트랙).
 *
 * 표 계약(후행 빈 열 트림·span 절단)·캡션 안 표의 TABLE 레벨·손상 표(행·열 0, 앵커 겹침)·머리말/각주 안 표·
 * 글자처럼 취급 표 앞뒤 글 순서·채움(리더) 탭 절단·미기입 누름틀 안내문·셀 각주 접기·WMF/TIFF 이미지 판별.
 * 합성 레코드 버퍼 기반 (hwp5-v3.test.ts 와 같은 빌더).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseSection, createHwp5DocState } from "../src/hwp5/parser.js"
import {
  readRecords, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE, TAG_SHAPE_COMPONENT_PICTURE,
  TAG_PARA_RANGE_TAG, RANGE_TRACK_DELETE,
} from "../src/hwp5/record.js"
import { detectImageMime, extractHwp5Images } from "../src/hwp5/images.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import type { IRBlock, ParseWarning } from "../src/types.js"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseHwp5Document } from "../src/hwp5/parser.js"

// ─── 합성 레코드 빌더 ────────────────────────────────

function rec(tagId: number, level: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([header, data])
}
const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")
function paraHeaderData(): Buffer { return Buffer.alloc(12) }
/** 확장 컨트롤 문자 (16B): ch + ctrlId(on-disk 4B) + 8B + ch */
function extCtrlChar(ch: number, diskAscii: string): Buffer {
  const buf = Buffer.alloc(16)
  buf.writeUInt16LE(ch, 0)
  buf.write(diskAscii, 2, "ascii")
  buf.writeUInt16LE(ch, 14)
  return buf
}
/** 탭 (16B) — 확장 u16[2] 하위 바이트 = 채움 모양, 상위 = 종류+1 (한컴 목차 실측 0x0203 = 오른쪽·점선) */
function tabChar(fill: number): Buffer {
  const buf = Buffer.alloc(16)
  buf.writeUInt16LE(0x09, 0)
  buf.writeUInt16LE(0x91fe, 2)
  buf.writeUInt16LE((fill ? 0x0200 : 0x0100) | fill, 6)
  buf.writeUInt16LE(0x09, 14)
  return buf
}
/** 표 CTRL_HEADER 데이터 — attr bit 0 = 글자처럼 취급 */
function tblCtrl(inline = false): Buffer {
  const buf = Buffer.alloc(8)
  buf.write(" lbt", 0, "ascii")
  buf.writeUInt32LE(inline ? 1 : 0, 4)
  return buf
}
function cellLH(col: number, row: number, colSpan = 1, rowSpan = 1): Buffer {
  const buf = Buffer.alloc(34)
  buf.writeUInt16LE(1, 0)
  buf.writeUInt16LE(col, 8)
  buf.writeUInt16LE(row, 10)
  buf.writeUInt16LE(colSpan, 12)
  buf.writeUInt16LE(rowSpan, 14)
  return buf
}
function tableRecData(rows: number, cols: number): Buffer {
  const buf = Buffer.alloc(8)
  buf.writeUInt16LE(rows, 4)
  buf.writeUInt16LE(cols, 6)
  return buf
}
/** 셀 (level L = 표 CTRL_HEADER 레벨 + 1): LIST_HEADER + 문단 */
function cell(L: number, col: number, row: number, text: string, cs = 1, rs = 1): Buffer[] {
  return [rec(TAG_LIST_HEADER, L, cellLH(col, row, cs, rs)), rec(TAG_PARA_HEADER, L, paraHeaderData()), ...(text ? [rec(TAG_PARA_TEXT, L + 1, utf16(text))] : [])]
}
/** 누름틀(%clk) CTRL_HEADER — ctrl_id + 속성(4) + 기타(1) + command 길이(2) + command + id(4) */
function clkCtrlData(guide: string, modified: boolean, command = `Clickhere:set:${guide.length + 38}:Direction:wstring:${guide.length}:${guide} HelpState:wstring:0:  `): Buffer {
  const head = Buffer.alloc(7)
  head.writeUInt32LE(modified ? 1 << 15 : 1, 0)
  head.writeUInt16LE(command.length, 5)
  return Buffer.concat([Buffer.from("klc%", "ascii"), head, utf16(command), Buffer.alloc(4)])
}

function parse(buffers: Buffer[], doc = createHwp5DocState()) {
  const warnings: ParseWarning[] = []
  const blocks = parseSection(readRecords(Buffer.concat(buffers)), null, warnings, 1, doc)
  return { blocks, doc }
}
const tables = (blocks: IRBlock[]) => blocks.filter(b => b.type === "table").map(b => b.table!)

// ─── 표 계약 ─────────────────────────────────────────

describe("좌표 셀 표 — builder 계약(후행 빈 열 트림) — HWPX 와 같은 모양", () => {
  const body = (): Buffer[] => [
    rec(TAG_PARA_HEADER, 0, paraHeaderData()),
    rec(TAG_CTRL_HEADER, 1, tblCtrl()),
    rec(TAG_TABLE, 2, tableRecData(2, 3)),
    ...cell(2, 0, 0, "제목", 3),        // 3열 병합 제목행
    ...cell(2, 0, 1, "성명"), ...cell(2, 1, 1, "홍길동"), ...cell(2, 2, 1, ""), // 빈 입력란 열
  ]

  it("글 없는 마지막 열은 잘리고, 그 열에 걸친 병합은 표 폭 안으로 줄인다", () => {
    const [t] = tables(parse(body()).blocks)
    assert.equal(t.rows, 2)
    assert.equal(t.cols, 2)
    assert.equal(t.cells[0][0].colSpan, 2)
    assert.equal(t.cells[1][1].text, "홍길동")
  })

  it("keepTrailingEmptyCols 면 앵커 있는 빈 열 보존 (#47 — 종전 좌표 경로는 옵션과 무관하게 항상 보존)", () => {
    const doc = createHwp5DocState()
    doc.keepTrailingEmptyCols = true
    const [t] = tables(parse(body(), doc).blocks)
    assert.equal(t.cols, 3)
    assert.equal(t.cells[0][0].colSpan, 3)
  })

  it("셀 blocks(중첩표)·제목 셀은 좌표로 재부착", () => {
    const hdr = cellLH(0, 0)
    hdr.writeUInt16LE(0x04, 6) // 제목 셀
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_TABLE, 2, tableRecData(1, 2)),
      rec(TAG_LIST_HEADER, 2, hdr), rec(TAG_PARA_HEADER, 2, paraHeaderData()), rec(TAG_PARA_TEXT, 3, utf16("머리")),
      rec(TAG_LIST_HEADER, 2, cellLH(1, 0)),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 3, tblCtrl()),
      rec(TAG_TABLE, 4, tableRecData(1, 1)),
      ...cell(4, 0, 0, "안"),
    ])
    const [t] = tables(blocks)
    assert.equal(t.cells[0][0].isHeader, true)
    assert.equal(t.cells[0][1].blocks?.find(b => b.type === "table")?.table?.cells[0][0].text, "안")
  })
})

describe("캡션 안 표 — 직계 레벨 TABLE 레코드만 (rhwp #3528)", () => {
  it("캡션 문단의 표가 먼저 방출해도 바깥 표 행/열·캡션이 온전하다", () => {
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_LIST_HEADER, 2, Buffer.alloc(8)), // 캡션
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_PARA_TEXT, 3, utf16("표 1. 캡션")),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 3, tblCtrl()),
      rec(TAG_TABLE, 4, tableRecData(1, 1)),       // 캡션 안 표 — 바깥 TABLE 보다 앞
      ...cell(4, 0, 0, "캡션표"),
      rec(TAG_TABLE, 2, tableRecData(1, 2)),       // 바깥 표
      ...cell(2, 0, 0, "가"), ...cell(2, 1, 0, "나"),
    ])
    const [t] = tables(blocks)
    assert.equal(t.rows, 1)
    assert.equal(t.cols, 2)
    assert.deepEqual([t.cells[0][0].text, t.cells[0][1].text], ["가", "나"])
    assert.equal(t.caption, "표 1. 캡션 캡션표")
  })
})

describe("손상 표 — 글을 버리지 않는다", () => {
  it("TABLE 행·열 수 0 → 셀 좌표로 경계", () => {
    const [t] = tables(parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_TABLE, 2, tableRecData(0, 0)),
      ...cell(2, 0, 0, "하나"), ...cell(2, 1, 0, "둘"), ...cell(2, 0, 1, "셋"), ...cell(2, 1, 1, "넷"),
    ]).blocks)
    assert.equal(t.rows, 2)
    assert.equal(t.cols, 2)
    assert.equal(t.cells[1][1].text, "넷")
  })

  it("앵커 겹침 — 먼저 나온 셀이 칸을 갖고 뒤 셀 글은 이어 붙는다, 겹치는 병합은 줄인다", () => {
    const [t] = tables(parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_TABLE, 2, tableRecData(2, 2)),
      ...cell(2, 0, 0, "앞"), ...cell(2, 0, 0, "뒤"),   // 같은 앵커
      ...cell(2, 1, 0, "우", 1, 2),                     // 오른쪽 열 2행 병합
      ...cell(2, 0, 1, "아래", 2, 1),                   // 오른쪽 병합 영역을 덮는 병합 → 1열로
    ]).blocks)
    assert.equal(t.cells[0][0].text, "앞\n뒤")
    assert.equal(t.cells[0][1].rowSpan, 2)
    assert.equal(t.cells[1][0].text, "아래")
    assert.equal(t.cells[1][0].colSpan, 1)
  })
})

// ─── 머리말·각주 안 표 ───────────────────────────────

describe("머리말·각주 안 표 — 평탄화로 보존 (종전 통째 유실)", () => {
  it("머리말 표 → 셀 ' / ' · 행 줄바꿈 (HWPX buildSubListTable 대칭)", () => {
    const { doc } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([extCtrlChar(0x10, "daeh"), utf16("본문")])),
      rec(TAG_CTRL_HEADER, 1, Buffer.from("daeh", "ascii")),
      rec(TAG_LIST_HEADER, 2, Buffer.alloc(8)),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 3, tblCtrl()),
      rec(TAG_TABLE, 4, tableRecData(2, 2)),
      ...cell(4, 0, 0, "수능 모의고사"), ...cell(4, 1, 0, "22-09 교육"),
      ...cell(4, 0, 1, "홀수형"), ...cell(4, 1, 1, ""),
    ])
    assert.equal(doc.headerBlocks[0]?.text, "수능 모의고사 / 22-09 교육\n홀수형")
  })

  it("각주 안 표도 각주 글에 남는다", () => {
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("본문"), extCtrlChar(17, "  nf")])),
      rec(TAG_CTRL_HEADER, 1, Buffer.concat([Buffer.from("  nf", "ascii"), Buffer.alloc(12)])),
      rec(TAG_LIST_HEADER, 2, Buffer.alloc(8)),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_PARA_TEXT, 3, utf16("출처")),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 3, tblCtrl()),
      rec(TAG_TABLE, 4, tableRecData(1, 2)),
      ...cell(4, 0, 0, "기관"), ...cell(4, 1, 0, "연도"),
    ])
    assert.equal(blocks[0].footnoteText, "1) 출처 기관 / 연도")
  })
})

// ─── 글자처럼 취급 표 ────────────────────────────────

describe("글자처럼 취급 표 — 앞뒤 글을 표 자리에서 나눈다 (#49/#50 HWPX 대칭)", () => {
  const inlinePara = (L: number, inline: boolean): Buffer[] => [
    rec(TAG_PARA_HEADER, L, paraHeaderData()),
    rec(TAG_PARA_TEXT, L + 1, Buffer.concat([utf16("앞 글"), extCtrlChar(0x0b, " lbt"), utf16("뒤 글")])),
    rec(TAG_CTRL_HEADER, L + 1, tblCtrl(inline)),
    rec(TAG_TABLE, L + 2, tableRecData(1, 2)),
    ...cell(L + 2, 0, 0, "가"), ...cell(L + 2, 1, 0, "나"),
  ]

  it("본문 — [앞 글, 표, 뒤 글] 순서 (종전 [앞 글뒤 글, 표])", () => {
    const { blocks } = parse(inlinePara(0, true))
    assert.deepEqual(blocks.map(b => b.type === "table" ? "표" : b.text), ["앞 글", "표", "뒤 글"])
  })

  it("떠 있는 표는 종전대로 문단 글 뒤", () => {
    const { blocks } = parse(inlinePara(0, false))
    assert.deepEqual(blocks.map(b => b.type === "table" ? "표" : b.text), ["앞 글뒤 글", "표"])
  })

  it("셀 안 — 평탄화 텍스트는 한 줄(공백 이음), blocks 는 원문 순서", () => {
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_TABLE, 2, tableRecData(1, 1)),
      rec(TAG_LIST_HEADER, 2, cellLH(0, 0)),
      ...inlinePara(2, true),
    ])
    const c = tables(blocks)[0].cells[0][0]
    assert.equal(c.text, "앞 글 가 / 나 뒤 글")
    assert.deepEqual(c.blocks?.map(b => b.type === "table" ? "표" : b.text), ["앞 글", "표", "뒤 글"])
  })
})

// ─── 채움 탭 · 누름틀 · 셀 각주 ───────────────────────

describe("채움(리더) 탭 — 보통 탭과 같이 뒤 글을 남긴다 (HWPX 채움 탭 대칭)", () => {
  it("채움 모양 ≠ 0 탭 뒤 목차 쪽 번호·다음 항목이 남는다 (종전엔 잘렸다)", () => {
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("Ⅰ. 개요"), tabChar(3), utf16(" 12")])),
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("<참고1> 동향"), tabChar(3), utf16("19"), utf16("\n"), utf16("<참고2> 개요"), tabChar(3), utf16("20")])),
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("성명"), tabChar(0), utf16("홍길동")])),
    ])
    assert.deepEqual(blocks.map(b => b.text), ["Ⅰ. 개요\t 12", "<참고1> 동향\t19\n<참고2> 개요\t20", "성명\t홍길동"])
  })
})

describe("누름틀 안내문 — 미기입(수정 비트 0) + 안내문과 같은 글이면 값이 아니다 (한컴 PDF 에 없음)", () => {
  const clkPara = (value: string, guide: string, modified: boolean, command?: string): Buffer[] => [
    rec(TAG_PARA_HEADER, 0, paraHeaderData()),
    rec(TAG_PARA_TEXT, 1, Buffer.concat([utf16("근거 "), extCtrlChar(0x03, "klc%"), utf16(value), extCtrlChar(0x04, "klc%"), utf16(" 끝")])),
    rec(TAG_CTRL_HEADER, 1, clkCtrlData(guide, modified, command)),
  ]

  it("미기입 안내문 run 제거", () => {
    assert.equal(parse(clkPara("적용이면 O표시", "적용이면 O표시", false)).blocks[0].text, "근거  끝")
  })
  it("수정된 필드·안내문과 다른 값은 그대로", () => {
    assert.equal(parse(clkPara("적용이면 O표시", "적용이면 O표시", true)).blocks[0].text, "근거 적용이면 O표시 끝")
    assert.equal(parse(clkPara("해당없음", "적용이면 O표시", false)).blocks[0].text, "근거 해당없음 끝")
  })
  it("옛 꼴 명령(안내문;메모;)은 첫 토큰이 안내문이다. 메모와 같은 글, 다른 글, 고친 필드의 글은 값이다", () => {
    const old = (value: string, modified: boolean, command = "계급;발신명의자 계급;") => parse(clkPara(value, "", modified, command)).blocks[0].text
    assert.equal(old("계급", false), "근거  끝")
    assert.equal(old("0000-000000", false, "0000-000000;0000-000000\\;charshape=b;"), "근거  끝")
    assert.equal(old("시·군;구", false, "시·군\\;구;메모;"), "근거  끝")
    assert.equal(old("경감", false), "근거 경감 끝")
    assert.equal(old("발신명의자 계급", false), "근거 발신명의자 계급 끝")
    assert.equal(old("계급", true), "근거 계급 끝")
    assert.equal(old(";", false, ";;"), "근거 ; 끝")
  })
})

describe("셀 문단 각주 — 문단 글에 접는다 (HWPX 셀 블록 대칭, HTML 병합표에서 각주 유실 수정)", () => {
  it("병합 셀 HTML 경로에서도 각주가 남는다", () => {
    const footPara = (L: number): Buffer[] => [
      rec(TAG_PARA_HEADER, L, paraHeaderData()),
      rec(TAG_PARA_TEXT, L + 1, Buffer.concat([utf16("법령"), extCtrlChar(17, "  nf")])),
      rec(TAG_CTRL_HEADER, L + 1, Buffer.concat([Buffer.from("  nf", "ascii"), Buffer.alloc(12)])),
      rec(TAG_LIST_HEADER, L + 2, Buffer.alloc(8)),
      rec(TAG_PARA_HEADER, L + 2, paraHeaderData()),
      rec(TAG_PARA_TEXT, L + 3, utf16("CFR 설명")),
    ]
    const pic = Buffer.alloc(73)
    pic.writeUInt16LE(1, 71)
    const { blocks } = parse([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 1, tblCtrl()),
      rec(TAG_TABLE, 2, tableRecData(2, 2)),
      ...cell(2, 0, 0, "병합", 1, 2),
      rec(TAG_LIST_HEADER, 2, cellLH(1, 0)), ...footPara(2),
      // 그림을 품은 셀 — blocks 가 달리는 경로
      rec(TAG_LIST_HEADER, 2, cellLH(1, 1)),
      rec(TAG_PARA_HEADER, 2, paraHeaderData()),
      rec(TAG_CTRL_HEADER, 3, Buffer.from(" osg", "ascii")),
      rec(TAG_SHAPE_COMPONENT_PICTURE, 4, pic),
    ])
    const t = tables(blocks)[0]
    assert.equal(t.cells[0][1].text, "법령1) (주: 1) CFR 설명)")
    assert.equal(t.cells[0][1].blocks, undefined, "각주만으로는 구조 blocks 를 달지 않는다 (HWPX 와 같음)")
    const md = blocksToMarkdown(blocks)
    assert.ok(md.includes("(주: 1) CFR 설명)"), md)
  })
})

describe("머리말·각주 표를 편 글의 이미지 — 추출 파일명으로 (HWPX 머리말 표 \"… / ![image](…)\" 대칭)", () => {
  it("본문 image 블록이 없는 그림은 스윕 파일명으로 sentinel 을 편다", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const blocks: IRBlock[] = [{ type: "paragraph", text: "수능 모의고사 / ![image](hwp5bin:3)\n22-09 교육" }, { type: "paragraph", text: "본문" }]
    const images = extractHwp5Images([{ name: "BIN0003.png", content: png }], blocks, [], true)
    assert.equal(images.length, 1)
    assert.equal(blocks[0].text, `수능 모의고사 / ![image](${images[0].filename})\n22-09 교육`)
  })
})

describe("이미지 형식 판별 — 한컴 BinData WMF(배치 헤더 없음)·TIFF", () => {
  it("표준 WMF 헤더·TIFF 리틀/빅 엔디언", () => {
    assert.equal(detectImageMime(Buffer.from([0x01, 0x00, 0x09, 0x00, 0x00, 0x03])), "image/wmf")
    assert.equal(detectImageMime(Buffer.from([0x49, 0x49, 0x2a, 0x00])), "image/tiff")
    assert.equal(detectImageMime(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])), "image/tiff")
    assert.equal(detectImageMime(Buffer.from([0x01, 0x00, 0x00, 0x00])), "image/emf")
  })
})

describe("인라인 강조 span — HWPX run-spans 와 같은 판정 (글자 모양 굵게·밑줄)", () => {
  const docInfo = {
    charShapes: [{ fontSize: 100, attrFlags: 0 }, { fontSize: 100, attrFlags: 0x02 }, { fontSize: 100, attrFlags: 1 << 2 }, { fontSize: 100, attrFlags: 1 << 15 }],
    paraShapes: [], styles: [], binData: [], numberings: [], bullets: [], borderEdges: [],
  } as unknown as Parameters<typeof parseSection>[1]
  const para = (text: string, runs: Array<[number, number]>): Buffer[] => {
    const cs = Buffer.alloc(runs.length * 8)
    runs.forEach(([p, id], k) => { cs.writeUInt32LE(p, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return [rec(TAG_PARA_HEADER, 0, paraHeaderData()), rec(TAG_PARA_TEXT, 1, utf16(text)), rec(0x44, 1, cs)]
  }
  const parseWith = (bufs: Buffer[]) => parseSection(readRecords(Buffer.concat(bufs)), docInfo, [], 1, createHwp5DocState())

  it("문단 안 굵게·밑줄 조각을 span 으로 — 마크다운 ** · <u>", () => {
    const blocks = parseWith(para("성명 홍길동 확인", [[0, 0], [3, 1], [6, 0], [7, 2]]))
    assert.deepEqual(blocks[0].spans, [{ text: "성명 " }, { text: "홍길동", bold: true }, { text: " " }, { text: "확인", underline: true }])
    assert.equal(blocksToMarkdown(blocks).trim(), "성명 **홍길동** <u>확인</u>")
  })

  it("굵은 글 사이 보통 위첨자 — 첨자 태그가 span 마다 짝이 맞아 강조를 버리지 않는다 (HWPX 와 같다)", () => {
    // 굵은 "확충" · 보통 위첨자 "*" · 굵은 " 및" — 종전엔 닫는 </sup> 가 다음 span 으로 가 문단 강조가 통째 사라졌다
    const blocks = parseWith(para("확충* 및", [[0, 1], [2, 3], [3, 1]]))
    assert.equal(blocksToMarkdown(blocks).trim(), "**확충**<sup>\\*</sup> **및**")
  })

  it("강제 줄바꿈이 든 문단도 강조를 낸다: 표지는 줄마다 (HWPX 와 같다)", () => {
    const blocks = parseWith(para("첫 줄\n둘째 줄", [[0, 1]]))
    assert.deepEqual(blocks[0].spans, [{ text: "첫 줄\n둘째 줄", bold: true }])
    assert.equal(blocksToMarkdown(blocks).trim(), "**첫 줄**\n**둘째 줄**")
  })

  it("span 이 붙은 밑줄 문단은 글에 <u> 를 굽지 않는다 — 표지는 span 이 담는다 (칸 글로 그리는 경로에 표지가 남지 않게)", () => {
    const blocks = parseWith(para("밑줄 문단", [[0, 2]]))
    assert.equal(blocks[0].text, "밑줄 문단")
    assert.equal(blocksToMarkdown(blocks).trim(), "<u>밑줄 문단</u>")
  })

  it("머리말 컨트롤이 붙은 문단 — 머리말이 비었으면 강조를 내고, 글이 있으면 평문 (HWPX 는 글 담은 ctrl 문단만 강조를 막는다)", () => {
    const withHeader = (inner: Buffer[]): Buffer[] => {
      const cs = Buffer.alloc(8); cs.writeUInt32LE(0, 0); cs.writeUInt32LE(1, 4)
      return [rec(TAG_PARA_HEADER, 0, paraHeaderData()), rec(TAG_PARA_TEXT, 1, Buffer.concat([extCtrlChar(0x10, "daeh"), utf16("굵은 글")])),
        rec(0x44, 1, cs), rec(TAG_CTRL_HEADER, 1, Buffer.from("daeh", "ascii")), rec(TAG_LIST_HEADER, 2, Buffer.alloc(8)), ...inner]
    }
    const empty = parseWith(withHeader([rec(TAG_PARA_HEADER, 2, paraHeaderData())]))
    assert.deepEqual(empty[0].spans, [{ text: "굵은 글", bold: true }])
    const filled = parseWith(withHeader([rec(TAG_PARA_HEADER, 2, paraHeaderData()), rec(TAG_PARA_TEXT, 3, utf16("머리말 글"))]))
    assert.equal(filled.find(b => b.text?.includes("굵은 글"))?.spans, undefined)
  })

  const P04 = join(import.meta.dirname, "..", "bench", "corpus", "pairs")
  const p04 = existsSync(P04) ? readdirSync(P04).find(f => f.startsWith("pair04-") && f.endsWith(".hwp")) : undefined
  it("글상자 바로 안 문단은 강조 없이 평문 — HWPX drawText 문단과 같다 (코퍼스)", { skip: !p04 }, () => {
    const md = parseHwp5Document(readFileSync(join(P04, p04!))).markdown
    assert.ok(/(^|\n)55(\n|$)/.test(md) && !md.includes("*55*"), "글상자 \"55\" 문단")
  })

  it("강조 없는 문단은 span 없이 평문", () => {
    assert.equal(parseWith(para("평문 문단", [[0, 0]]))[0].spans, undefined)
  })
})

describe("변경 추적으로 지운 구간 — 글을 내지 않는다 (HWPX deleteBegin~deleteEnd 대칭)", () => {
  /** 영역 태그 레코드 — [시작, 끝) WCHAR 위치 + 종류 상위 8비트 */
  const ranges = (...tags: Array<[number, number, number]>): Buffer => {
    const d = Buffer.alloc(12 * tags.length)
    tags.forEach(([from, to, kind], i) => { d.writeUInt32LE(from, i * 12); d.writeUInt32LE(to, i * 12 + 4); d.writeUInt32LE(((kind << 24) | 1) >>> 0, i * 12 + 8) })
    return rec(TAG_PARA_RANGE_TAG, 1, d)
  }
  // 위치(WCHAR): 지0 운1 탭2~9(16바이트) 😀10~11(서로게이트 짝) 남12 은13 글14
  const text = Buffer.concat([utf16("지운"), tabChar(0), utf16("😀남은 글")])
  const run = (trackChanges: boolean, ...tags: Array<[number, number, number]>) => {
    const doc = createHwp5DocState()
    doc.trackChanges = trackChanges
    const warnings: ParseWarning[] = []
    const blocks = parseSection(readRecords(Buffer.concat([rec(TAG_PARA_HEADER, 0, paraHeaderData()), rec(TAG_PARA_TEXT, 1, text), ranges(...tags)])), null, warnings, 1, doc)
    return { text: blocks.map(b => b.text).join("|"), warnings }
  }

  it("지움 구간 안의 그림은 내지 않고, 그 BinData 를 스윕 제외 목록에 둔다 — 구간 밖 그림은 그대로", () => {
    const pic = Buffer.alloc(73)
    pic.writeUInt16LE(1, 71) // BinData 스토리지 1
    // 위치(WCHAR): 그림 컨트롤 0~7, 글8
    const records = (tags: Array<[number, number, number]>): Buffer => Buffer.concat([
      rec(TAG_PARA_HEADER, 0, paraHeaderData()),
      rec(TAG_PARA_TEXT, 1, Buffer.concat([extCtrlChar(11, " osg"), utf16("글")])),
      ranges(...tags),
      rec(TAG_CTRL_HEADER, 1, Buffer.from(" osg", "ascii")),
      rec(TAG_SHAPE_COMPONENT_PICTURE, 2, pic),
    ])
    const doc = createHwp5DocState()
    doc.trackChanges = true
    const blocks = parseSection(readRecords(records([[0, 8, RANGE_TRACK_DELETE]])), null, [], 1, doc)
    assert.deepEqual(blocks.map(b => b.type), ["paragraph"])
    assert.equal(blocks[0].text, "글")
    assert.deepEqual([...doc.deletedImageIds ?? []], [1])

    const keptDoc = createHwp5DocState()
    keptDoc.trackChanges = true
    const kept = parseSection(readRecords(records([[8, 9, RANGE_TRACK_DELETE]])), null, [], 1, keptDoc)
    assert.ok(kept.some(b => b.type === "image"), JSON.stringify(kept))
    assert.equal(keptDoc.deletedImageIds, undefined)
  })

  it("탭·서로게이트 짝을 지나도 글자 위치가 맞는다 — 지운 구간이 여럿이어도 남은 글만", () => {
    const { text: out, warnings } = run(true, [0, 12, RANGE_TRACK_DELETE], [13, 14, RANGE_TRACK_DELETE])
    assert.equal(out, "남 글")
    assert.equal(warnings.filter(w => w.code === "HIDDEN_TEXT_FILTERED").length, 1)
  })

  it("지움이 아닌 영역 태그(형광펜 2·글자 모양 바꿈 0x12)는 글을 그대로 둔다", () => {
    const { text: out, warnings } = run(true, [0, 15, 2], [0, 15, 0x12])
    assert.equal(out, "지운\t😀남은 글")
    assert.equal(warnings.length, 0)
  })

  it("변경 추적 문서가 아니면 지움 종류도 읽지 않는다", () => {
    assert.equal(run(false, [0, 12, RANGE_TRACK_DELETE]).text, "지운\t😀남은 글")
  })
})
