/**
 * XLSX 칸 하이퍼링크(시트 <hyperlinks><hyperlink ref r:id>) → 칸 글을 "[글](주소)" 로. DOCX 링크와 같은 꼴이고 주소는 sanitizeHref 로
 * 거른다(허용 스킴이 아니면 평문). 같은 문서 안 위치(location 만 있는 링크)는 바깥 주소가 없어 그대로 둔다.
 */
import type JSZip from "jszip"
import { readRels } from "./sheet-charts.js"
import { escapeLinkLabel, sanitizeHref } from "../utils.js"

const cellAt = (ref: string): [number, number] | null => {
  const m = /^([A-Z]{1,3})(\d+)/.exec(ref.toUpperCase())
  if (!m) return null
  let col = 0
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64)
  return [Number(m[2]) - 1, col - 1]
}

/** 시트 XML 의 하이퍼링크를 rows(행 → 열별 글)에 입힌다. 입힌 칸 수 */
export async function applySheetLinks(zip: JSZip, sheetPath: string, sheetXml: string, rows: Map<number, string[]>): Promise<number> {
  const tail = sheetXml.slice(Math.max(0, sheetXml.lastIndexOf("</sheetData>")))
  const links = [...tail.matchAll(/<(?:\w+:)?hyperlink\b([^>]*)\/?>/g)]
  if (!links.length) return 0
  const rels = new Map((await readRels(zip, sheetPath)).map(r => [r.id, r]))
  const found: SheetLink[] = []
  for (const m of links) {
    const ref = /\bref="([^"]+)"/.exec(m[1])?.[1]
    const rid = /\br:id="([^"]+)"/.exec(m[1])?.[1] ?? /\b\w+:id="([^"]+)"/.exec(m[1])?.[1]
    const target = rid ? rels.get(rid)?.target : undefined
    const at = ref ? cellAt(ref) : null
    // r:id 와 함께 든 location 은 그 대상 문서 안 위치다(ECMA-376 §18.3.1.47). location 만 있는 링크는 이 문서 안이라 그대로 둔다
    const location = /\blocation="([^"]+)"/.exec(m[1])?.[1]
    if (target && at) found.push({ row: at[0], col: at[1], target: target.replace(/&amp;/g, "&"), ...(location ? { location: location.replace(/&amp;/g, "&") } : {}) })
  }
  return linkSheetCells(rows, found)
}

/** 칸 링크 하나: 칸(0 기준 행·열)과 거르기 전 주소, 그 주소 문서 안 위치(XLSX location·XLS HLink location) */
export interface SheetLink { row: number; col: number; target: string; location?: string }

/**
 * 칸 링크를 rows(행 → 열별 글)에 "[글](주소)" 로 입힌다. XLSX·XLS 가 같이 쓴다. 주소는 sanitizeHref 로 거르고(허용 스킴이 아니면 평문),
 * 글 없는 칸은 건너뛰며, 같은 칸에 링크가 둘이면 첫 것만. 입힌 칸 수
 */
export function linkSheetCells(rows: Map<number, string[]>, links: SheetLink[]): number {
  let n = 0
  // 이미 링크를 입힌 칸(같은 칸에 hyperlink 가 둘이면 첫 것만). 종전엔 "[" 로 시작하는 칸 글을 입힌 칸으로 보고 링크를 버렸다
  const linked = new Set<string>()
  for (const l of links) {
    // 위치는 주소 뒤 #위치 로. 주소에 이미 # 조각이 있으면 그 조각을 둔다
    const loc = l.location?.replace(/^#/, "")
    const href = sanitizeHref(loc && !l.target.includes("#") ? `${l.target}#${loc}` : l.target)
    if (!href) continue
    const row = rows.get(l.row), text = row?.[l.col]
    if (!row || !text || linked.has(`${l.row},${l.col}`)) continue
    linked.add(`${l.row},${l.col}`)
    // 라벨의 [·] 는 문자 참조로(ODT 링크와 같다). 그대로 두면 "a]b" 가 링크를 "[a]" 에서 닫았다
    row[l.col] = `[${escapeLinkLabel(text)}](${href})`
    n++
  }
  return n
}
