/**
 * 옵션이 그리는 글을 원고에서 뺀다. 만든 문서를 읽은 마크다운에는 표지의 날짜와 기관명, 결재란, 두문과 결문, 보도자료 머리, 목차가
 * 보통 문단과 표로 들어 있어, 같은 서식으로 다시 만들면 그 글이 한 번 더 찍혔다.
 * 제목 앞, 제목 바로 뒤, 문서 끝에서 글이 모두 이 서식이 그릴 글로 된 블록만 뺀다. 옵션과 다른 글은 그대로 둔다.
 */

import { docFootInput } from "./gen-frame-seoul.js"
import { checklistTexts } from "./gen-frame-seoul-front.js"
import { isInternalApproval } from "./gen-docframe.js"
import { SEOUL_REPORT_PRESETS, type ResolvedGongmun } from "./gongmun.js"
import { inlinePlain, type MdBlock } from "./md-runs.js"
import { NOT_TITLE_RE } from "../shared/md-marks.js"

/** 글자와 숫자만 남긴다(기관명은 "경 제 실" 처럼 띄워 그린다). 수와 수 사이는 점 하나로 두어 "12. 1." 과 "1. 21." 을 구분한다 */
const key = (s: string): string =>
  s.normalize("NFC").replace(/(?<=\p{N})[^\p{L}\p{N}]+(?=\p{N})/gu, "\0").replace(/[^\p{L}\p{N}\0]+/gu, "").replaceAll("\0", ".")

/** 블록의 글. "2026. 12. 1." 은 마크다운에서 2026번 목록 항목("12. 1.")으로도 읽힌다 */
function textOf(b: MdBlock | undefined): string {
  if (b?.rows) return b.rows.flat().map(inlinePlain).join(" ")
  const text = b?.type === "html_table" ? (b.text ?? "").replace(/<[^<>]*>/g, " ") : inlinePlain(b?.text ?? "")
  return b?.type === "list_item" && b.ordered ? `${b.marker ?? ""} ${text}` : text
}

const values = (v: unknown): string[] => typeof v === "string" ? v.split("\n") : v && typeof v === "object" ? Object.values(v).flatMap(values) : []

/** 블록의 글이 known 의 글을 이어 쓴 것인지 보는 함수 */
function madeOf(...known: unknown[]): (b: MdBlock | undefined) => boolean {
  const keys = [...new Set(values(known).map(key))].filter(Boolean)
  return (b) => {
    const text = key(textOf(b)), reach = [true]
    for (let i = 0; i < text.length; i++) {
      if (!reach[i]) continue
      if (text[i] === ".") reach[i + 1] = true
      for (const k of keys) if (text.startsWith(k, i)) reach[i + k.length] = true
    }
    return text !== "" && !!reach[text.length]
  }
}

/**
 * 목차 제목과 바로 뒤의 항목 표(항목마다 표 하나로 읽힌다. 마지막 칸이 쪽 번호이거나 빈칸)를 뺀다. 장 제목과 쪽 번호는 새로 적는다.
 * 항목을 글로 적은 목차는 제목만 빠지지 않게 그대로 둔다
 */
function dropToc(blocks: MdBlock[], until: number): MdBlock[] {
  const at = blocks.findIndex((b, i) => i < until && key(textOf(b)) === "목차")
  let end = at + 1
  while (at >= 0 && blocks[end]?.rows?.every((r) => r.length > 1 && /^\d*$/.test(r[r.length - 1].trim()))) end++
  return end > at + 1 ? blocks.filter((_, i) => i < at || i >= end) : blocks
}

/** 표지 날짜: "2026. 10. 9.", 보고서 표지는 "2026. 10." */
const COVER_DATE = /^\d{4}\.\s*\d{1,2}\.(?:\s*\d{1,2}\.?)?$/

/** 표지의 기관명으로 볼 짧은 한 줄(그림과 기호로 시작하는 줄은 아니다) */
const orgLine = (b: MdBlock | undefined): string => {
  const text = b?.type === "paragraph" && !b.text?.includes("\n") && !NOT_TITLE_RE.test(b.text ?? "") ? inlinePlain(b.text ?? "").trim() : ""
  return [...text].length <= 40 && !/[.!?]$/.test(text) ? text : ""
}

