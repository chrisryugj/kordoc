/**
 * patchHwp 시험용 합성 HWP 빌더. 레코드·문단·표를 바이트로 만들고 CFB 컨테이너에 담는다.
 * hwp5-patch*.test.ts 가 같이 쓴다.
 */

import { createRequire } from "module"

const require = createRequire(import.meta.url)
export const CFB = require("cfb")

// ─── 합성 HWP 빌더 ───────────────────────────────────

export function rec(tagId: number, level: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([header, data])
}

export function utf16(s: string): Buffer {
  return Buffer.from(s, "utf16le")
}

/** 현실적 LINE_SEG 1세그(vPos·lineH=1200·textH=1200·lineSpc=120 → pitch 1320) — 다중줄 세그 합성 검증용 */
export function lineSeg36(vPos = 0): Buffer {
  const ls = Buffer.alloc(36)
  ls.writeInt32LE(vPos, 4)   // 줄 세로 위치
  ls.writeInt32LE(1200, 8)   // 줄 높이
  ls.writeInt32LE(1200, 12)  // 텍스트 부분 높이
  ls.writeInt32LE(120, 20)   // 줄 간격
  return ls
}

/** PARA_HEADER(24B) + PARA_TEXT(+0x0d) + CHAR_SHAPE(8B) + LINE_SEG(36B) */
export function paragraph(text: string, level = 0): Buffer {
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
export function paragraphWithTab(text: string): Buffer {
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
export function noTextParagraph(level = 0): Buffer {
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
export function table2x2(cells: (string | string[] | null)[][]): Buffer {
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
export function tableMerged(headerText: string, leftText: string | null, rightText: string): Buffer {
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
export function anchorParagraph(text: string, level = 0): Buffer {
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
export function buildHwp(sectionParts: Buffer[], flags = 0, docInfo = Buffer.alloc(0)): Uint8Array {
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
