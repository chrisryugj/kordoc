/**
 * 렌더 문단 모델·표 높이 측정 — HWPX 문단을 슬롯 스트림(글자·필러·탭)과 개체 목록으로 만들고, 표 실효 높이를 잰다.
 * 그리기(svg-render)와 조판 합성(reflow)이 공유하는 순수 계층 — 그리기 코드에 의존하지 않는다.
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { noteAttrsOf, noteAutoNumOf, noteRefMark, readSectionNoteFormats } from "../hwpx/notes.js"
import { clickHereGuide } from "../hwpx/section-nodes.js"
import { toInt32, solveRowHeights, tableColumnBoundaries } from "./layout.js"
import { type RenderParaGeom } from "./head-styles.js"

export function ln(el: Element): string {
  return (el.tagName || "").replace(/^[^:]+:/, "")
}

export function elements(el: Element): Element[] {
  const out: Element[] = []
  const children = el.childNodes
  if (!children) return out
  for (let i = 0; i < children.length; i++) {
    if (children[i].nodeType === 1) out.push(children[i] as Element)
  }
  return out
}

export function num(el: Element | null, attr: string, fallback = 0): number {
  return el ? toInt32(el.getAttribute(attr) ?? undefined, fallback) : fallback
}

export function findFirst(el: Element, name: string, depth = 0): Element | null {
  if (depth > 64) return null
  for (const ch of elements(el)) {
    if (ln(ch) === name) return ch
    const found = findFirst(ch, name, depth + 1)
    if (found) return found
  }
  return null
}

export interface Seg { textpos: number; vertpos: number; horzpos: number; horzsize: number; textheight: number; baseline: number; spacing?: number }

/** tab: 탭 컨트롤 첫 슬롯(나머지 7슬롯은 필러) — 폭은 줄 조판 때 탭 정지점으로 정한다. tabW: 저장된 hp:tab width.
 * nb: 묶음 빈칸(hp:nbSpace) — 그리기는 공백, 줄바꿈은 끊지 않는 빈칸(U+00A0). br: 강제 줄바꿈(hp:lineBreak) — 폭 0, 뒤 글은 새 줄.
 * ctrlText: 컨트롤이 그리는 글(주석 머리 번호 "1)" 등 hp:autoNum, 각주·미주 본문 참조 번호) — 줄 채우기에서 그 글의 폭을 차지한다.
 * ruby: 덧말(hp:dutmal). ctrlText 는 그 본말이다.
 * ctrlTail: 미주 머리 번호(hp:autoNum ENDNOTE) 끝의 뒤 장식 문자(suffixChar) 길이. 한글 2024 는 줄을 나눌 때 그 몫을 재지 않는다(reflow-para).
 * ctrlSup: 그 글을 위첨자 크기로 잰다(각주·미주 본문 참조 번호). pageNo: 그 글이 쪽 번호다. fieldEnd: 필드 끝 컨트롤 — 넘친 줄에도 그 줄 끝에 붙는다.
 * tabRight: 오른쪽 탭(hp:tab type 2) — 그 뒤 글은 탭 자리에 맞춰 놓인다. tabFill: 탭 채움 종류(leader 값 그대로, 없음은 두지 않는다).
 * shy: 소프트 하이픈(hp:hypen). 줄 가운데선 폭·글 없고, 그 자리에서 줄을 나누면 줄 끝에 "-" 를 그린다. field: 필드 머리·끝 요소(hp:fieldBegin·fieldEnd) */
export interface ParaChar { ch: string; prId: string | null; tab?: boolean; tabW?: number; tabRight?: boolean; tabFill?: string; nb?: boolean; ctrl?: boolean; br?: boolean; ctrlText?: string; ctrlTail?: number; ctrlSup?: boolean; pageNo?: boolean; fieldEnd?: boolean; field?: Element; note?: Element; compose?: Element; ruby?: Element; shy?: boolean }

/** 렌더 대상 개체 태그 — 이 외(도형류)는 경고 후 생략 */
/** 양식 컨트롤 — 글자처럼 취급하면 그 크기로 줄을 차지한다(한컴 저장본: 체크 상자 높이 1984 줄 = 1984, 기준선 85%) */
export const FORM_TAGS = new Set(["checkBtn", "radioBtn", "btn", "comboBox", "listBox", "edit", "scrollBar"])
export const OBJ_TAGS = new Set(["tbl", "pic", "container", "equation", "rect", "ellipse", "polygon", "curv", "curve", "line", "connectLine", "arc", "ole", "chart", "textart", ...FORM_TAGS])

/** omL/omR: 글자처럼 취급하는 개체(TAC)의 outMargin 좌/우(HWPUNIT) — 한글은 TAC 개체를 "outMargin 포함
 * 폭의 문자"로 배치한다: 가로 전진폭 = om좌 + 개체 폭 + om우, 개체 자체는 pen + om좌
 * (rhwp #3396 동종. 수식도 같다 — 한컴 저장 lineseg: 수식 outMargin 좌우 56 을 넣으면 두 줄 이상 문단 줄 시작 일치 +184). */
export interface ParaObj { el: Element; tag: string; index: number; inline: boolean; width: number; height: number; omL: number; omR: number }

/** runs: run 마다 시작 슬롯과 글자 모양 — 글 없는 run(문단 끝 빈 hp:t 등)도 그 자리 줄의 높이에 든다 */
export interface ParaModel { chars: ParaChar[]; segs: Seg[]; objs: ParaObj[]; paraPrId: string | null; runs: { at: number; prId: string | null }[] }

/** hp:t 안에서 1슬롯을 차지하는 문자형 컨트롤 (HWP5 문자 스트림 모델) —
 * 탭(0x09)은 char가 아니라 inline 컨트롤 = 8슬롯(16바이트)이라 여기 넣으면 안 된다
 * (record.ts 0x09 처리의 i+=14와 같은 모델. 1슬롯로 세면 탭당 7슬롯씩 줄 경계가 밀린다) */
export const CHAR_CTRL_1SLOT = new Set(["lineBreak", "hyphen", "hypen", "nbSpace", "fwSpace"])

/** 쪽 번호 필드(autoNum PAGE) → 지금 그리는 쪽의 번호 글. 머리말·꼬리말·바탕쪽을 그리기 전에 쪽마다 다시 적는다(svg-section) */
export const pageFieldText = new WeakMap<Element, string>()

const noteFmtCache = new WeakMap<object, ReturnType<typeof readSectionNoteFormats>>()
/** 문단이 속한 구역의 각주·미주 번호 모양(secPr) — 구역 루트별로 한 번 읽는다 */
function sectionNoteFormats(p: Element): ReturnType<typeof readSectionNoteFormats> {
  const root = p.ownerDocument?.documentElement as unknown as Element | null
  if (!root) return {}
  let f = noteFmtCache.get(root)
  if (!f) { f = readSectionNoteFormats(root); noteFmtCache.set(root, f) }
  return f
}

/** lineseg textpos 정합용 0폭 필러 슬롯 — 컨트롤이 차지하는 문자 위치를 채운다 */
export function pushFillers(chars: ParaChar[], n: number, prId: string | null): void {
  for (let i = 0; i < n; i++) chars.push({ ch: "", prId })
}

/**
 * hp:t 내용을 슬롯 스트림으로 변환 — lineseg textpos 는 HWP5 문자 스트림 기준이라
 * 텍스트 1문자=1슬롯(서로게이트 쌍은 2), tab 등 문자형 컨트롤도 1슬롯을 차지한다.
 * markpen 등 래퍼 요소는 슬롯 없이 내용만 재귀한다.
 * (탭 폭은 planLines 가 탭 정지점 — 내어쓰기용 자동 탭·기본 40pt 간격 — 으로 정한다)
 * 한컴 저장본은 변경 추적 삭제 표지(deleteBegin/End)를 hp:t 안에 둔다 — 슬롯 없이 del.deleted 만 바꾸고, 삭제 구간 글자는 빈 슬롯
 * (파서 section-walker 와 같은 최종본). 종전엔 hp:t 안 표지를 못 읽어 지운 글을 그렸다
 */
