/** HWPML 문단(TEXT) 안 글자 아닌 개체의 글: 수식·덧말·글자 겹침·글맵시·양식 개체. HWPX·HWP5 파서가 내는 것과 같은 글이다 */

import { findChildByLocalName as findChild, localName, rawTextContent as textContent } from "../shared/xml.js"
import { escapeLiteralDollar } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { hwpEquationToLatex } from "../hwp5/equation.js"
import { mathSpan } from "../math-span.js"
import { composeText } from "../shared/pua.js"
import { editText, formButtonLabel, pushButtonText } from "../shared/form-object.js"
import type { WarningCode } from "../types.js"

/** IR 규약: 리터럴 $ 는 \$, 글자 "<sub>" 는 \<sub> (#122) */
export const irText = (t: string): string => escapeLiteralTags(escapeLiteralDollar(t))

/** 본문 글이 아닌 이야기: 각주·미주는 문단이 따로 모으고, 머리말·꼬리말·숨은 설명·바탕쪽은 내지 않는다 */
export const SIDE_STORIES = new Set(["FOOTNOTE", "ENDNOTE", "HEADER", "FOOTER", "HIDDENCOMMENT", "SECDEF"])

/** 개체의 글(IR 이스케이프까지). 이 모듈이 모르는 요소면 undefined. warn 은 글을 못 읽었을 때 */
export function inlineObjectText(el: Element, warn: (code: WarningCode, message: string) => void): string | undefined {
  switch (localName(el)) {
    case "EQUATION": {
      const script = findChild(el, "SCRIPT"), raw = script ? textContent(script).trim() : ""
      if (!raw) return ""
      try { return mathSpan(hwpEquationToLatex(raw)) } catch {
        warn("PARTIAL_PARSE", "수식 LaTeX 변환 실패: 수식 텍스트 제외")
        return ""
      }
    }
    case "DUTMAL": {
      const part = (name: string): string => { const e = findChild(el, name); return e ? textContent(e).trim() : "" }
      return irText([part("MAINTEXT"), part("SUBTEXT")].filter(Boolean).join(" "))
    }
    case "COMPOSE": {
      // 겹친 글자가 어디 적히는지 공개 명세에 없다. 요소 글로 있으면 내고 없으면 알린다
      const chars = textContent(el).trim()
      if (!chars) warn("UNSUPPORTED_ELEMENT", "글자 겹침 글 제외: HWPML 글자 겹침 개체")
      return irText(composeText(chars, (el.getAttribute("CircleType") ?? "0") !== "0"))
    }
    case "TEXTART": {
      const art = (el.getAttribute("Text") ?? "").trim()
      return art ? ` ${irText(art)} ` : ""
    }
    case "EDIT": {
      const text = findChild(el, "EDITTEXT")
      return text ? irText(editText(textContent(text), el.getAttribute("PasswordChar") ?? "")) : ""
    }
    case "BUTTON": case "COMBOBOX": {
      const form = findChild(el, "FORMOBJECT"), set = form && findChild(form, "BUTTONSET")
      if (/^(?:0|false)$/i.test(form?.getAttribute("Printable") ?? "")) return ""
      return irText(localName(el) === "BUTTON" ? pushButtonText(set?.getAttribute("Caption") ?? "") : el.getAttribute("Text") ?? "")
    }
    case "CHECKBUTTON": case "RADIOBUTTON": {
      const form = findChild(el, "FORMOBJECT"), set = form && findChild(form, "BUTTONSET")
      const shape = findChild(el, "SHAPEOBJECT"), size = shape && findChild(shape, "SIZE")
      const checked = /^(?:1|true|checked)$/i.test(set?.getAttribute("Value") ?? "")
      return irText(formButtonLabel(checked, localName(el) === "RADIOBUTTON", Number(size?.getAttribute("Width") ?? Infinity), set?.getAttribute("Caption") ?? ""))
    }
    default: return undefined
  }
}
