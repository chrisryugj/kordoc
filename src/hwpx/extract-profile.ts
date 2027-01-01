/**
 * 서식 프로필 추출 (hwpx → FormatProfile) — 이슈 #41 / PR #42 Part B.
 *
 * 원본 hwpx에서 표의 borderFill(테두리·음영)·열너비·셀 글꼴을 읽어
 * FormatProfile JSON으로 뽑는다. 이 프로필을 `markdownToHwpx(md, { profile })`에
 * 넘기면 원본 없이 같은 시각 서식을 재현한다(진짜 라운드트립).
 *
 * render 경로(head-styles/svg-render)는 mm→pt·font→family 손실 변환이라
 * 프로필 충실 추출엔 부적합. 여기서는 header/section XML을 원문 그대로 읽는
 * 얇은 전용 파서를 쓴다.
 */

import JSZip from "jszip"
import { createXmlParser, findChildByLocalName, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, parseHeaderXml } from "./parser-shared.js"
import { assertNotLockedHwpx } from "./crypto.js"
import { KordocError, precheckZipSize, toArrayBuffer } from "../utils.js"
import { detectFormat, detectZipFormat } from "../detect.js"
import { MAX_COLS } from "../table/builder.js"
import { normalizeAnchor, normalizeRowAnchor } from "./gen-profile.js"
import type { FormatProfile, TableProfile, CellProfile, BorderFillDef, BorderDef, CharPrDef } from "./gen-profile.js"
import { readZipEntry } from "./parser-shared.js"

/** localName(접두사 제거)으로 자손 요소 전부 — 문서 순서 보존 */
function elemsByLocal(root: Element | Document, name: string): Element[] {
  const all = root.getElementsByTagName("*")
  const out: Element[] = []
  for (let i = 0; i < all.length; i++) {
    const el = all[i] as Element
    const tag = (el.tagName || el.localName || "").replace(/^[^:]+:/, "")
    if (tag === name) out.push(el)
  }
  return out
}

function borderDefOf(el: Element | null): BorderDef | undefined {
  if (!el) return undefined
  const type = el.getAttribute("type") || "NONE"
  const width = el.getAttribute("width") || "0.1 mm"
  const color = el.getAttribute("color") || "#000000"
  return { type, width, color }
}

/** header.xml → borderFill id → 정의 (원문 그대로) */
function parseBorderFills(headerDoc: Document): Map<string, BorderFillDef> {
  const map = new Map<string, BorderFillDef>()
  for (const bf of elemsByLocal(headerDoc, "borderFill")) {
    const id = bf.getAttribute("id")
    if (!id) continue
    const def: BorderFillDef = {
      leftBorder: borderDefOf(findChildByLocalName(bf, "leftBorder")),
      rightBorder: borderDefOf(findChildByLocalName(bf, "rightBorder")),
      topBorder: borderDefOf(findChildByLocalName(bf, "topBorder")),
      bottomBorder: borderDefOf(findChildByLocalName(bf, "bottomBorder")),
    }
    const fillBrush = findChildByLocalName(bf, "fillBrush")
    const winBrush = fillBrush ? findChildByLocalName(fillBrush, "winBrush") : null
    const face = winBrush?.getAttribute("faceColor")
    if (face && face !== "none") def.fill = { faceColor: face }
    map.set(id, def)
  }
  return map
}

/** header.xml → HANGUL fontface의 font id → 이름 (fontName_hangul 왕복 원료, 0.3.0) */
function parseHangulFonts(headerDoc: Document): Map<string, string> {
  const map = new Map<string, string>()
  for (const ff of elemsByLocal(headerDoc, "fontface")) {
    if (ff.getAttribute("lang") !== "HANGUL") continue
    for (const font of elemsByLocal(ff, "font")) {
      const id = font.getAttribute("id")
      const face = font.getAttribute("face")
      if (id && face) map.set(id, face)
    }
  }
  return map
}

