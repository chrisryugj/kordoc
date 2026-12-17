import {
  appendParaText, appendTrackDeleteRanges, createParaTextState, TAG_CTRL_HEADER, TAG_PARA_HEADER,
  TAG_LIST_HEADER, TAG_TABLE, TAG_PARA_LINE_SEG, TAG_PARA_RANGE_TAG, TAG_PARA_TEXT, TAG_SHAPE_COMPONENT_OLE, type HwpRecord,
} from "./record.js"
import { deletedLookup } from "./body-style.js"
import type { Hwp5SectionPageDetect } from "./page-boundary.js"

const TABLE_CONTROL = 0x74626c20
const DRAWING_CONTROL = 0x67736f20

/** 같은 컨트롤에 OLE가 여럿이면 조판 결과와 원본을 일대일로 짝지을 수 없다. */
export function hwp5OleControls(records: HwpRecord[], base: number, detect?: Hwp5SectionPageDetect) {
  const refs = new Map<string, number>()
  const tables = new Map<number, Map<number, number>>()
  let paragraph = -1
  let control = -1
  let inBody = false
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (record.level === 0) {
      inBody = record.tagId === TAG_PARA_HEADER
      if (inBody) paragraph++
      control = -1
      continue
    }
    if (!inBody || record.level !== 1 || record.tagId !== TAG_CTRL_HEADER) continue
    control++
    if (record.data.length < 4) continue
    const type = record.data.readUInt32LE()
    if (type !== TABLE_CONTROL && type !== DRAWING_CONTROL) continue
    const start = i + 1
    let table = false, cell = -1, cellPara = -1, objects = 0
    while (i + 1 < records.length && records[i + 1].level > 1) {
      const child = records[++i]
      if (type === TABLE_CONTROL && child.level === 2) {
        if (child.tagId === TAG_TABLE) table = true
        if (table && child.tagId === TAG_LIST_HEADER) { cell++; cellPara = -1 }
        if (cell >= 0 && child.tagId === TAG_PARA_HEADER) cellPara++
      }
      if (child.tagId !== TAG_SHAPE_COMPONENT_OLE) continue
      objects++
      if (type === TABLE_CONTROL ? cellPara < 0 || child.level !== 5 : child.level !== 3) continue
      const key = `${paragraph}:${control}:${table ? [cell, cellPara] : ""}`
      const id = child.data.length >= 14 ? child.data.readUInt16LE(12) : 0
      refs.set(key, refs.has(key) && refs.get(key) !== id ? 0 : id)
    }
    if (!table || objects !== 1 || !detect || detect.splitParagraphs.has(paragraph)
      || !tableOleOnOnePage(records, start, i + 1)) continue
    const inParagraph = tables.get(paragraph) ?? new Map<number, number>()
    inParagraph.set(control, base + detect.pageAtPara[paragraph] + 1)
    tables.set(paragraph, inParagraph)
  }
  return { refs, tables }
}

function tableOleOnOnePage(records: HwpRecord[], start: number, end: number): boolean {
  let cells = 0
  let needsLines = false
  let previousY = Number.NEGATIVE_INFINITY
  for (let i = start; i < end; i++) {
    const record = records[i]
    if (record.level === 2 && record.tagId === TAG_LIST_HEADER) {
      if (++cells > 1 || record.data.length < 12) return false
    } else if (record.level === 2 && record.tagId === TAG_PARA_HEADER) {
      if (needsLines || cells !== 1) return false
      needsLines = true
    } else if (record.level === 3 && record.tagId === TAG_PARA_LINE_SEG) {
      if (!record.data.length || record.data.length % 36 !== 0) return false
      needsLines = false
      for (let off = 0; off < record.data.length; off += 36) {
        const y = record.data.readInt32LE(off + 4)
        if (y < previousY) return false
        previousY = y
      }
    } else if (record.tagId === TAG_SHAPE_COMPONENT_OLE) {
      if (record.level !== 5 || cells !== 1 || needsLines || record.data.length < 14) return false
    }
  }
  return !needsLines
}