export function pushTextSlots(t: Element, chars: ParaChar[], prId: string | null, depth: number, del: { deleted: number } = { deleted: 0 }): void {
  if (depth > 32) return
  const kids = t.childNodes
  if (!kids) return
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i]
    if (c.nodeType === 3 || c.nodeType === 4) {  // CDATA(4) 포함 — 누락 시 해당 런이 렌더에서 사라진다
      for (const cp of c.textContent ?? "") {
        chars.push({ ch: del.deleted ? "" : cp, prId })
        if (cp.length === 2) chars.push({ ch: "", prId }) // UTF-16 두 번째 유닛 슬롯
      }
    } else if (c.nodeType === 1) {
      const el = c as Element
      const tag = ln(el)
      if (tag === "deleteBegin" || tag === "deleteEnd") {
        del.deleted = deletionDelta(el, del.deleted)
      } else if (tag === "tab") {
        // inline 컨트롤 8슬롯 — 첫 슬롯에 탭 표지(폭은 planLines 가 탭 정지점으로), 나머지는 필러
        if (del.deleted) pushFillers(chars, 8, prId)
        else {
          const width = num(el, "width", -1), fill = el.getAttribute("leader") ?? ""
          chars.push({ ch: "", prId, tab: true, ...(width >= 0 ? { tabW: width } : {}), ...(el.getAttribute("type") === "2" ? { tabRight: true } : {}), ...(/^(?:|0|NONE)$/i.test(fill) ? {} : { tabFill: fill }) })
          pushFillers(chars, 7, prId)
        }
      } else if (tag === "titleMark") {
        // 제목 차례 표시도 inline 컨트롤 8슬롯(HWP5 0x08) — 폭 없음. 0슬롯으로 세면 그 문단 줄 경계가 8씩 밀린다
        pushFillers(chars, 8, prId)
      } else if (CHAR_CTRL_1SLOT.has(tag)) {
        chars.push(del.deleted ? { ch: "", prId } : tag === "nbSpace" ? { ch: " ", prId, nb: true } : tag === "lineBreak" ? { ch: "", prId, br: true }
          : tag === "hypen" || tag === "hyphen" ? { ch: "", prId, shy: true } : { ch: tag === "fwSpace" ? "\u2005" : "", prId })
      } else {
        pushTextSlots(el, chars, prId, depth + 1, del)
      }
    }
  }
}

// Each section/subList is a separate text story. Keep deletion ranges across its
// paragraphs without removing DOM nodes: cached lineseg.textpos still counts them.
const deletedStarts = new WeakMap<Element, number>()
const deletedControls = new WeakMap<Element, boolean>()
export function isDeletedControl(el: Element): boolean { return deletedControls.get(el) === true }
function deletionDelta(ctrl: Element, depth: number, xmlDepth = 0): number {
  if (xmlDepth > 64) return depth
  if (ln(ctrl) === "deleteBegin") return depth + 1
  if (ln(ctrl) === "deleteEnd") return Math.max(0, depth - 1)
  if (ln(ctrl) === "ctrl") for (const ch of elements(ctrl)) depth = deletionDelta(ch, depth, xmlDepth + 1)
  return depth
}
/** 앞 문단으로 옮긴 문단의 첫 run. 지운 문단 끝이 그 앞에서 글자 자리 하나를 차지한다 */
const joinedRuns = new WeakSet<Element>()
/**
 * 변경 추적으로 문단 끝이 지워져 앞 문단에 합쳐진 문단(merged="1")의 내용을 앞 문단으로 옮긴다. 한컴은 이 문단들을 따로 놓지 않고, 줄은 앞 문단에
 * 저장한다: 지운 문단 끝마다 한 자리를 친 textpos 다(rhwp issue9026 press_release_orphan_hidden_end 표 8 + 지운 표 8 + 지운 글 111 + 문단 끝 32 = 둘째 줄 159,
 * press_release_repeated_hidden_end 는 앞 문단이 비었는데 줄이 0·44 둘). 종전에는 줄 없는 빈 문단 32개로 보고 구역을 다시 조판해 빈 쪽이 생겼다(한컴 PDF 8쪽이 11쪽)
 */
function joinMergedParas(root: Element): void {
  let host: Element | null = null
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    if (!host || p.getAttribute("merged") !== "1") { host = p; continue }
    const lines = findChildByLocalName(host, "linesegarray"), body = elements(p).filter(e => ln(e) !== "linesegarray"), first = body.find(e => ln(e) === "run")
    if (first) joinedRuns.add(first)
    for (const e of body) host.insertBefore(e, lines)
    root.removeChild(p)
  }
}
export function prepareDeletedRanges(root: Element, depth = 0): void {
  if (depth > 64) return
  let deleted = 0
  const gone: Element[] = []
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    deletedStarts.set(p, deleted)
    const scan = (el: Element, xmlDepth: number): void => {
      if (xmlDepth > 64) return
      if (ln(el) === "ctrl" || ln(el) === "t") for (const ch of elements(el)) scan(ch, xmlDepth + 1)
      else {
        if (ln(el) === "deleteBegin" || ln(el) === "deleteEnd") deleted = deletionDelta(el, deleted)
        deletedControls.set(el, deleted > 0)
        if (deleted > 0 && OBJ_TAGS.has(ln(el))) gone.push(el)
      }
    }
    for (const ch of elements(p)) {
      if (ln(ch) === "run") for (const el of elements(ch)) scan(el, depth + 2)
      else if (ln(ch) === "deleteBegin" || ln(ch) === "deleteEnd") scan(ch, depth + 1)
    }
  }
  // 지운 개체는 여덟 자리만 남긴 빈 컨트롤로 바꾼다. 문단의 개체를 XML 에서 바로 읽는 판정이 지운 표를 앞 개체로 보지 않게(rhwp issue9026
  // press_release_orphan_hidden_end 한컴 2020 PDF 6·7쪽: 지운 표 뒤 54행 표가 6쪽 남은 자리부터. 앞 표 아래 쌓인 표로 보아 7쪽 맨 위로 보냈다)
  for (const el of gone) {
    const blank = el.ownerDocument.createElement("hp:ctrl") as unknown as Element
    deletedControls.set(blank, true)
    el.parentNode!.insertBefore(blank, el)
    el.parentNode!.removeChild(el)
  }
  joinMergedParas(root)
  // Nested table cells, headers, and shape text have independent deletion state.
  function nested(el: Element, depth: number): void {
    if (depth > 64) return
    for (const ch of elements(el)) {
      if (ln(ch) === "subList") prepareDeletedRanges(ch, depth + 1)
      else nested(ch, depth + 1)
    }
  }
  nested(root, depth)
}

