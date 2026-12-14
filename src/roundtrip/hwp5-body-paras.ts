/**
 * HWP 5.x 본문 문단 더하기·빼기 — patch 의 블록 추가·삭제(HWPX 는 structure edit 가 한다).
 *
 * 더하기: 편집본에 새로 생긴 평문 문단을 바로 앞 원문 블록(문단 또는 표를 담은 문단) 뒤에, 그 문단의 문단 모양·첫 글자 모양으로
 * 끼운다(한글에서 Enter 와 같다). 제목·목록·표·강조·링크 같은 마크다운 서식이 든 새 블록은 건너뛴다(원문 서식을 고를 근거가 없다).
 * 빼기: 원문의 맨 문단(컨트롤·누름틀·각주 없음, 섹션 맨 위 레벨)만 레코드를 지운다. 구역 정의가 든 첫 문단은 컨트롤이 있어 지우지 않는다.
 * 끝나면 섹션 마지막 문단 표시를 다시 맞춘다(fixTopLevelLastMark).
 */
import { deleteParagraph, firstCharShape, groupEnd, insertParagraph, newParagraph, NEW_TEXT_CTRL } from "./hwp5-cell-lines.js"
import { styledInline } from "./inline-edit.js"
import type { HwpCharBook } from "./hwp5-char-shape.js"
import type { ScanPara5, SectionScan5 } from "./hwp5-patch.js"

const TAG_PARA_HEADER = 0x42, TAG_CTRL_HEADER = 0x47, TAG_PICTURE = 0x55
const CTRL_TBL = 0x74626c20

/** 레코드가 든 본문 맨 위 문단(PARA_HEADER, level 0) */
export function topParaOf(scan: SectionScan5, idx: number): number {
  let i = idx
  while (i > 0 && !(scan.records[i].tagId === TAG_PARA_HEADER && scan.records[i].level === 0)) i--
  return i
}

/** 문단 묶음에 든 그림 수 (표 칸 안 그림은 표 블록 몫이라 뺀다) */
export function ownPictures(scan: SectionScan5, headerIdx: number): number {
  const recs = scan.records, end = groupEnd(scan, headerIdx)
  let n = 0
  for (let j = headerIdx + 1; j < end; j++) {
    if (recs[j].tagId === TAG_PICTURE) n++
    if (recs[j].tagId !== TAG_CTRL_HEADER || recs[j].data.length < 4 || recs[j].data.readUInt32LE(0) !== CTRL_TBL) continue
    const level = recs[j].level
    while (j + 1 < end && recs[j + 1].level > level) j++
  }
  return n
}

/** 끼울 자리의 기준 — 문단(그 문단 모양을 본뜬다)과 그 묶음 끝 */
export interface BodyAnchor { scan: SectionScan5; tpl: ScanPara5; at: number }

/** 원문 문단이 지울 수 있는 맨 문단인가 */
function plainBodyPara(scan: SectionScan5, p: ScanPara5): boolean {
  if (p.kind !== "body" || scan.records[p.headerIdx].level !== 0 || p.guides.length || p.notes?.length || p.rangeTagCount) return false
  for (let j = p.headerIdx + 1; j < groupEnd(scan, p.headerIdx); j++) if (scan.records[j].tagId === TAG_CTRL_HEADER) return false
  return true
}

/** 본문 맨 위 문단 → 그 뒤가 끼울 자리 */
export function anchorAfter(scan: SectionScan5, p: ScanPara5 | undefined): BodyAnchor | null {
  if (!p || p.kind !== "body" || scan.records[p.headerIdx].level !== 0) return null
  return { scan, tpl: p, at: groupEnd(scan, p.headerIdx) }
}

/**
 * 표를 담은 문단 뒤. 표 담은 문단은 배치용 모양(균등 배분·작은 글자)이 흔해 그대로 본뜨면 새 글이 어긋난다 —
 * 문단 모양은 가까운 글 문단(표 다음, 없으면 앞의 컨트롤 없는 본문 문단)에서, 자리는 표 뒤로
 */