/** header.xml → charPr id → 정의 */
function parseCharPrs(headerDoc: Document, hangulFonts: Map<string, string>): Map<string, CharPrDef> {
  const map = new Map<string, CharPrDef>()
  for (const cp of elemsByLocal(headerDoc, "charPr")) {
    const id = cp.getAttribute("id")
    if (!id) continue
    const def: CharPrDef = {}
    const h = cp.getAttribute("height")
    if (h) def.height_hwpunit = h
    const color = cp.getAttribute("textColor")
    if (color) def.textColor = color
    // 한컴 파일은 굵게·기울임을 속성이 아니라 자식 요소로 적는다 (파서 styles.ts 와 같은 규칙: 둘 다 인정)
    if (cp.getAttribute("bold") === "1" || findChildByLocalName(cp, "bold")) def.bold = true
    if (cp.getAttribute("italic") === "1" || findChildByLocalName(cp, "italic")) def.italic = true
    // 판별자는 type: 한컴은 밑줄 없는 charPr 에도 <hh:underline type="NONE"> 을 넣는다 (파서 styles.ts 와 같은 규칙: BOTTOM 만)
    if (findChildByLocalName(cp, "underline")?.getAttribute("type") === "BOTTOM") def.underline = true
    const fontRef = findChildByLocalName(cp, "fontRef")
    const hangul = fontRef?.getAttribute("hangul")
    if (hangul) {
      def.fontRef_hangul = hangul
      // 순번은 원본 fontfaces에서만 의미가 있다 — 이름을 함께 실어 생성 문서에서
      // 원본 글꼴 목록 없이도 글꼴이 재현되게 한다 (스키마 0.3.0)
      const face = hangulFonts.get(hangul)
      if (face) def.fontName_hangul = face
    }
    map.set(id, def)
  }
  return map
}

/** tbl 조상에 다른 tbl이 있으면 중첩표 — top-level만 문서 표로 센다(generate tableSeq와 정합) */
function isTopLevelTable(tbl: Element): boolean {
  let p = tbl.parentNode as Element | null
  while (p) {
    const tag = ((p as Element).tagName || (p as Element).localName || "").replace(/^[^:]+:/, "")
    if (tag === "tbl") return false
    p = p.parentNode as Element | null
  }
  return true
}

function num(s: string | null | undefined): number | undefined {
  if (s == null) return undefined
  const n = parseInt(s, 10)
  return Number.isFinite(n) ? n : undefined
}