export function buildPara(p: Element, onControl?: (el: Element, index: number) => void): ParaModel {
  const chars: ParaChar[] = []
  const objs: ParaObj[] = []
  let segs: Seg[] = []
  const runs: ParaModel["runs"] = []
  let deleted = deletedStarts.get(p) ?? 0
  let secSlots = 0
  for (const runEl of elements(p)) {
    const tag = ln(runEl)
    if (tag === "run") {
      const prId = runEl.getAttribute("charPrIDRef")
      if (joinedRuns.has(runEl)) pushFillers(chars, 1, prId)
      runs.push({ at: chars.length, prId })
      for (const ch of elements(runEl)) {
        const cn = ln(ch)
        if (cn !== "t") onControl?.(ch, chars.length)
        if (cn === "t") {
          const del = { deleted }
          pushTextSlots(ch, chars, prId, 0, del)
          deleted = del.deleted
        } else if (OBJ_TAGS.has(cn)) {
          const sz = findChildByLocalName(ch, "sz")
          const pos = findChildByLocalName(ch, "pos")
          // 그리기 도형은 hp:sz가 없다 — curSz(>0) → orgSz 폴백
          // 돌리지 않은 글상자(drawText 를 품은 도형)는 지금 크기 curSz 가 실크기 — sz 가 낡아 다를 때 한컴 줄 높이는 curSz 를 따른다
          // (한컴 저장본: 글자처럼 취급한 글상자 186개 전부 줄 높이 ≈ curSz, sz 를 따른 줄 0 — 그림·다각형은 sz).
          // 돌린 도형의 sz 는 돌린 뒤 외접 크기라 sz 를 따른다(270° 글상자: sz 14585×2760·curSz 2760×14585, 줄 2760)
          const cur = findChildByLocalName(ch, "curSz")
          const rot = num(findChildByLocalName(ch, "rotationInfo"), "angle") % 360
          // curSz 는 쪽마다 따로 본다 — 0 인 쪽만 sz 로(한컴 저장본: curSz 0×4066·sz 10100×2400 인 세로로 늘린 글상자 줄 높이 4066,
          // curSz 7813×0 은 sz 높이 2400. 둘 다 있어야 curSz 를 써 4066 을 2400 으로 재 편람 질의 표가 한 쪽 일찍 끝났다)
          const box = !!findChildByLocalName(ch, "drawText") && !rot
          const curOk = (v: number): boolean => box && v > 0 && v < 2 ** 31
          const w = curOk(num(cur, "width")) ? num(cur, "width") : num(sz, "width") || num(cur, "width") || num(findChildByLocalName(ch, "orgSz"), "width")
          const h = curOk(num(cur, "height")) ? num(cur, "height") : num(sz, "height") || num(cur, "height") || num(findChildByLocalName(ch, "orgSz"), "height")
          const inline = pos?.getAttribute("treatAsChar") === "1"
          // 글자처럼 취급하는 개체는 outMargin 좌/우를 가로 배선 (ParaObj.omL 주석 — rhwp #3396 동종)
          const om = inline ? findChildByLocalName(ch, "outMargin") : null
          if (!deleted) objs.push({
            el: ch, tag: cn, index: chars.length,
            inline,
            width: w, height: h,
            omL: num(om, "left"), omR: num(om, "right"),
          })
          // 확장 컨트롤(GSO 등)은 문자 스트림에서 8슬롯 — 실측: 데모 코퍼스 1,132개
          // 멀티라인 문단에서 textpos 가 8슬롯 블록 중간에 걸린 경계 0건
          pushFillers(chars, 8, prId)
          // 떠 있는 개체(treatAsChar 0)도 폭 0 의 줄 내용 — 넘친 줄 뒤에 오면 다음 줄로 간다(인라인 개체는 reflow 가 폭을 준다)
          if (!inline) chars[chars.length - 8].ctrl = true
        } else {
          if (cn === "ctrl" || cn === "deleteBegin" || cn === "deleteEnd") deleted = deletionDelta(ch, deleted)
          // secPr·ctrl(구역/단 정의)·필드 등 나머지 run 자식도 확장/인라인 컨트롤 8슬롯
          pushFillers(chars, 8, prId)
          // 구역·단 정의가 아닌 컨트롤(쪽 번호·필드 등)은 폭 0 이어도 줄의 내용이다 — 한컴은 그 뒤에서 넘치는 개체를 다음 줄로 보낸다
          if (cn === "secPr" || (cn === "ctrl" && findChildByLocalName(ch, "colPr"))) secSlots += 8
          else {
            const slot = chars[chars.length - 8]
            slot.ctrl = true
            const an = cn === "ctrl" ? findChildByLocalName(ch, "autoNum") : null
            // 각주·미주 본문 참조 번호("1)", "문9）")는 위첨자 크기로 그 글 폭을 차지한다 — 구역 번호 모양의 supscript 값과 무관
            // (한컴 저장 lineseg: 위첨자로 재면 두 줄 이상 문단 줄 시작 일치 +201, 본래 크기면 +173)
            const note = cn === "ctrl" ? findChildByLocalName(ch, "footNote") ?? findChildByLocalName(ch, "endNote") : null
            const t = an ? pageFieldText.get(an) ?? noteAutoNumOf(an) : note ? noteRefMark(noteAttrsOf(note), sectionNoteFormats(p)[ln(note) === "endNote" ? "endnote" : "footnote"]) : ""
            if (t) slot.ctrlText = t
            const tail = an && t && an.getAttribute("numType") === "ENDNOTE" ? findChildByLocalName(an, "autoNumFormat")?.getAttribute("suffixChar") : ""
            if (tail && t.endsWith(tail)) slot.ctrlTail = tail.length
            if (an && pageFieldText.has(an)) slot.pageNo = true
            if (note) { slot.ctrlSup = true; slot.note = note }
            const fe = cn === "ctrl" ? findChildByLocalName(ch, "fieldEnd") : null, field = fe ?? (cn === "ctrl" ? findChildByLocalName(ch, "fieldBegin") : null)
            if (fe) slot.fieldEnd = true
            if (field) slot.field = field
            // 글자 겹치기(hp:compose)는 겹친 글자 수와 상관없이 한 글자 칸(1em) 폭을 차지한다. 폭은 한글 한 글자로 잰다: 전각 빈칸은 휴먼명조·돋움·
            // HY헤드라인M 에서 반각이라 뒤 글이 겹친 글자를 덮었다(한컴 PDF: licbyl 17703131 ⑯ 9.72pt = 10pt 97%, issue9228 20쪽 ⑮ 15.0pt)
            // (한컴 저장본: 겹치기 문서 16개 두 줄 이상 문단 +14. 폭 0 이면 그 문단 첫 줄에 글자가 더 들어갔다)
            const composed = cn === "compose" ? ch.getAttribute("composeText") : ""
            // 전각 빈칸만 겹친 것은 그 빈칸 폭 그대로다(한컴 PDF: 행정업무운영 편람 59쪽)
            if (composed) { slot.ctrlText = composed.trim() ? "가" : "\u3000"; slot.compose = ch }
            const main = cn === "dutmal" && !deleted ? findChildByLocalName(ch, "mainText")?.textContent : ""
            if (main) { slot.ctrlText = main; slot.ruby = ch }
          }
        }
      }
    } else if (tag === "deleteBegin" || tag === "deleteEnd") {
      // These compatibility markers live outside the run's character stream.
      deleted = deletionDelta(runEl, deleted)
    } else if (tag === "linesegarray") {
      // 미주·각주 머리 줄은 baseline 0 으로 저장되곤 한다(한컴 저장본 639줄, 전부 주석 안) — 한컴 PDF 는 보통 기준선(높이 85%)에 그린다
      segs = elements(runEl).filter(s => ln(s) === "lineseg").map(s => {
        const th = num(s, "textheight", num(s, "vertsize", 1000)), bl = num(s, "baseline", 850)
        return { textpos: num(s, "textpos"), vertpos: num(s, "vertpos"), horzpos: num(s, "horzpos"), horzsize: num(s, "horzsize"), textheight: th, baseline: bl === 0 && th > 0 ? Math.round(th * 0.85) : bl, spacing: num(s, "spacing") }
      })
    }
  }
  // 구역·단 정의를 빼고 센 줄 시작 — 둘째 줄부터가 첫 글·개체 앞(구역·단 정의 칸 안)에 떨어지면 그 칸을 더해 읽는다
  // (한컴 PDF: 구역 첫 문단의 글자처럼 취급한 서식 표 둘 — 둘째 줄 textpos 8 = 둘째 표, 1쪽 앞면·2쪽 뒷면)
  if (secSlots > 0 && segs.length > 1) {
    let lead = 0
    while (lead < chars.length && chars[lead].ch === "" && !chars[lead].ctrl && !objs.some(o => o.index === lead)) lead++
    if (segs.slice(1).some(s => s.textpos < lead)) segs = segs.map((s, k) => k > 0 ? { ...s, textpos: s.textpos + secSlots } : s)
  }
  return { chars, segs, objs, paraPrId: p.getAttribute("paraPrIDRef"), runs }
}

/**
 * 값을 안 채운 누름틀의 안내문을 그릴 글에서 뺀다(폭도 0). 한컴은 안내문을 본문 글로 저장해 두고 화면에만 보이며 인쇄에서는 없는 글로 친다
 * (한컴 PDF 짝 24문서의 안내문 필드 모두. rhwp issue1893_clickhere_field_roundtrip 의 "제 [0000-000000] 호" 가 "제  호"). 판정은 파서와 같다:
 * 고친 적 없고(clickHereGuide) 값 자리 글이 안내문 그대로인 필드. 끝은 제 시작(beginIDRef)과, 짝이 없으면 마지막에 연 필드와 짝짓는다.
 * 함께 열린 필드는 64개까지만 본다(겹친 필드마다 안쪽 글을 다시 읽어 필드 수의 제곱이 된다). 뺀 안내문이 있으면 참
 */