export function anchorAfterHost(scan: SectionScan5, hostIdx: number, paras: ScanPara5[]): BodyAnchor | null {
  const k = paras.findIndex(p => p.headerIdx === hostIdx)
  const host = paras[k]
  if (!host || host.kind !== "body" || scan.records[host.headerIdx].level !== 0) return null
  const textual = (p: ScanPara5) => p.kind === "body" && scan.records[p.headerIdx].level === 0 && p.rawText.trim() !== "" && plainBodyPara(scan, p)
  const tpl = paras.slice(k + 1).find(textual) ?? paras.slice(0, k).reverse().find(textual) ?? host
  return { scan, tpl, at: groupEnd(scan, host.headerIdx) }
}

/** 새 블록 글 — 평문과 서식 조각(styledInline: 조각마다 서식 비트) */
export interface NewText { text: string; segs: string[]; flags: number[] }

/**
 * 새 블록 마크다운이 한 줄 글 문단인가 — 넣을 글과 서식 조각을 돌려준다. 줄 머리의 제목·목록·표·인용·코드·그림, 코드(`)·수식($)·
 * 링크([글](주소))·밑줄·첨자 밖 HTML 태그는 null. 굵게·기울임·취소선·밑줄·첨자는 조각 서식으로(새 글자 모양은 addBodyPara 가 고른다),
 * 그 밖 글자("[붙임 1]", "a_b", "1 | 2")는 그대로, 역슬래시 이스케이프는 푼다
 */
export function newBlockText(raw: string): NewText | null {
  const t = raw.trim()
  if (!t || t.includes("\n")) return null
  if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|!\[)/.test(t)) return null
  // 구분선(---·***·___)은 글 문단이 아니다 (글자 "---" 문단으로 들어갔다)
  if (/^([-*_])(\s*\1){2,}$/.test(t)) return null
  const bare = t.replace(/\\[\\`*_{}[\]()#+\-.!|<>$~]/g, "")  // 이스케이프된 글자는 서식 판정에서 뺀다
  if (/`|\$|\[[^\]]*\]\([^)]*\)|<(?!\/?(?:u|sup|sub)>)\/?[A-Za-z][^>]*>/.test(bare)) return null
  const st = styledInline(t)
  if (!st.plain.trim() || st.plain.includes("\n") || NEW_TEXT_CTRL.test(st.plain)) return null
  return { text: st.plain, segs: st.segs, flags: st.flags }
}

/** 서식 없는 한 줄 글이면 그 글(강조 없는 새 블록만) — 시험·호환용 */
export function plainNewText(raw: string): string | null {
  const nt = newBlockText(raw)
  return nt && nt.flags.every(f => f === 0) ? nt.text : null
}

/** 원문 문단 지우기 — 못 지우면 false */
export function deleteBodyPara(scan: SectionScan5, p: ScanPara5 | undefined): boolean {
  if (!p || !scan.safe || !plainBodyPara(scan, p) || scan.repl.has(p.headerIdx)) return false
  deleteParagraph(scan, p.headerIdx)
  return true
}

/**
 * 새 문단 끼우기 — 서식 조각마다 tpl 첫 글자 모양에서 서식 비트만 다른 글자 모양(book.variant). 맞는 모양을 못 구한 조각은 tpl 모양
 * 그대로 두고 그 수를 돌려준다(호출자가 부분 적용으로 알린다)
 */
export function addBodyPara(anchor: BodyAnchor, nt: NewText | string, book?: HwpCharBook): number {
  const t = typeof nt === "string" ? { text: nt, segs: [nt], flags: [0] } : nt
  const base = firstCharShape(anchor.scan, anchor.tpl)
  const baseFlags = book?.flagsOf(base)
  const runs: Array<[number, number]> = []
  let pos = 0, missed = 0
  t.segs.forEach((seg, k) => {
    const f = t.flags[k] ?? 0
    let id = base
    if (f && book && baseFlags !== undefined) {
      const v = book.variant(base, baseFlags | f)
      if (v === undefined) missed++
      else id = v
    } else if (f) missed++
    if (seg && (!runs.length || runs[runs.length - 1][1] !== id)) runs.push([pos, id])
    pos += seg.length
  })
  insertParagraph(anchor.scan, anchor.at, 0, newParagraph(anchor.scan, anchor.tpl, t.text, 0, runs))
  return missed
}