/**
 * 날짜를 주지 않은 표지는 원고에 있는 표지의 날짜와 기관명을 쓴다(만든 날로 바뀌지 않게). 보고서 계열(front)의 표지 글은 제목 앞에,
 * 개조식과 업무보고는 제목 바로 뒤에 있다. 제목 뒤의 기관명은 인용문이나 제목 바로 앞일 때만(본문 첫 줄을 기관명으로 읽지 않게)
 */
function coverFromText(blocks: MdBlock[], h1: number, cover: NonNullable<ResolvedGongmun["cover"]>, front: boolean): void {
  const at = front ? blocks.findIndex((b, i) => i < h1 && COVER_DATE.test(textOf(b).trim())) : h1 + 1
  const date = textOf(blocks[at]).trim(), after = blocks[at + 2]?.type
  if (!COVER_DATE.test(date)) return
  cover.date = date
  const lines = front ? blocks.slice(at + 1, h1).map(orgLine) : after === "blockquote" || after === "heading" ? [orgLine(blocks[at + 1])] : []
  const named = lines[0] && !/^\(.*\)$/.test(lines[0]) ? 1 : 0, dept = front && /^\((.+)\)$/.exec(lines[named] ?? "")
  if (named) cover.org ||= lines[0]
  if (dept) cover.dept ??= dept[1]
}

export function dropRedrawn(blocks: MdBlock[], g: ResolvedGongmun): MdBlock[] {
  const { preset, docHead, docFoot, noticeHead, press, checklist } = g
  const seoul = SEOUL_REPORT_PRESETS.has(preset), ministry = preset === "ministry", gaejosik = preset === "gaejosik"
  const cover = seoul || ministry || gaejosik ? g.cover : null
  // 두문의 제목 줄("제목 산책로 정비 알림")은 다시 문서 제목으로
  if (docHead && !docHead.title && !blocks.some((b) => b.type === "heading" && (b.level ?? 1) === 1)) {
    const at = blocks.slice(0, 6).findIndex((b) => b.type === "heading" || /^제\s*목\s+\S/.test(b.text ?? ""))
    if (blocks[at]?.type === "paragraph") blocks = blocks.map((b, i) => i === at ? { type: "heading", level: 1, text: b.text!.replace(/^제\s*목\s+/, "") } : b)
  }
  const first = blocks.find((b) => b.type === "heading"), title = (first?.level ?? 1) === 1 ? first : undefined
  const h1 = () => title ? blocks.indexOf(title) : -1
  // 목차는 장(# ##)이 있을 때만 그린다
  const chapter = blocks.findIndex((b) => b.type === "heading" && b !== title && (b.level ?? 1) <= 2)
  if (g.toc && (seoul || ministry || gaejosik) && chapter >= 0) blocks = dropToc(blocks, chapter)
  if (cover?.date === null && h1() >= 0) coverFromText(blocks, h1(), cover, seoul)

  const head = madeOf(
    cover && [cover.date, cover.org, seoul ? cover.dept : ministry && cover.label],
    seoul && cover && [g.docInfo, "문서번호", "결재일자", "공개여부", "방침번호"],
    !ministry && g.approval, (seoul || gaejosik || press || preset === "official") && g.reportInfo, (seoul || gaejosik) && g.summary,
    docHead && [docHead, inlinePlain(title?.text ?? ""), "수신", "경유", "제목"], noticeHead?.no, checklist && checklistTexts(checklist),
    press && [press.release, press.distribute, press.sub, "보도자료", "보도시점", "배포"])
  const contact = press?.contact
  const foot = madeOf(
    docFoot && [docFootInput(docFoot, isInternalApproval(docHead?.to)), "수신자", "협조자", "시행", "접수", "우", "전화", "전송"],
    noticeHead?.date, noticeHead?.sender,
    contact && [contact.dept, contact.people?.length ? contact.people : [contact.manager, contact.phone], "담당 부서", "담당자", "책임자", "연락처"])

  // 제목 앞은 모두 보고, 제목 뒤는 이어진 것만 본다
  const at = h1(), kept = blocks.filter((b, i) => i >= at || !head(b))
  const from = at < 0 ? 0 : kept.indexOf(title!) + 1
  let to = from
  while (to < kept.length && head(kept[to])) to++
  kept.splice(from, to - from)
  let end = kept.length
  while (end > from && foot(kept[end - 1])) end--
  // 결문은 시행 줄까지 있을 때만: 본문 끝에 적은 담당자 표는 결문의 이름과 같아도 둔다
  return docFoot && !kept.slice(end).some((b) => key(textOf(b)).startsWith("시행")) ? kept : kept.slice(0, end)
}