export function dropFieldGuides(m: ParaModel): boolean {
  const open: { id: string | null; guide?: string; at: number }[] = [], hidden: [number, number][] = []
  for (let i = 0; i < m.chars.length; i++) {
    const el = m.chars[i].field
    if (!el) continue
    if (ln(el) === "fieldBegin") {
      if (open.length >= 64) open.shift()
      open.push({ id: el.getAttribute("id"), guide: clickHereGuide(el), at: i + 1 })
      continue
    }
    const own = open.map(o => o.id).lastIndexOf(el.getAttribute("beginIDRef")), f = open.splice(own < 0 ? open.length - 1 : own, 1)[0]
    if (f?.guide === undefined) continue
    let text = ""
    for (let k = f.at; k < i; k++) text += m.chars[k].br ? "\n" : m.chars[k].tab ? "\t" : m.chars[k].ch
    if (text === f.guide || text.trimEnd() === f.guide) hidden.push([f.at, i])
  }
  for (const [from, to] of hidden) for (let k = from; k < to; k++) m.chars[k].ch = ""
  return hidden.length > 0
}

/**
 * 표·그림 캡션(hp:caption) — 위·아래 캡션은 개체 높이에 캡션 글 높이(마지막 줄 아래 끝, 줄 간격 몫 제외) + 간격(gap)을 더한다
 * (한컴 저장 lineseg 실측: 캡션 한 줄 1200 + gap 850 = 표 줄이 2050 높다). 왼쪽·오른쪽 캡션은 높이를 더하지 않는다
 */
export function captionOf(el: Element): { side: string; h: number; gap: number; width: number; sub: Element } | null {
  const cap = findChildByLocalName(el, "caption")
  const sub = cap ? findChildByLocalName(cap, "subList") : null
  if (!cap || !sub) return null
  let h = 0
  for (const p of elements(sub)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    if (lsa) for (const sg of elements(lsa)) if (ln(sg) === "lineseg") h = Math.max(h, num(sg, "vertpos") + num(sg, "vertsize"))
  }
  const side = cap.getAttribute("side") ?? "BOTTOM"
  return { side, h, gap: num(cap, "gap"), width: num(cap, side === "LEFT" || side === "RIGHT" ? "width" : "lastWidth") || num(cap, "width"), sub }
}

/** 위·아래 캡션이 개체 높이에 더하는 몫 */
export function captionExtra(el: Element): number {
  const c = captionOf(el)
  return c && (c.side === "TOP" || c.side === "BOTTOM") ? c.h + c.gap : 0
}

/** 어울림 개체 옆에 뒤 글이 들 틈의 최소 폭(HWPUNIT). 다시 짜기(줄 흘리기·나눔 표 틈 잇기)와 쪽 나눔이 같은 값으로 판정한다
 *  (한컴 저장본: 옆 틈 502~1197 인 쪽을 넘는 표의 앵커 줄은 폭 0, 1703 부터 틈에 줄) */
export const SIDE_GAP_MIN = 1440

const originMemo = new WeakMap<object, [number, number, number]>()
/** 본문 영역의 용지 위 원점 [왼쪽, 위]과 용지 폭: 왼쪽 여백 + 제본(LEFT), 위 여백 + 머리말 (+ 제본 TOP_BOTTOM) */
export function paperOrigin(p: Element): [number, number, number] {
  const d = p.ownerDocument as unknown as object
  const hit = originMemo.get(d)
  if (hit) return hit
  const pagePr = (p.ownerDocument?.getElementsByTagName("hp:pagePr")[0] ?? null) as unknown as Element | null
  const mg = pagePr ? findChildByLocalName(pagePr, "margin") : null
  const tb = pagePr?.getAttribute("gutterType") === "TOP_BOTTOM", gut = num(mg, "gutter")
  const o: [number, number, number] = [num(mg, "left", 8504) + (tb ? 0 : gut), num(mg, "top", 5668) + num(mg, "header") + (tb ? gut : 0), num(pagePr, "width", 59528)]
  originMemo.set(d, o)
  return o
}

/** 머리말·꼬리말 목록의 문단에 앵커한 개체인가. 그 안에서 용지 기준(PAPER)은 용지가 아니라 머리말·꼬리말 영역이다 */
function inRunningStory(el: Element): boolean {
  let list = el.parentNode
  while (list && ln(list as Element) !== "subList") list = list.parentNode
  return !!list?.parentNode && /^(header|footer)$/.test(ln(list.parentNode as Element))
}

/**
 * 문단에 앵커한 떠 있는 개체가 흐름(폭 areaW)에서 차지하는 가로 영역 [왼쪽, 오른쪽]. 바깥 여백까지, 흐름 좌표.
 * 개체 자리 = 오프셋 + 바깥 왼쪽(오른쪽 정렬은 − 바깥 오른쪽, 한컴 PDF 실측). 문단 기준(horzRelTo PARA)은 문단 왼쪽 여백과 문단 폭
 * (다시 짜기의 줄 폭과 같은 셈: 영역 폭을 4 단위로 내리고 문단 여백을 빼되 1440 보다 좁히지 않는다)에서 잰다.
 * 용지 기준(PAPER)은 용지 왼쪽(본문 원점에서 왼쪽 여백·제본만큼 앞)과 용지 폭에서 잰다: 그리기와 용지 기준 세로 배치 갈래(reflow)와 같은 셈.
 * 종전엔 본문 왼쪽에서 재어 왼 여백 자리에 둔 본문 폭 표를 왼쪽에 여백만큼 틈이 있는 표로 보고 뒤 문단을 표 자리에 흘렸다
 */
export function floatSpanX(el: Element, width: number, areaW: number, g?: { marginLeft: number; marginRight: number }): [number, number] {
  const pos = findChildByLocalName(el, "pos"), om = findChildByLocalName(el, "outMargin")
  const hRel = pos?.getAttribute("horzRelTo") ?? "COLUMN", hAlign = pos?.getAttribute("horzAlign") ?? "LEFT"
  const marginL = g?.marginLeft ?? 0, avail = Math.max(1440, Math.floor(areaW / 4) * 4 - marginL - (g?.marginRight ?? 0))
  const paper = hRel !== "PAPER" ? null : inRunningStory(el) ? [0, 0, areaW] : paperOrigin(el)
  const ho = num(pos, "horzOffset"), base = paper ? -paper[0] : hRel === "PARA" ? marginL : 0, span = paper ? paper[2] : hRel === "PARA" ? avail : areaW
  const x0 = base + (hAlign === "RIGHT" ? span - ho - width : hAlign === "CENTER" ? (span - width) / 2 + ho : ho)
  const omL = num(om, "left"), omR = num(om, "right")
  const xs = hAlign === "RIGHT" ? x0 - omR : hAlign === "CENTER" ? x0 : x0 + omL
  return [xs - omL, xs + width + omR]
}

/** 영역 옆에 남는 틈: 왼쪽·오른쪽 중 넓은 쪽. 줄은 개체를 건너 잇지 못해 두 틈을 더하지 않는다 */
export function sideGap(span: [number, number], areaW: number): number {
  return Math.max(span[0], areaW - span[1])
}

/** 한컴 기본 탭 간격 40pt (실결재 secPr tabStopVal 4000) */
export const DEFAULT_TAB_HU = 4000

/**
 * 탭 전진폭 — x 는 문단 왼쪽 여백 기준. 첫 줄은 내어쓰기용 자동 탭(autoTabLeft)이면 내어쓰기 위치가
 * 정지점(법제처 서식 "(a)⇥" 실측: 부호폭 + 탭폭 = 내어쓰기). 그 밖엔 저장된 폭(한컴이 조판 때 잰 값 —
 * 문서 고유 탭 정의를 대신한다 — 명시적 0폭도 보존), 없으면 기본 간격 배수.
 */
export function tabAdvance(x: number, firstLine: boolean, geom: RenderParaGeom | undefined, saved?: number): number {
  const hang = geom && geom.marginIntent < 0 ? -geom.marginIntent : 0
  if (firstLine && geom?.autoTabLeft && hang > 0 && x < hang - 0.5) return hang - x
  if (saved != null && saved >= 0) return saved
  return (Math.floor(x / DEFAULT_TAB_HU) + 1) * DEFAULT_TAB_HU - x
}