/** 한 <hp:tbl> → TableProfile. 셀이 참조하는 borderFill/charPr만 used_*에 담는다. */
function parseTable(
  tbl: Element,
  tableIndex: number,
  borderFills: Map<string, BorderFillDef>,
  charPrs: Map<string, CharPrDef>,
): TableProfile {
  // 중첩표 셀 제외: 이 tbl 직속 tc만
  const tcs = elemsByLocal(tbl, "tc").filter(tc => nearestTable(tc) === tbl)
  // 행·열 수는 선언값(rowCnt·colCnt)을 실제 칸 주소 끝(addr + span)까지로 줄이고, 열은 파서 열 상한까지. 선언값만 믿으면
  // 804바이트 문서의 colCnt="50000000" 이 열 너비 배열로 RSS 1.67GB 를 썼다. 칸이 없는 표는 선언값(열은 상한까지)
  let maxRow = 0, maxCol = 0
  for (const tc of tcs) {
    const addr = findChildByLocalName(tc, "cellAddr"), span = findChildByLocalName(tc, "cellSpan")
    maxRow = Math.max(maxRow, (num(addr?.getAttribute("rowAddr")) ?? 0) + Math.max(1, num(span?.getAttribute("rowSpan")) ?? 1))
    maxCol = Math.max(maxCol, (num(addr?.getAttribute("colAddr")) ?? 0) + Math.max(1, num(span?.getAttribute("colSpan")) ?? 1))
  }
  const declaredRows = num(tbl.getAttribute("rowCnt")) ?? 0
  const declaredCols = num(tbl.getAttribute("colCnt")) ?? 0
  const rows = tcs.length ? Math.min(declaredRows, maxRow) : declaredRows
  const cols = Math.max(0, Math.min(tcs.length ? Math.min(declaredCols, maxCol) : declaredCols, MAX_COLS))
  const sz = findChildByLocalName(tbl, "sz")
  const width = sz?.getAttribute("width") || undefined

  const cells: CellProfile[] = []
  const usedBf = new Set<string>()
  const usedCp = new Set<string>()
  // 열 너비 — 어느 행이든 span-1 셀이 확정 (그리드 표는 행 무관 동일 열폭),
  // 남는 열은 병합 셀 폭에서 분배 (행0이 전부 병합이던 표의 col_widths 소실 방지)
  const colWidths: (number | undefined)[] = new Array(cols).fill(undefined)
  const spanCells: Array<{ col: number; colSpan: number; w: number }> = []
  // 첫 행 전체 지문(anchor_row, 0.3.0) — (0,0) 빈 셀 크로스탭 대응
  const row0Texts = new Map<number, string>()

  let anchorText = ""

  for (const tc of tcs) {
    const addr = findChildByLocalName(tc, "cellAddr")
    const span = findChildByLocalName(tc, "cellSpan")
    const csz = findChildByLocalName(tc, "cellSz")
    const row = num(addr?.getAttribute("rowAddr")) ?? 0
    const col = num(addr?.getAttribute("colAddr")) ?? 0
    if (row === 0 && col === 0 && !anchorText) anchorText = directCellText(tc)
    if (row === 0) row0Texts.set(col, directCellText(tc))
    const colSpan = num(span?.getAttribute("colSpan")) ?? 1
    const rowSpan = num(span?.getAttribute("rowSpan")) ?? 1
    const bfId = tc.getAttribute("borderFillIDRef") || undefined
    const cpId = firstRunCharPr(tc)

    const cell: CellProfile = { row, col, rowSpan, colSpan }
    const w = csz?.getAttribute("width")
    const hh = csz?.getAttribute("height")
    if (w) cell.width_hwpunit = w
    if (hh) cell.height_hwpunit = hh
    if (bfId) { cell.borderFillIDRef = bfId; usedBf.add(bfId) }
    if (cpId) { cell.charPrIDRef = cpId; usedCp.add(cpId) }
    cells.push(cell)

    const wNum = num(w)
    if (wNum != null && col >= 0 && col < cols) {
      if (colSpan === 1) { if (colWidths[col] == null) colWidths[col] = wNum }
      else spanCells.push({ col, colSpan, w: wNum })
    }
  }

  // 병합 셀 폭 분배 — span-1 셀로 확정 못 한 열만, 알려진 열을 뺀 잔여를 균등 분배
  for (const s of spanCells) {
    const covered = Array.from({ length: Math.min(s.colSpan, cols - s.col) }, (_, i) => s.col + i)
    const unknown = covered.filter(c => colWidths[c] == null)
    if (unknown.length === 0) continue
    const known = covered.reduce((sum, c) => sum + (colWidths[c] ?? 0), 0)
    const each = Math.floor((s.w - known) / unknown.length)
    if (each > 0) for (const c of unknown) colWidths[c] = each
  }

  const table: TableProfile = {
    table_index: tableIndex,
    rows, cols,
    cells,
    used_border_fills: pick(borderFills, usedBf),
  }
  const anchor = normalizeAnchor(anchorText)
  if (anchor) table.anchor_text = anchor
  const rowAnchor = normalizeRowAnchor(Array.from({ length: cols }, (_, c) => row0Texts.get(c) ?? ""))
  if (rowAnchor) table.anchor_row = rowAnchor
  if (width) table.width_hwpunit = width
  if (colWidths.every(w => w != null)) table.col_widths_hwpunit = colWidths.map(String)
  const cp = pick(charPrs, usedCp)
  if (Object.keys(cp).length) table.used_char_prs = cp
  return table
}

/** tc를 감싸는 가장 가까운 tbl (중첩 구분용) */
function nearestTable(tc: Element): Element | null {
  let p = tc.parentNode as Element | null
  while (p) {
    const tag = ((p as Element).tagName || (p as Element).localName || "").replace(/^[^:]+:/, "")
    if (tag === "tbl") return p
    p = p.parentNode as Element | null
  }
  return null
}

