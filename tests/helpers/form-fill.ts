/** 서식 채우기 시험 도우미: HTML 표로 시험 서식을 만들고, 두 채우기 경로(원본 보존 fillHwpx · 읽은 블록 fillFormFields)가 같은 칸에 같은 글을 쓰는지 함께 본다 */
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, fillHwpx, fillFormFields } from "../../src/index.js"
import type { FillInput } from "../../src/form/match.js"
import type { IRBlock, IRTable } from "../../src/types.js"

const KEEP = { layoutTables: "keep", keepTrailingEmptyCols: true } as const
export const table = (...rows: string[]): string => `<table>\n${rows.map(r => `<tr>${r}</tr>`).join("\n")}\n</table>`
export const td = (text = "", attr = ""): string => `<td${attr && " " + attr}>${text}</td>`
export const one = (s: string): string => s.replace(/\s+/g, " ").trim()
const tablesOf = (blocks: IRBlock[]): IRTable[] =>
  blocks.flatMap(b => (b.table ? [b.table, ...b.table.cells.flatMap(row => row.flatMap(c => tablesOf(c?.blocks ?? [])))] : []))
export const sectionOf = async (doc: ArrayBuffer): Promise<string> => (await JSZip.loadAsync(doc)).file("Contents/section0.xml")!.async("string")

export async function blocksOf(doc: ArrayBuffer): Promise<IRBlock[]> {
  const r = await parse(doc, KEEP)
  assert.ok(r.success)
  return r.blocks
}

/** 시험 서식. "_" 여덟은 넓은 빈칸이 된다(마크다운은 이어진 빈칸을 하나로 줄인다). <br> 은 문단을 나누고, "|줄|" 은 한 문단 안 줄바꿈이다 */
export async function form(md: string): Promise<ArrayBuffer> {
  const made = await markdownToHwpx(md.replaceAll("________", "빈칸자리").replaceAll("|줄|", "줄바꿈자리"))
  const zip = await JSZip.loadAsync(made), xml = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", xml.replaceAll("빈칸자리", " ".repeat(30)).replaceAll("줄바꿈자리", "<hp:lineBreak/>"))
  return zip.generateAsync({ type: "arraybuffer" })
}

/** 두 경로로 채워 쓴 칸 "행,열 칸 글" 목록이 같은지 보고 그 목록과 채운 문서를 준다 */
export async function fill(doc: ArrayBuffer, values: Record<string, FillInput>) {
  const ir = fillFormFields(await blocksOf(doc), values), hx = await fillHwpx(doc, values)
  const where = (filled: typeof ir.filled, blocks: IRBlock[]): string[] => {
    const tables = tablesOf(blocks)
    return [...new Set(filled.map(f => `${f.target!.row},${f.target!.col} ${one(tables[f.target!.table].cells[f.target!.row][f.target!.col].text)}`))].sort()
  }
  const a = where(ir.filled, ir.blocks), b = where(hx.filled, await blocksOf(hx.buffer))
  assert.deepEqual(a, b, "두 경로가 쓴 칸이 다르다")
  assert.deepEqual([...ir.unmatched].sort(), [...hx.unmatched].sort(), "두 경로가 못 넣은 이름이 다르다")
  return { at: b, unmatched: hx.unmatched, buffer: hx.buffer }
}