export interface CellModel {
  el: Element
  ca: number; ra: number; cs: number; rs: number
  w: number; h: number
  bfId: string | null
  sub: Element | null
  marginL: number; marginR: number; marginT: number; marginB: number
}

/**
 * 셀/표 측정 메모 — drawTable(rowH·yoff)과 cellContentExtent↔measureTableHeight 상호재귀가
 * 중첩 단계마다 하위 표를 재측정해 지수적으로 불어나는 것을 캡. 렌더 1회 안에서만 공유
 * (reflow의 DOM 변형은 드로잉 시작 전에 끝나므로 캐시가 stale해지지 않는다).
 */
export interface ExtentMemo {
  cell: WeakMap<Element, number>
  table: WeakMap<Element, number>
  /** 문단 기하(id별) — 있으면 떠 있는 개체를 문단 위 간격 앞(문단 영역 위)에 놓는다 */
  paraGeom?: Map<string, RenderParaGeom>
}

/** 칸 문단에 제 글이 있나(그림 캡션, 칸 안 표·글상자의 글은 치지 않는다) */
export function cellHasText(c: CellModel): boolean {
  return !!c.sub && elements(c.sub).some(p => ln(p) === "p" && elements(p).some(run => ln(run) === "run" && elements(run).some(t => ln(t) === "t" && (t.textContent ?? "").trim() !== "")))
}

/**
 * 단 정의(colPr) → 단 수·단 폭·단 사이 간격(HWPUNIT). 너비가 같은 단은 (본문 폭 − 간격 × (단 수 − 1)) ÷ 단 수다.
 * 너비를 따로 적은 단(sameSz="0")은 colSz 마다 폭과 간격이 있고 sameGap 은 0 이다. 그 값은 본문 폭을 32768 로 나눈 몫이다(HWP 5.0 단 정의의
 * WORD 배열. rhwp issue8352 editable-import-ir-edited: 15685·1397 + 15686·0 = 32768, 본문 66545 에서 둘째 단이 34690 = 한컴 PDF 의 오른쪽 단 자리).
 * 합이 32768 이 아니면 HWPUNIT 로 읽는다. w·gap 은 첫 단의 폭·간격이고, 너비를 따로 적은 단은 단마다 왼쪽 자리(xs)와 폭(ws)을 함께 낸다:
 * 셋째 단부터는 앞 단들의 폭과 간격을 차례로 더한 자리다(첫 단 걸음을 곱하면 좁은 첫 단 뒤의 셋째 단이 둘째 단에 겹친다)
 */
export interface ColumnGeom { n: number; w: number; gap: number; xs?: number[]; ws?: number[] }
/** c 번째 단의 왼쪽 자리(본문 왼쪽에서) */
export const columnLeft = (g: { w: number; gap: number; xs?: number[] }, c: number): number => g.xs ? g.xs[Math.max(0, Math.min(c, g.xs.length - 1))] : c * (g.w + g.gap)
/** c 번째 단의 폭 */
export const columnWidth = (g: { w: number; ws?: number[] }, c: number): number => g.ws ? g.ws[Math.max(0, Math.min(c, g.ws.length - 1))] : g.w
/** 본문 왼쪽에서 잰 자리 x 가 든 단. 단 걸음은 소수이고 저장된 줄 자리는 정수라 1 을 더해 견준다 */
export function columnAt(g: { w: number; gap: number; xs?: number[] }, x: number): number {
  if (!g.xs) return Math.max(0, Math.floor((x + 1) / (g.w + g.gap)))
  let c = 0
  while (c + 1 < g.xs.length && x + 1 >= g.xs[c + 1]) c++
  return c
}
export function columnGeom(colPr: Element | null, bodyW: number): ColumnGeom {
  const n = Math.max(1, num(colPr, "colCount", 1))
  if (n === 1 || !colPr) return { n, w: bodyW, gap: 0 }
  const sizes = colPr.getAttribute("sameSz") === "0" ? elements(colPr).filter(e => ln(e) === "colSz") : []
  if (sizes.length === n && num(sizes[0], "width") > 0) {
    const total = sizes.reduce((s, e) => s + num(e, "width") + num(e, "gap"), 0)
    const unit = Math.abs(total - 32768) <= n ? bodyW / 32768 : 1
    const ws = sizes.map(e => num(e, "width") * unit), xs: number[] = []
    sizes.reduce((x, e, i) => { xs.push(x); return x + ws[i] + num(e, "gap") * unit }, 0)
    return { n, w: ws[0], gap: num(sizes[0], "gap") * unit, xs, ws }
  }
  const gap = num(colPr, "sameGap", 0)
  return { n, w: (bodyW - gap * (n - 1)) / n, gap }
}

/** 칸 안 다단(subList 첫 문단의 colPr colCount ≥ 2) — 단 수·간격. 다단 칸은 줄 vertpos 가 되돌아가면 다음 단이다(쪽 나눔이 아니다) */
export function cellColumns(sub: Element | null): { n: number; gap: number } | null {
  const p0 = sub ? elements(sub).find(q => ln(q) === "p") : undefined
  const cp = p0 ? findFirst(p0, "colPr") : null
  const n = cp ? Number(cp.getAttribute("colCount")) || 1 : 1
  return n > 1 ? { n, gap: num(cp, "sameGap") } : null
}

/** 칸의 앞 줄: 저장 위(vertpos)·왼쪽(horzpos)·오른쪽 끝, 저장 좌표로 줄이 끝나는 자리(높이 + 간격) */
export interface PrevCellLine { v: number; h: number; right: number; end: number }
export const noCellLine: PrevCellLine = { v: Number.NEGATIVE_INFINITY, h: 0, right: 0, end: 0 }

/**
 * 칸 줄이 앞 줄에서 되돌아갔나(다음 쪽에 이어진 줄). vertpos 가 줄었거나, 자리를 차지한 앞 줄과 같은 vertpos 에 다시 놓였다: 첫 줄(vertpos 0)만 앞 쪽에
 * 남긴 칸은 다음 줄도 0 이다. 앞 줄이 그 자리에서 끝났으면(간격 음수로 겹친 빈 문단) 아니다. 같은 vertpos 에서 앞 줄보다 오른쪽이면 어울림 개체 양옆의 줄 조각이지만,
 * 문단 첫 줄(first)이 앞 줄 가로 범위 안에서 시작하면 나란히 놓일 수 없어 이어진 줄이다. 본문 쪽 판정과 같다(rhwp task2287 교육과정 지도 한컴 2022 PDF 37·38쪽:
 * 왼쪽 여백 없는 첫 문단이 0, 들여 쓴 둘째 문단도 0. 같은 쪽 줄로 읽어 두 줄을 한자리에 겹쳐 그렸다)
 */
export function cellLineBack(v: number, h: number, first: boolean, prev: PrevCellLine): boolean {
  return v < prev.v || (v === prev.v && (h <= prev.h || (first && h < prev.right)) && prev.end > v)
}

/**
 * 셀 콘텐츠 세로 범위: 줄(vp+th) + 인라인 개체(중첩표·treatAsChar) + PARA 앵커 개체(anchor+h) 최대값.
 * ownCut: 쪽 바닥에서 제 행이 갈리는 안쪽 표(나눔 CELL·TABLE)는 뺀다. 이때 memo 는 주지 않는다
 */
