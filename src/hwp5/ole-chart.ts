/**
 * HWP·HWPX 의 OLE 개체(4바이트 길이 머리 + 복합 문서) 읽기.
 * 차트 개체는 한글이 함께 넣는 OOXML 차트 스트림을, 엑셀 개체는 Workbook 스트림(BIFF8)을 표로 낸다.
 */
import { createRequire } from "module"
import { parseChartXml } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import type { TableCellBudget } from "../table/builder.js"
import { parseXlsDocumentSync } from "../xls/parser.js"
import { SHEET_TABLE_REFUSED, SHEET_TEXT_CUT, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import type { IRBlock, ParseWarning } from "../types.js"

const require = createRequire(import.meta.url)
const CFB: { read(d: Buffer, o: { type: "buffer" }): { FileIndex: Array<{ name: string }> }; find(c: unknown, p: string): { content?: Buffer | Uint8Array } | null } = require("cfb")

const storageOf = (data: Buffer | undefined) => {
  if (!data || data.length < 12) return null
  try {
    return CFB.read(data.subarray(4), { type: "buffer" })
  } catch {
    return null
  }
}

export function oleChartXml(data: Buffer | undefined): Buffer | null {
  const cfb = storageOf(data)
  const e = cfb ? CFB.find(cfb, "OOXMLChartContents") : null
  return e?.content?.length ? Buffer.from(e.content) : null
}

/**
 * OLE 개체 → 블록: 차트면 차트 표, 엑셀 개체면 시트 표(캡션 "엑셀 개체: 시트 이름"). 못 읽는 개체는 빈 배열.
 * sheetText 는 바깥 문서 하나의 시트 글자 예산: 문서의 엑셀 개체가 함께 쓴다(개체마다 통합 문서 예산을 새로 잡으면 개체 수만큼 곱해졌다)
 */
export function oleObjectBlocks(data: Buffer | undefined, warnings?: ParseWarning[], budget?: TableCellBudget, sheetText?: SheetTextBudget): IRBlock[] {
  const xml = oleChartXml(data)
  if (xml) {
    const chart = parseChartXml(xml.toString("utf8"), warnings)
    return chart ? budgetedChartBlocks(chart, budget) : []
  }
  const cfb = storageOf(data)
  if (!cfb || !cfb.FileIndex.some(e => e.name === "Workbook" || e.name === "Book")) return []
  try {
    const out: IRBlock[] = []
    let sheet = ""
    // 시트 표는 바깥 문서의 표 칸 예산을 함께 쓴다: 개체마다 새 예산이면 엑셀 개체 수만큼 곱해졌다
    const r = parseXlsDocumentSync(data!.subarray(4), undefined, budget, sheetText)
    // 시트 글자 예산에 걸려 행을 뺀 시트는 바깥 문서 경고로 알린다(개체 안 쪽 번호는 시트 순번이라 싣지 않는다)
    for (const w of r.warnings ?? []) if (w.code === "PARTIAL_PARSE" && w.message.includes(SHEET_TEXT_CUT)) warnings?.push({ code: w.code, message: `엑셀 개체 ${w.message}` })
    // 표 칸 예산에 걸려 표 대신 칸 글 문단을 낸 시트는 캡션 줄과 칸 글 줄을 문단 하나로 낸다(표만 고르면 그 시트 글이 빠진다.
    // 칸 글이 수십만 줄이어도 블록은 시트마다 하나라 부른 쪽이 펼쳐 넣어도 된다)
    const refused = new Set((r.warnings ?? []).filter(w => w.code === "TRUNCATED_TABLE" && w.message.endsWith(SHEET_TABLE_REFUSED)).map(w => w.page))
    const texts = new Map<IRBlock, string[]>()
    let lines: string[] | null = null
    for (const b of r.blocks) {
      if (b.type === "heading") sheet = b.text ?? ""
      else if (b.type === "table" && b.table) out.push({ ...b, table: { ...b.table, caption: `엑셀 개체${sheet ? `: ${sheet}` : ""}` } })
      else if (b.type === "paragraph" && b.pageNumber !== undefined && refused.has(b.pageNumber) && b.text) {
        if (!lines) {
          const p: IRBlock = { type: "paragraph", text: "" }
          texts.set(p, (lines = [`엑셀 개체${sheet ? `: ${sheet}` : ""}`]))
          out.push(p)
        }
        lines.push(b.text)
        continue
      }
      lines = null
    }
    for (const [p, l] of texts) p.text = l.join("\n")
    return out
  } catch {
    // BIFF8 이 아닌 통합 문서(한셀 등)·손상 — 개체를 건너뛴다
    return []
  }
}