export function hwp5OleAnchorPages(records: HwpRecord[], detect: Hwp5SectionPageDetect, base: number): {
  anchors: Map<number, number>
  controls: Map<number, number>
} {
  const anchors = new Map<number, number>()
  const controls = new Map<number, number>()
  if (!records.some(record => record.tagId === TAG_SHAPE_COMPONENT_OLE)) return { anchors, controls }
  for (const [para, page] of detect.pageAtPara.entries()) anchors.set(para, base + page + 1)

  for (const [para, { start, end, breaks }] of detect.splitParagraphs) {
    anchors.delete(para)
    const texts: Buffer[] = []
    const headers: number[] = []
    const oleHeaders = new Set<number>()
    for (let i = start + 1; i < end;) {
      const record = records[i]
      if (record.level === 1 && record.tagId === TAG_CTRL_HEADER) {
        const header = i++
        headers.push(header)
        while (i < end && records[i].level > 1) {
          if (records[i].tagId === TAG_SHAPE_COMPONENT_OLE) oleHeaders.add(header)
          i++
        }
      } else {
        if (record.level === 1 && record.tagId === TAG_PARA_TEXT) texts.push(record.data)
        i++
      }
    }
    if (!oleHeaders.size || breaks.some(({ position }, i) => position <= (breaks[i - 1]?.position ?? 0))) continue

    let aligned = true
    const matches = new Map<number, number>()
    const textState = createParaTextState()
    let cut = 0
    let page = detect.pageAtPara[para]
    for (const text of texts) appendParaText(textState, text, (idx, id, _deleted, position) => {
      if (idx < 0) return undefined
      const header = headers[idx]
      const data = records[header]?.data
      if (!data || data.length < 4 || data.readUInt32LE(0) !== id) aligned = false
      if (!oleHeaders.has(header)) return undefined
      while (cut < breaks.length && breaks[cut].position <= position) page = breaks[cut++].page
      matches.set(header, base + page + 1)
      return undefined
    })
    if (!aligned || textState.ctrlIdx !== headers.length || matches.size !== oleHeaders.size
      || breaks[breaks.length - 1].position >= (textState.wpos ?? 0)) continue
    for (const [header, page] of matches) controls.set(header, page)
    // 조판 엔진의 문단 단위 매핑은 모든 OLE가 한 쪽에 있을 때만 쓴다.
    const pages = new Set(matches.values())
    if (pages.size === 1) anchors.set(para, pages.values().next().value!)
  }
  return { anchors, controls }
}

export function suppressDeletedChartReferences(data: Buffer, records: HwpRecord[]): Buffer {
  if (!records.some(record => record.tagId === TAG_PARA_RANGE_TAG)
    || !records.some(record => record.tagId === TAG_SHAPE_COMPONENT_OLE)) return data

  const subtreeEnd = new Uint32Array(records.length)
  const oleCount = new Uint32Array(records.length + 1)
  const ancestors: number[] = []
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    while (ancestors.length && records[ancestors[ancestors.length - 1]].level >= record.level) {
      const previous = ancestors[ancestors.length - 1]
      ancestors.pop()
      subtreeEnd[previous] = i
    }
    ancestors.push(i)
    oleCount[i + 1] = oleCount[i] + Number(record.tagId === TAG_SHAPE_COMPONENT_OLE)
  }
  for (const index of ancestors) subtreeEnd[index] = records.length

  const hiddenControls = new Map<number, number>()
  for (let i = 0; i < records.length; i++) {
    const paragraph = records[i]
    if (paragraph.tagId !== TAG_PARA_HEADER || oleCount[i] === oleCount[subtreeEnd[i]]) continue
    const ranges: Array<[number, number]> = []
    const controls: number[] = []
    const texts: Buffer[] = []
    for (let j = i + 1; j < subtreeEnd[i]; j = subtreeEnd[j]) {
      const child = records[j]
      if (child.level !== paragraph.level + 1) continue
      switch (child.tagId) {
        case TAG_CTRL_HEADER: controls.push(j); break
        case TAG_PARA_TEXT: texts.push(child.data); break
        case TAG_PARA_RANGE_TAG:
          if (child.data.length % 12 !== 0) throw new Error("잘린 변경추적 범위")
          appendTrackDeleteRanges(child.data, ranges)
          break
      }
    }
    if (ranges.length === 0) continue

    const state = createParaTextState()
    state.deletedAt = deletedLookup(ranges)
    for (const text of texts) {
      appendParaText(state, text, (index, id, deleted) => {
        if (index < 0) return null
        const control = controls[index]
        const header = records[control]
        if (!header || header.data.length < 4 || header.data.readUInt32LE(0) !== id) {
          throw new Error("변경추적 문단의 개체 자리를 확인할 수 없습니다")
        }
        if (deleted && oleCount[control] !== oleCount[subtreeEnd[control]]) {
          hiddenControls.set(control, subtreeEnd[control])
        }
        return null
      })
    }
    if (state.ctrlIdx !== controls.length) throw new Error("변경추적 문단의 개체 수가 일치하지 않습니다")
  }

  if (hiddenControls.size === 0) return data
  const out = Buffer.from(data)
  let hiddenThrough = 0
  for (let i = 0; i < records.length; i++) {
    hiddenThrough = Math.max(hiddenThrough, hiddenControls.get(i) ?? 0)
    const record = records[i]
    if (i >= hiddenThrough || record.tagId !== TAG_SHAPE_COMPONENT_OLE) continue
    clearOleReference(out, data, record)
  }
  return out
}

export function clearSectionOleReferences(data: Buffer, records: HwpRecord[]): Buffer {
  const out = Buffer.from(data)
  for (const record of records) {
    if (record.tagId === TAG_SHAPE_COMPONENT_OLE) clearOleReference(out, data, record)
  }
  return out
}

function clearOleReference(out: Buffer, data: Buffer, record: HwpRecord): void {
  if (record.data.length < 14) throw new Error("잘린 OLE 개체")
  // 다른 개체가 공유하는 스트림과 조판 위치를 유지하려고 이 OLE 참조의 BinData ID만 지운다.
  out.writeUInt16LE(0, record.data.byteOffset - data.byteOffset + 12)
}
