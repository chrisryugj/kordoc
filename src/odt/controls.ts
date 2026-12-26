/**
 * 양식 컨트롤(ODF 1.3 3부 §13): 값과 이름표는 office:forms 안 form:* 요소에 있고, 본문에는 자리 도형 draw:control(§10.3.13)만 있다.
 * 보이는 글은 HWPX·HWP5 양식 개체와 같은 표시(shared/form-object.ts 의 formButtonLabel): 선택 상자 ☐/☑, 라디오 단추 ○/●, 입력 칸은 든 글
 */
import { elementChildren } from "../shared/xml.js"
import { checkDepth, child, DRAW, NS, OFFICE, TEXT, XML } from "./common.js"

const FORM = NS + "form:1.0"

/** 든 글이 보이는 입력 칸. 암호 칸(form:password)은 글이 가려져 보이고, 파일 칸(form:file)은 고른 파일의 경로(사용자 이름·폴더)라 내지 않는다 */
const FIELDS = new Set(["text", "textarea", "formatted-text", "number", "date", "time"])
/** 누르거나 펼치는 컨트롤: 인쇄하지 않는 것(form:printable="false")은 HWPX 처럼 내지 않는다 */
const UNPRINTED = new Set(["button", "combobox", "listbox"])

const attr = (el: Element, name: string): string | null => el.getAttributeNS(FORM, name)

/** 지금 상태(current-*)가 먼저, 없으면 처음 값 */
const current = (el: Element, now: string, initial: string): string | null => attr(el, now) ?? attr(el, initial)

/** 여러 줄 칸(textarea)은 서식 있는 글을 text:p 로 적을 수 있다. current-value 가 없을 때만 본다(§13.5.3) */
function richText(el: Element): string {
  return elementChildren(el).filter(p => p.namespaceURI === TEXT && p.localName === "p").map(p => p.textContent ?? "").join("\n")
}

function controlText(el: Element): string {
  const kind = el.localName
  if (UNPRINTED.has(kind) && attr(el, "printable") === "false") return ""
  if (FIELDS.has(kind)) return current(el, "current-value", "value") ?? richText(el)
  const label = (attr(el, "label") ?? "").trim()
  switch (kind) {
    case "checkbox": return `${current(el, "current-state", "state") === "checked" ? "☑" : "☐"} ${label}`.trim()
    case "radio": return `${current(el, "current-selected", "selected") === "true" ? "●" : "○"} ${label}`.trim()
    case "combobox": return current(el, "current-value", "value") ?? ""
    case "listbox":
      return elementChildren(el)
        .filter(o => o.namespaceURI === FORM && o.localName === "option" && current(o, "current-selected", "selected") === "true")
        .map(o => (attr(o, "label") ?? o.textContent ?? "").trim()).filter(Boolean).join(", ")
    case "button":
    case "fixed-text":
    case "frame": return label
    default: return ""
  }
}

/** 본문 draw:control 이 가리키는 컨트롤의 보이는 글 */
export class OdtControls {
  private readonly elements = new Map<string, Element>()
  /** 같은 컨트롤을 여러 도형이 가리켜도 글은 한 번만 만든다 */
  private readonly texts = new Map<string, string>()

  constructor(body: Element) {
    const forms = child(body, OFFICE, "forms")
    if (forms) this.collect(forms, 0)
  }

  private collect(parent: Element, depth: number): void {
    checkDepth(depth)
    for (const el of elementChildren(parent)) {
      if (el.namespaceURI !== FORM) continue
      if (el.localName === "form") { this.collect(el, depth + 1); continue }
      // form:id 는 폐기 예정이고 xml:id 와 같은 값이다(§19.276)
      const id = el.getAttributeNS(XML, "id") || attr(el, "id")
      if (id && !this.elements.has(id)) this.elements.set(id, el)
    }
  }

  text(shape: Element): string {
    const id = shape.getAttributeNS(DRAW, "control")
    if (!id) return ""
    let text = this.texts.get(id)
    if (text === undefined) {
      const el = this.elements.get(id)
      text = el ? controlText(el).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\uFFFE\uFFFF]/g, "").trim() : ""
      this.texts.set(id, text)
    }
    return text
  }
}
