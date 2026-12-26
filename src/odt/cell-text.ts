/** ODT 표 칸 글: 겹친 칸 잇기, 블록을 칸 글로, 저장된 칸 값 (parser.ts 에서 나눔) */

import type { CellContext, IRBlock } from "../types.js"
import { literal, OFFICE } from "./common.js"

export interface OdtCell extends CellContext {
  blocks?: IRBlock[]
}

/** 겹친 칸의 글·구조를 병합 칸에 잇는다. 어느 한쪽에 구조 블록이 있으면 다른 쪽 글도 문단 블록으로 함께 둔다 */
export function mergeCell(owner: OdtCell, text: string, blocks: IRBlock[] | undefined): void {
  if (owner.blocks || blocks) {
    const asBlocks = (t: string): IRBlock[] => t ? [{ type: "paragraph", text: t, preserveWhitespace: true }] : []
    owner.blocks = [...(owner.blocks ?? asBlocks(owner.text)), ...(blocks ?? asBlocks(text))]
  }
  if (text) owner.text = owner.text ? `${owner.text}\n${text}` : text
}

export function cellText(blocks: IRBlock[], includeTables = false): string {
  return blocks.flatMap(block => {
    // 그림 파일 이름은 칸·각주·메모 글이 아니다. 칸 안 그림은 칸 블록으로 낸다
    if (block.type === "image") return []
    if (block.type === "table") {
      return includeTables ? block.table?.cells.map(row => row.map(cell =>
        cell.blocks ? cellText(cell.blocks, true) : cell.text).filter(Boolean).join(" / ")).filter(Boolean) ?? [] : []
    }
    const text = block.listMarker ? [block.listMarker, block.text].filter(Boolean).join(" ") : block.text ?? ""
    return block.children ? [text, cellText(block.children, includeTables)] : [text]
  }).join("\n")
}

export function cellValue(element: Element): string {
  for (const name of ["string-value", "date-value", "time-value", "boolean-value", "value"]) {
    const value = element.getAttributeNS(OFFICE, name)
    if (value !== null) return literal(value)
  }
  return ""
}
