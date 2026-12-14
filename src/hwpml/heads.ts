/** HWPML 문단 머리: PARASHAPE 의 개요·번호·글머리표(NUMBERINGLIST·BULLETLIST) → 제목 수준과 문단 앞 글. 번호 세기는 HWPX 와 같은 함수 */

import { findChildByLocalName as findChild, localName, rawTextContent as textContent } from "../shared/xml.js"
import { nextHeadPrefix } from "../hwpx/para-heading.js"
import type { NumberingDef } from "../hwpx/styles.js"

/** HWPML 열거 이름("CircledDigit") → HWPX 이름("CIRCLED_DIGIT") */
export const upperSnake = (s: string): string => s.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()

const elements = (parent: Element | null, name: string): Element[] =>
  parent ? Array.from(parent.childNodes).filter((e): e is Element => e.nodeType === 1 && localName(e as Element) === name) : []
const intAttr = (el: Element, name: string, fallback: number): number => {
  const n = parseInt(el.getAttribute(name) ?? "", 10)
  return isNaN(n) ? fallback : n
}

/** 문서 하나의 문단 머리 상태. 글을 여러 번 읽는 칸 문단이 있어 문단마다 한 번만 센다 */
export class ParaHeads {
  /** PARASHAPE Id → 머리 종류·정의 Id·단계(0부터) */
  private shapes = new Map<string, { type: string; ref: string; level: number }>()
  private numberings = new Map<string, NumberingDef>()
  private bullets = new Map<string, string>()
  private counts = new Map<string, number[]>()
  private seen = new WeakMap<Element, string>()
  /** 지금 구역의 개요 번호 정의 Id (SECDEF OutlineShape, 기본 1) */
  outlineId = "1"

  constructor(root: Element) {
    const head = findChild(root, "HEAD"), table = head && findChild(head, "MAPPINGTABLE")
    if (!table) return
    for (const el of elements(findChild(table, "PARASHAPELIST"), "PARASHAPE")) {
      const type = el.getAttribute("HeadingType") ?? "None"
      if (type !== "None") this.shapes.set(el.getAttribute("Id") ?? "", { type, ref: el.getAttribute("Heading") ?? "", level: Math.min(Math.max(0, intAttr(el, "Level", 0)), 9) })
    }
    for (const el of elements(findChild(table, "NUMBERINGLIST"), "NUMBERING")) {
      const heads: NumberingDef["heads"] = new Map()
      for (const h of elements(el, "PARAHEAD")) {
        heads.set(intAttr(h, "Level", 1), { start: intAttr(h, "Start", 1), numFormat: upperSnake(h.getAttribute("NumFormat") || "Digit"), text: textContent(h) })
      }
      this.numberings.set(el.getAttribute("Id") ?? "", { heads })
    }
    for (const el of elements(findChild(table, "BULLETLIST"), "BULLET")) {
      // 그림 글머리표는 글자로 낼 수 없다
      if (el.getAttribute("Image") !== "true") this.bullets.set(el.getAttribute("Id") ?? "", el.getAttribute("Char") ?? "")
    }
  }

  /** 개요 문단의 제목 수준(Level 0 → 1 … 6), 아니면 undefined */
  headingLevel(p: Element): number | undefined {
    const s = this.shapes.get(p.getAttribute("ParaShape") ?? "")
    return s?.type === "Outline" ? Math.min(s.level + 1, 6) : undefined
  }

  /** 문단 앞에 붙는 글("1.", "가.", "○"). 빈 번호 문단도 번호를 쓴다(한글과 같다) */
  prefix(p: Element): string {
    const s = this.shapes.get(p.getAttribute("ParaShape") ?? "")
    if (!s) return ""
    let out = this.seen.get(p)
    if (out === undefined) {
      const id = s.type === "Outline" ? this.outlineId : s.ref, def = this.numberings.get(id)
      out = s.type === "Bullet" ? this.bullets.get(id) ?? "" : def ? nextHeadPrefix(this.counts, id, s.level + 1, def) ?? "" : ""
      this.seen.set(p, out)
    }
    return out
  }
}
