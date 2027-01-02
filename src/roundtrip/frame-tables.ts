/**
 * 편집(패치·세션)에서 kordoc 생성기의 제목 틀·요약 상자·목차 표를 다루는 곳. 어느 표가 그런 표인지는 파서와 같은 판정으로 정하고
 * (hwpx/kordoc-frames.ts), 제목을 고치면 그 제목을 한 번 더 적은 목차·표지 사본도 같이 고친다.
 */

import { frameHead, frameKey, hasFrameMark, isFrameCopy, readFrame, splitLabel, titleKeys, type FrameCell } from "../hwpx/kordoc-frames.js"
import { minimalTextSplices } from "./inline-edit.js"
import { applySplices, buildParagraphSplices, findElementEnd, scanSectionXml, type ScanCell, type ScanParagraph, type ScanTable, type SectionScan, type SpliceEdit } from "./source-map.js"

/** 요소 이름들 (fieldBegin 은 종류까지, 주석과 CDATA 는 뺀다) */
const elementTags = (xml: string): string[] =>
  [...xml.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[\w.-]+:)?([\w.-]+)([^>]*)>/g)]
    .flatMap(m => !m[1] ? [] : m[1] === "fieldBegin" ? `${m[1]}:${m[2].match(/\stype="([^"]*)"/)?.[1]}` : m[1])

/** 문서의 모든 구역을 훑은 뒤, 파서가 표 대신 제목·인용문으로 내거나 사본이라 뺀 최상위 표에 channel 을 단다 */
export function settleFrames(scans: SectionScan[]): void {
  const titles = new Set<string>(), copies: Array<{ table: ScanTable; mark: FrameCell }> = []
  for (const { xml, tables } of scans) for (const table of tables) {
    if (table.deleted || !hasFrameMark(table.rows.flat())) continue
    const rows = table.rows.map(r => r.map(cell => ({ cell, name: cell.name, lines: cell.paragraphs.map(p => p.deleted ? "" : p.text) })))
    const frame = readFrame(rows, elementTags(xml.slice(table.start, findElementEnd(xml, table.start))))
    if (!frame) continue
    table.channelCell = frame.mark.cell
    if (frame.kind === "copy") { copies.push({ table, mark: frame.mark }); continue }
    table.channel = frame.kind
    table.channelParas = [frame.mark, ...(frame.kind === "heading" ? frame.rest : [])].flatMap(c => c.cell.paragraphs)
    if (frame.kind !== "heading") continue
    for (const key of titleKeys(frame.mark)) titles.add(key)
    const written = (ps: ScanParagraph[] = []): ScanParagraph | undefined => ps.find(p => !p.deleted && p.text.trim()), title = written(table.channelCell.paragraphs)
    if (title) title.label = written(frame.side?.cell.paragraphs)
  }
  for (const { table, mark } of copies) if (isFrameCopy(mark, titles)) table.channel = "skip"
}

/** 제목 앞 칸의 번호·"별 첨" 까지 고친 편집이면 앞 칸을 고치는 splice 와 남은 제목. 앞 칸이 없거나 글을 가를 수 없으면 null */
export function labelEdit(para: ScanParagraph, title: string, edited: string, xml?: string): { splices: SpliceEdit[]; title: string } | null {
  const cell = para.label?.text.trim(), cut = cell && xml ? splitLabel(cell, title, edited) : null
  if (!cut) return null
  const splices = cut[0] === cell ? [] : minimalTextSplices(para.label!, xml!, para.label!.text, cut[0]) ?? buildParagraphSplices(para.label!, cut[0], xml)
  return splices && { splices, title: cut[1] }
}

/** 편집이 고친 제목 틀의 줄마다 [전, 후]와 앞 칸 글의 [전, 후]. 줄 수가 바뀐 제목은 맞대지 않는다 */
function titleEdit(scan: SectionScan, splices: SpliceEdit[], table: ScanTable): { lines: Array<[string, string]>; label: [string, string] } {
  const end = findElementEnd(scan.xml, table.start), mark = table.channelCell!.name
  const own = splices.filter(s => s.start >= table.start && s.end <= end).map(s => ({ ...s, start: s.start - table.start, end: s.end - table.start }))
  const text = (c?: ScanCell): string[] => (c?.paragraphs ?? []).filter(p => !p.deleted).map(p => p.text)
  const read = (t?: ScanTable): { lines: string[]; label: string } => {
    const row = t?.rows.find(r => r.some(c => c.name === mark)) ?? []
    return { lines: text(row.find(c => c.name === mark)), label: row[0]?.name === mark ? "" : text(row[0]).join("").replace(/\s+/g, "") }
  }
  const before = read(table), after = own.length ? read(scanSectionXml(applySplices(scan.xml.slice(table.start, end), own), 0, true).tables[0]) : before
  const pairs = before.lines.length === after.lines.length ? before.lines.map((b, i): [string, string] => [b, after.lines[i]]) : []
  return { lines: pairs.length > 1 ? [...pairs, [before.lines.join(""), after.lines.join("")]] : pairs, label: [before.label, after.label] }
}

/** 제목을 고친 편집이면 그 제목의 사본(목차·표지 제목) 줄도 같은 글로 고친다. 두면 문서에 옛 제목이 남고, 다시 읽을 때 사본이 아닌 표로 나온다 */
export function syncFrameCopies(scans: SectionScan[], sectionSplices: SpliceEdit[][]): void {
  const copies = scans.flatMap((s, i) => s.tables.filter(t => t.channel === "skip").map(table => ({ i, table })))
  if (!copies.length) return
  const titles = scans.flatMap((s, i) => s.tables.filter(t => t.channel === "heading")
    .map(t => ({ top: t.channelCell!.name === "__kordoc_h1", ...titleEdit(s, sectionSplices[i], t) })))
  if (titles.every(t => [t.label, ...t.lines].every(([a, b]) => a === b))) return
  for (const { i, table } of copies) {
    // 표지 제목은 문서 제목의 사본, 목차는 장·절 제목의 사본이다. 같은 제목이 여럿이면 나온 차례로 짝짓는다
    const cover = table.channelCell!.name === "__kordoc_skip", seen = new Map<string, number>()
    for (const para of table.rows.flat().flatMap(c => c.paragraphs)) {
      const key = frameKey(para.text)
      if (!key) continue
      const nth = seen.get(key) ?? 0
      seen.set(key, nth + 1)
      const same = (among: typeof titles): Array<[[string, string], [string, string]]> =>
        among.flatMap(t => t.lines.filter(([a]) => frameKey(a) === key).slice(0, 1).map((l): [[string, string], [string, string]] => [l, t.label]))
      const hit = same(titles.filter(t => t.top === cover))[nth] ?? same(titles)[nth]
      if (!hit) continue
      const [[before, after], [was, now]] = hit
      let text = before === after ? para.text : para.text.trim() === before.trim() ? after
        : frameHead(para.text) + (frameHead(before).trim() ? after.slice(frameHead(after).length) : after.trim())
      // 목차에는 앞 칸의 낱말이 "[별첨] 제목" 으로 적혀 있다
      if (was !== now && text.startsWith(`[${was}]`)) text = now ? `[${now}]${text.slice(was.length + 2)}` : text.slice(was.length + 2).trimStart()
      if (text === para.text) continue
      const xml = scans[i].xml
      sectionSplices[i].push(...minimalTextSplices(para, xml, para.text, text) ?? buildParagraphSplices(para, text, xml) ?? [])
    }
  }
}