export function cellContentExtent(cell: CellModel, memo?: ExtentMemo, ownCut = false): number {
  if (!cell.sub) return 0
  const hit = memo?.cell.get(cell.el)
  if (hit !== undefined) return hit
  const cols = cellColumns(cell.sub)
  let ext = 0
  // 한컴이 칸을 쪽에서 갈라 저장했으면 줄 vertpos 가 다음 쪽 기준 0 으로 되돌아간다 — 되돌아가는 곳마다 앞 줄 끝(+간격)에 이어 잰다
  let shift = 0, prev = noCellLine, prevEnd = 0
  /** 앞 문단들의 떠 있는 개체 바닥 */
  let floatEnd = 0
  for (const p of elements(cell.sub)) {
    if (ln(p) !== "p") continue
    const m = buildPara(p)
    let paraStart = prevEnd
    let firstShift = shift
    const lineTops: number[] = []
    m.segs.forEach((s, k) => {
      if (cellLineBack(s.vertpos, s.horzpos, k === 0, prev) && !cols) shift = prevEnd - s.vertpos
      if (k === 0) firstShift = shift
      lineTops.push(s.vertpos + shift)
      prev = { v: s.vertpos, h: s.horzpos, right: s.horzpos + s.horzsize, end: s.vertpos + s.textheight + (s.spacing ?? 0) }
      prevEnd = prev.end + shift
      ext = Math.max(ext, s.vertpos + s.textheight + shift)
    })
    const baseV = (m.segs[0]?.vertpos ?? 0) + firstShift
    // 첫 줄이 앞 문단의 떠 있는 개체 바닥 아래면 문단 위는 그 바닥이다. 줄을 민 것은 제 개체가 아니라 앞 개체다(1613000-202200037 한컴 PDF 58·59쪽:
    // 칸 안 어울림 표 바닥 50763 에 저장된 줄의 표 31130 이 그 줄에서 시작해 다음 쪽까지. 줄 위 33049 부터 잡아 칸이 본문에 드는 줄 알고 가르지 않았다)
    if (floatEnd > paraStart && baseV >= floatEnd - 100) paraStart = floatEnd
    for (const o of m.objs) {
      if (o.inline) {
        // 인라인 개체(중첩 표·treatAsChar 이미지)는 줄 위치에서 개체 높이만큼 아래로 뻗는다.
        // 이를 빼먹으면 중첩 표를 담은 셀 높이가 과소측정돼 표지 중첩표가 겹친다(리뷰: 셀 성장 누락).
        const h = o.tag === "tbl" ? Math.max(o.height, measureTableHeight(o.el, memo)) : o.height
        let line = 0
        while (line + 1 < m.segs.length && m.segs[line + 1].textpos <= o.index) line++
        ext = Math.max(ext, (lineTops[line] ?? baseV) + h)
        continue
      }
      if (ownCut && o.tag === "tbl" && /^(CELL|TABLE)$/.test(o.el.getAttribute("pageBreak") ?? "")) continue
      const pos = findChildByLocalName(o.el, "pos")
      // 쪽 영역 안으로 제한을 끈 개체는 칸을 벗어난다 — 칸을 키우지 않는다(한컴 PDF: 그림 328pt 를 품은 칸의 행이 저장 높이 174.8pt 그대로)
      if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || pos?.getAttribute("flowWithText") === "0") continue
      const om = findChildByLocalName(o.el, "outMargin")
      // 문단 기준 음수 vertOffset 은 문단 위에서 멈춘다(렌더와 같다) — 한컴 PDF: vertOffset −167 그림을 품은 칸의 행이 그림 높이만큼 자란다
      const vo = num(pos, "vertOffset")
      // 줄을 민 개체는 줄 바로 위에서 끝난다 — 아래 오프셋도 줄 위쪽 몫(렌더 anchorObject 와 같다. 같은 판 PDF: 칸 첫 문단의 vertOffset 17070 표가 칸을 그만큼 더 키우던 것)
      const pushed = baseV - (Math.max(0, vo) + num(om, "top") + o.height + num(om, "bottom"))
      // 글을 밀지 않은 개체는 문단 영역 위(문단 위 간격 앞)에 놓인다 — 한컴 저장본: 위 간격 500 문단의 9795 그림 → 행 높이 9795 + 칸 여백
      // 줄 위에 두면 앞 문단과 겹칠 개체는 줄을 밀지 않았다 — 줄 자리에서 시작한다(한컴 PDF: 앞 문단 끝 65,946 에 저장된 빈 문단 줄의 8,408 표가 그 줄부터 다음 쪽까지)
      const anchor = pushed >= (paraStart > 0 ? paraStart - 100 : -100) ? pushed : baseV - (memo?.paraGeom?.get(p.getAttribute("paraPrIDRef") ?? "")?.spaceBefore ?? 0)
      // 떠 있는 표도 행으로 잰 높이까지 — 쪽을 넘는 표의 저장 sz 는 첫 쪽 조각뿐이다(한컴 PDF: sz 67,874 인 26행 안쪽 표가 행 합 142,876 으로 세 쪽)
      const oh = o.tag === "tbl" ? Math.max(o.height, measureTableHeight(o.el, memo)) : o.height
      // 바깥 아래 여백까지 — 같은 판 한컴 PDF: 바깥 여백 283 인 칸 안 떠 있는 표 65,396 을 품은 행이 65,396 + 283 × 2 + 칸 여백
      const bottom = anchor + num(om, "top") + Math.max(0, vo) + oh + num(om, "bottom")
      ext = Math.max(ext, bottom)
      floatEnd = Math.max(floatEnd, bottom)
    }
  }
  memo?.cell.set(cell.el, ext)
  return ext
}

/** tbl의 셀 모델 수집 — drawTable과 measureTableHeight가 같은 셀 해석을 공유 */
/** 칸 여백 한 변 — 없거나 HWP5 의 "표 기본값" 표시(0xFFFF 등 16비트 상한 근처)면 표 안 여백 */
export function cellMarginOf(cm: Element | null, side: string, def: number): number {
  const v = cm ? num(cm, side, def) : def
  return v >= 0x8000 ? def : v
}

export function collectCells(tbl: Element): CellModel[] {
  const inMargin = findChildByLocalName(tbl, "inMargin")
  const defL = num(inMargin, "left", 141), defR = num(inMargin, "right", 141)
  const defT = num(inMargin, "top", 141), defB = num(inMargin, "bottom", 141)

  const cells: CellModel[] = []
  for (const tr of elements(tbl)) {
    if (ln(tr) !== "tr") continue
    for (const tc of elements(tr)) {
      if (ln(tc) !== "tc") continue
      const addr = findChildByLocalName(tc, "cellAddr")
      const span = findChildByLocalName(tc, "cellSpan")
      const csz = findChildByLocalName(tc, "cellSz")
      // hasMargin="0" 이면 칸 여백(cellMargin)은 무시하고 표 안 여백(inMargin)을 쓴다 (한컴 저장 lineseg 실측: 칸 16893 − 142×2 → 16608, cellMargin 494 아님)
      const cm = tc.getAttribute("hasMargin") === "0" ? null : findChildByLocalName(tc, "cellMargin")
      if (!addr || !csz) continue
      cells.push({
        el: tc,
        // 음수 주소(uint32 역변환·손상 입력) 방어 — colX/rowY 인덱스 이탈로 NaN 좌표 방지
        ca: Math.max(0, num(addr, "colAddr")), ra: Math.max(0, num(addr, "rowAddr")),
        cs: Math.max(1, num(span, "colSpan", 1)), rs: Math.max(1, num(span, "rowSpan", 1)),
        w: num(csz, "width"), h: num(csz, "height"),
        bfId: tc.getAttribute("borderFillIDRef"),
        sub: findChildByLocalName(tc, "subList"),
        marginL: cellMarginOf(cm, "left", defL), marginR: cellMarginOf(cm, "right", defR),
        marginT: cellMarginOf(cm, "top", defT), marginB: cellMarginOf(cm, "bottom", defB),
      })
    }
  }
  return budgetCells(tbl, cells)
}

/**
 * 표의 열 경계 x 와 칸 간격 gap(cellSpacing). 그리기와 다시 짜기(reflowTablesIn)가 함께 쓴다. 칸 너비는 경계 차이 + 걸친 열 사이 간격(columnsWidth).
 * 칸 간격이 있는 표의 너비는 칸 너비 합 + 간격 × (열 + 1)이다(행정업무운영 편람 16행 표 255). 한컴 PDF 는 첫 칸을 표 왼끝에 놓고 칸 사이에만 간격을
 * 둔다(가장자리 몫은 오른쪽에 남는다). 그래서 경계는 간격을 뺀 너비로 풀고 칸마다 앞 칸 사이 간격만큼 민다
 */