/** 셀 내부(중첩표 제외) 첫 run의 charPrIDRef */
function firstRunCharPr(tc: Element): string | undefined {
  for (const run of elemsByLocal(tc, "run")) {
    // 중첩표 안 run 건너뛰기 — run의 조상 tc가 이 tc여야
    if (nearestCell(run) !== tc) continue
    const id = run.getAttribute("charPrIDRef")
    if (id) return id
  }
  return undefined
}

function nearestCell(el: Element): Element | null {
  let p = el.parentNode as Element | null
  while (p) {
    const tag = ((p as Element).tagName || (p as Element).localName || "").replace(/^[^:]+:/, "")
    if (tag === "tc") return p
    p = p.parentNode as Element | null
  }
  return null
}

/** 셀 직속(중첩표 제외) hp:t 텍스트 연결 — anchor_text 원료 */
function directCellText(tc: Element): string {
  let out = ""
  for (const t of elemsByLocal(tc, "t")) {
    if (nearestCell(t) !== tc) continue
    out += t.textContent ?? ""
    if (out.length >= 64) break // 정규화 후 24자 절단 — 원료도 적당히서 끊는다
  }
  return out
}

function pick<T>(map: Map<string, T>, keys: Set<string>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of keys) {
    const v = map.get(k)
    if (v !== undefined) out[k] = v
  }
  return out
}

/**
 * hwpx → FormatProfile. 문서 내 top-level 표를 등장 순서대로 추출한다.
 * @param input hwpx ArrayBuffer 또는 Buffer
 */
export async function hwpxToProfile(input: ArrayBuffer | Buffer): Promise<FormatProfile> {
  const buf = input instanceof ArrayBuffer ? input : toArrayBuffer(input)
  // HWPX 가 아닌 입력(XLSX·DOCX·PDF·HWP 등)은 형식을 알려 거절한다(MCP patch_document 와 같은 판정: ZIP 은 내부 구조로 세분화,
  // 판별 못 하는 ZIP 은 종전대로 읽는다). 종전엔 표 0개 프로필을 써 성공으로 끝났다(CLI profile·MCP extract_profile)
  let format: string = detectFormat(buf)
  if (format === "hwpx") { const z = await detectZipFormat(buf); if (z !== "unknown") format = z }
  if (format !== "hwpx") throw new KordocError(`서식 프로필은 HWPX 견본에서만 뽑습니다 (감지된 포맷: ${format}). 한글에서 HWPX 로 저장해 넘기세요`)
  precheckZipSize(buf, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES) // 파싱 경로와 같은 ZIP bomb 가드
  await assertNotLockedHwpx(buf)
  const zip = await JSZip.loadAsync(buf)
  const parser = createXmlParser()

  const headerFile = zip.file("Contents/header.xml") ?? zip.file(/[Hh]eader\.xml$/)?.[0]
  let headerXml = "<root/>"
  if (headerFile) headerXml = await readZipEntry(headerFile, "text")
  const headerDoc = parseHeaderXml(headerXml)
  const borderFills = parseBorderFills(headerDoc)
  const charPrs = parseCharPrs(headerDoc, parseHangulFonts(headerDoc))

  // section*.xml 을 번호 순서로
  const sectionFiles = zip.file(/[Ss]ection\d+\.xml$/)
    .sort((a, b) => (num(a.name.match(/(\d+)\.xml$/)?.[1] ?? null) ?? 0) - (num(b.name.match(/(\d+)\.xml$/)?.[1] ?? null) ?? 0))

  const tables: TableProfile[] = []
  let tableIndex = 0
  for (const f of sectionFiles) {
    const doc = parser.parseFromString(await readZipEntry(f, "text"), "text/xml") as unknown as Document
    for (const tbl of elemsByLocal(doc, "tbl")) {
      if (!isTopLevelTable(tbl)) continue
      tables.push(parseTable(tbl, tableIndex++, borderFills, charPrs))
    }
  }

  return { schema_version: "0.3.0", tables }
}