export function tableColumns(tbl: Element, cells: CellModel[]): { x: number[]; gap: number } {
  const count = cells.reduce((n, c) => Math.max(n, c.ca + c.cs), 0), total = num(findChildByLocalName(tbl, "sz"), "width"), gap = num(tbl, "cellSpacing")
  // 넓혀 조판한 표의 칸은 적어도 좌우 여백 + 1mm 다(licbyl 18280793: 여백 1020 인 849 칸이 PDF 에서 1303)
  const spans = cells.map(c => ({ a: c.ca, b: c.ca + c.cs, size: c.w, min: c.marginL + c.marginR + 283 }))
  return { x: tableColumnBoundaries(spans, count, (total && gap > 0 ? total - gap * (count + 1) : total) || undefined), gap }
}

export const columnsWidth = (cols: { x: number[]; gap: number }, c: CellModel): number => cols.x[c.ca + c.cs] - cols.x[c.ca] + cols.gap * (c.cs - 1)

/** 여러 행 칸이 덮는 행 수 합의 상한(칸 수 상한 MAX_TABLE_CELLS 의 10배). 행 높이 풀이·쪽 나눔이 칸마다 덮는 행을 훑는다 */
export const MAX_TABLE_SPAN_ROWS = 2_000_000

/** collectCells 가 병합 예산을 넘어 버린 칸 수(표마다). 표를 그리는 쪽이 경고한다 */
export const droppedCells = new WeakMap<Element, number>()

/**
 * 표 칸 주소·병합 수 예산(손상·악성 입력 막이, 파서 table/builder.ts 칸 예산과 같은 생각). 행·열 끝(주소 + 병합 수)이 칸 수에 비례한 예산
 * (2 × 칸 수 + 64)을 넘으면 그 축은 칸들이 실제로 쓴 경계(시작·끝)의 차례로 다시 매긴다. 칸끼리의 위아래·좌우 차례와 병합 관계는 그대로,
 * 아무 칸도 시작·끝하지 않는 빈 주소만 접힌다. 칸 하나의 rowAddr 1,000만이 행 배열 1,000만 개를 잡아 1KB 문서가 RSS 2.6GB, 5,000만이면 프로세스가 죽었다.
 * 여러 행 칸이 덮는 행 수 합이 MAX_TABLE_SPAN_ROWS 를 넘게 하는 칸은 버린다(droppedCells)
 */
function budgetCells(tbl: Element, cells: CellModel[]): CellModel[] {
  const limit = 2 * cells.length + 64
  let rows = 0, cols = 0
  for (const c of cells) { if (c.ra + c.rs > rows) rows = c.ra + c.rs; if (c.ca + c.cs > cols) cols = c.ca + c.cs }
  if (rows > limit) denseAxis(cells, "ra", "rs")
  if (cols > limit) denseAxis(cells, "ca", "cs")
  let spanRows = 0, dropped = 0
  const kept: CellModel[] = []
  for (const c of cells) {
    if (c.rs > 1 && (spanRows += c.rs) > MAX_TABLE_SPAN_ROWS) { dropped++; continue }
    kept.push(c)
  }
  if (dropped) droppedCells.set(tbl, dropped)
  return kept
}

/** 한 축의 칸 주소·병합 수를 쓰인 경계 차례로 다시 매긴다 */
function denseAxis(cells: CellModel[], at: "ra" | "ca", span: "rs" | "cs"): void {
  const lines = new Set<number>()
  for (const c of cells) { lines.add(c[at]); lines.add(c[at] + c[span]) }
  const rank = new Map([...lines].sort((a, b) => a - b).map((v, i) => [v, i]))
  for (const c of cells) {
    const a = rank.get(c[at])!, b = rank.get(c[at] + c[span])!
    c[at] = a; c[span] = b - a
  }
}

/** 표 행마다 실효 높이(HWPUNIT) — measureTableHeight 와 같은 모델. 쪽에 걸친 표를 행 단위로 나눌 때 쓴다.
 *  칸 간격(cellSpacing)은 행마다 위에 한 번, 마지막 행 아래에 한 번 더 든다 — 여러 행 칸의 높이는 그 사이 간격을 품는다
 *  (한컴 저장본: 16행 표 행 합 33168 + 255 × 17 = 표 높이 37503, 쪽을 넘은 표 뒤 문단도 행마다 255 씩 아래) */
function inCell(el: Element): boolean {
  for (let n = el.parentNode as Element | null; n; n = n.parentNode as Element | null) if (ln(n) === "tc") return true
  return false
}

/** 단 정의 말고 다른 컨트롤(머리말, 쪽 감추기, 새 번호 …)을 품은 문단. 글이 없어도 빈 문단으로 치지 않는다 */
export const hasControl = (p: Element): boolean =>
  elements(p).some(r => ln(r) === "run" && elements(r).some(c => ln(c) === "ctrl" && elements(c).some(x => ln(x) !== "colPr")))

/**
 * 단 정의(colPr)를 품은 문단 — 칸 안에서 새 단 영역을 연다. 한컴은 그 영역 줄 vertpos 를 0 부터 다시 센다:
 * 칸 첫 문단이 아니면 되돌아감은 쪽 나눔이 아니라 앞 줄 아래에 잇는다(같은 판 한컴 PDF: 글 줄 0 뒤 단 정의 문단의 그림 줄 0 이 같은 쪽 글 아래)
 */
export function startsColumnZone(p: Element): boolean {
  for (const run of elements(p)) if (ln(run) === "run") for (const c of elements(run)) if (ln(c) === "ctrl" && elements(c).some(e => ln(e) === "colPr")) return true
  return false
}

/** 한컴이 칸을 쪽에서 갈라 저장했나 — 칸 줄 vertpos 가 되돌아간다 (단 정의 문단에서 다시 센 것은 빼고) */
function splitSaved(c: CellModel): boolean {
  let prev = Number.NEGATIVE_INFINITY
  for (const p of c.sub ? elements(c.sub) : []) {
    if (ln(p) !== "p") continue
    const zone = prev > Number.NEGATIVE_INFINITY && startsColumnZone(p)
    let k = 0
    for (const s of buildPara(p).segs) { if (s.vertpos < prev && !(zone && k === 0)) return true; prev = s.vertpos; k++ }
  }
  return false
}

/** 그리고 재는 표 칸 수 상한(손상·악성 입력 막이). 한컴은 5,277행 × 10열 별표(칸 52,694)를 162쪽에 그린다 — 4,096 으로 막아 표째 빠졌다 */
export const MAX_TABLE_CELLS = 200_000

/** 칸들이 차지하는 행 수(가장 아래 칸 끝). 칸이 수만 개라 펼침 인자(Math.max(...))를 쓰지 않는다 */
export function tableRowCount(cells: Array<{ ra: number; rs: number }>): number {
  let n = 0
  for (const c of cells) if (c.ra + c.rs > n) n = c.ra + c.rs
  return n
}

/** 칸을 시작 행마다 문서 차례대로 모은다. 행마다 cells.filter 로 훑으면 행 수 × 칸 수였다(48,000행 표 25초) */
export function cellsByRow<T extends { ra: number }>(cells: T[], nRows: number): T[][] {
  const out: T[][] = Array.from({ length: nRows }, () => [])
  for (const c of cells) if (c.ra < nRows) out[c.ra].push(c)
  return out
}

/**
 * 행마다 그 행에서 시작하는 묶음(여러 행 칸이 이어 묶은 행들)의 끝 행(제외). 앞 행에서 시작한 여러 행 칸이 걸쳐 내려오는 행은 −1.
 * 묶음 안 행은 모두 걸친 행이라 묶음을 재는 구간이 겹치지 않아 행 수 + 칸 수에 끝난다
 */
export function rowGroupEnds(cells: Array<{ ra: number; rs: number }>, nRows: number): number[] {
  const reach = new Array<number>(nRows).fill(0), open = new Array<number>(nRows + 1).fill(0)
  for (const c of cells) {
    if (c.ra >= nRows) continue
    if (c.ra + c.rs > reach[c.ra]) reach[c.ra] = c.ra + c.rs
    if (c.rs > 1) { open[c.ra + 1]++; open[Math.min(c.ra + c.rs, nRows)]-- }
  }
  const out = new Array<number>(nRows).fill(-1)
  for (let r = 0, crossing = 0; r < nRows; r++) {
    crossing += open[r]
    if (crossing > 0) continue
    let end = r + 1
    for (let k = r; k < end && k < nRows; k++) if (reach[k] > end) end = reach[k]
    out[r] = end
  }
  return out
}

/** 다시 짜기(reflow)가 줄을 만들어 넣은 문단 — 한컴이 저장한 줄과 가른다(표 행 유지 판정) */
export const reflowedParas = new WeakSet<Element>()
/** 다시 짜기가 칸을 쪽에서 가르며 다음 쪽 기준으로 다시 적은 첫 줄(reflow-tables rebaseSplitCells). 저장된 줄이 되돌아간 자리와 가른다 */
export const cutPartStarts = new WeakSet<Element>()
/** 다시 짜기가 앞 문단의 표가 끝나는 뒤 쪽에 놓은 문단. 앵커 줄 끝과 표 바닥이 같은 높이면 줄 자리만으로는 앵커 쪽에 이어지는 문단과 가를 수 없다 */
export const belowSplit = new WeakSet<Element>()
/** 다시 짜기가 참조 줄을 그 쪽에 두고 쪽 바닥에서 줄 단위로 가르기로 한 각주(하위 목록). 그리기(page-stories noteLinesByPage)가 드는 줄까지만 그 쪽에 놓는다 */
export const lineSplitNotes = new WeakSet<Element>()
/** 다시 짜기가 새 쪽 맨 위에서 시작한 문단 앞에 둔 각주만 든 쪽 수: 앞 쪽에서 넘어온 긴 각주가 쪽을 다 채워 본문 줄이 못 드는 쪽. 줄 자리로는 건너뛴 쪽을 알 수 없다 */
export const noteOnlyPages = new WeakMap<Element, number>()
/** 다시 짜기가 새 쪽 맨 위에서 시작한 문단. 제 표에 밀린 첫 줄은 앞 쪽 끝 줄보다 아래일 수 있어 줄 자리로는 쪽 넘김을 알 수 없다 */
export const turnedParas = new WeakSet<Element>()
/** 본문에서 다시 짠 문단의 떠 있는 위아래 배치 표: 첫 줄에서 문단 영역 위까지의 높이. 표에 밀린 줄과 제자리에 남은 줄을 줄 자리만으로는 가를 수 없어 다시 짜기가 적는다.
 *  둘째 줄 이후에 앵커한 표는 다시 짜기가 표째 다음 쪽 맨 위로 보냈을 때만 적는다(값은 쓰지 않는다) */
export const floatLead = new WeakMap<Element, number>()
/** 다시 짠 문단의 첫 줄이 제 표가 끝난 쪽으로 갔을 때 그 표: 시작한 자리(top: 문단 영역 위), 첫 줄까지 넘긴 쪽 수(pages), 시작한 쪽(turn 0: 앞 문단과 같은 쪽,
 *  1: 다음 쪽이나 앞 표가 끝난 쪽, 2: 앞 표가 끝난 다음 쪽) */
export const floatFrom = new WeakMap<Element, { tbl: Element; top: number; pages: number; turn: number }>()

/**
 * 표의 행이 가질 수 있는 가장 낮은 높이: 칸 높이 고정(noAdjust) 표는 1, 그 밖은 100. 병합 칸이 끝나는 행처럼 제 몫이 0 인 행도 이만큼 선다
 * (행이 100 보다 낮게 풀리는 한컴 저장 표 가운데 이 값으로 표 높이가 갈리는 68개가 다 저장 sz 와 꼭 같다: 고정 52, 그 밖 16)
 */
export const minRowHeight = (tbl: Element): number => tbl.getAttribute("noAdjust") === "1" ? 1 : 100

/** 글은 그대로고 놓일 자리만 달라져 저장된 줄을 버린 문단의 그 줄. 줄 폭이 같으면 다시 짜기도 저장된 자리에서 줄을 나눈다 */
export const storedBreaks = new WeakMap<Element, Seg[]>()

export function measureTableRowHeights(tbl: Element, memo?: ExtentMemo): number[] {
  const cells = collectCells(tbl)
  if (cells.length === 0 || cells.length > MAX_TABLE_CELLS) return []
  const nRows = tableRowCount(cells)
  const sp = num(tbl, "cellSpacing"), minRow = minRowHeight(tbl)
  const declared = num(findChildByLocalName(tbl, "sz"), "height") - (sp > 0 ? sp * (nRows + 1) : 0)
  // 글자처럼 취급하는 표의 높이(sz)가 칸 저장 높이로 푼 행 합과 같으면 한컴이 그 높이로 조판했다 — 줄이 저장된 칸은 내용이 넘쳐도 행을 키우지 않는다
  // (넘친 내용은 잘린다). 한컴 PDF: sz 20856 = 1582 + 19274 인 차트 표의 그림 19275·둘째 줄 그림이 행을 키우지 않은 자리(두 차트 간격 258.5pt).
  // 같은 문서에서 넘치는 칸이 든 글자처럼 취급 표 66개 중 sz 가 칸 높이 합과 같은 20개가 이 자리, sz 가 키운 높이와 같은 46개는 종전대로 내용으로 키운다.
  // 줄이 없는 칸(채움·패치로 글이 바뀐 칸)은 한컴이 다시 짜니 키운다. 글자처럼 취급하는 표만 본다 — 쪽에서 갈리지 않아 sz 가 언제나 표 전체 높이다
  // (떠 있는 표는 쪽을 넘으면 sz·칸 높이가 첫 쪽 몫뿐이다 — 한컴 저장본: 칸 글로 세 쪽에 걸친 틀 표 sz 67886 = 칸 높이).
  // 내용으로 키운 행의 합도 sz 와 같으면(늘어난 몫을 병합 칸의 나머지 행이 내준다) sz 로는 알 수 없고 한컴은 키운다(별지 서식 한컴 PDF: 저장 높이 282 인
  // 두 줄 행이 28.7pt, 2행 병합 칸 6018 의 나머지 행이 31.6pt)
  const plain = cells.map(c => ({ rowAddr: c.ra, rowSpan: c.rs, height: c.h - sp * (c.rs - 1) }))
  // 여러 행 칸은 내용(+ 칸 여백)이 저장 높이보다 크면 내용 높이로 — 솔버가 모자란 만큼 그 칸 마지막 행을 키운다
  // (같은 판 PDF: 두 줄 든 2행 병합 칸 내용 2882 > 저장 2564 → 둘째 행이 318 자라고 첫 행은 그대로)
  const grown = cells.map((c, i) => {
    const contentH = cellContentExtent(c, memo) + c.marginT + c.marginB
    return { ...plain[i], height: Math.max(plain[i].height, c.rs > 1 ? contentH - sp * (c.rs - 1) : 0), contentH }
  })
  const isSz = (list: typeof plain): boolean => Math.abs(solveRowHeights(list, nRows, Number.POSITIVE_INFINITY, false, minRow).reduce((x, y) => x + y, 0) - declared) <= 2
  const keepAll = declared > 0 && findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") === "1" && isSz(plain) && !isSz(grown)
  const keep = (c: CellModel): boolean => keepAll && !!c.sub && elements(c.sub).every(q => ln(q) !== "p" || (!!findChildByLocalName(q, "linesegarray") && !reflowedParas.has(q)))
  const rows = solveRowHeights(
    cells.map((c, i) => keep(c) ? plain[i] : grown[i]),
    nRows,
    declared || Number.POSITIVE_INFINITY,
    !inCell(tbl) && !cells.some(c => c.ra + c.rs === nRows && splitSaved(c)),
    minRow,
  )
  if (sp > 0) { for (let r = 0; r < rows.length; r++) rows[r] += sp; rows[rows.length - 1] += sp }
  return rows
}

/**
 * 표 실효 높이(HWPUNIT) — drawTable의 rowH 모델(solveRowHeights + 셀 콘텐츠 성장) 그대로.
 * 선언 hp:sz는 셀 콘텐츠로 자란 높이를 모르므로, reflow가 표 뒤 문단을 실제 그려질
 * 표 바닥 아래로 배치할 때 이 값을 쓴다. 셀 lineseg가 있어야 성장분이 측정된다.
 */
export function measureTableHeight(tbl: Element, memo?: ExtentMemo): number {
  const hit = memo?.table.get(tbl)
  if (hit !== undefined) return hit
  const rowH = measureTableRowHeights(tbl, memo)
  let sum = 0
  for (const h of rowH) sum += h
  memo?.table.set(tbl, sum)
  return sum
}
