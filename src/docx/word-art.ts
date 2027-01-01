/**
 * DOCX 옛 워드아트(VML v:textpath, ECMA-376 4부 §19.1.2.23): 화면의 글이 실행 글이 아니라 string 속성에만 있다.
 * 글상자 문단으로 바꿔 놓으면 본문·표 칸·머리글의 글상자를 읽는 걸음이 모두 그대로 읽는다
 */
import { findElements, getAttr, matchesLocal } from "./xml.js"

/** Word 가 워터마크 도형에 붙이는 이름("PowerPlusWaterMarkObject357476642"): 글 뒤 배경이라 내지 않는다 */
const WATERMARK_RE = /WaterMarkObject/i
/** VML 참·거짓(ST_TrueFalse)의 거짓 */
const OFF_RE = /^(?:f|false)$/i

/** 파트 안 워드아트 도형마다 그 글이 든 글상자를 넣는다. mc:Fallback 은 mc:Choice 도형의 사본이라 보지 않는다 */
export function wordArtToTextboxes(part: Document): void {
  for (const path of findElements(part, "textpath", true)) {
    const text = getAttr(path, "string")
    const shape = path.parentNode as Element | null
    if (!text?.trim() || !shape || OFF_RE.test(getAttr(path, "on") ?? "")) continue
    // 도형 틀(v:shapetype)의 글은 그리지 않는다
    if (matchesLocal(shape, "shapetype") || [getAttr(shape, "id"), getAttr(shape, "spid")].some(id => WATERMARK_RE.test(id ?? ""))) continue
    const make = (name: string): Element => part.createElement(`w:${name}`)
    const box = make("txbxContent")
    for (const line of text.split(/\r\n?|\n/)) {
      if (!line.trim()) continue
      const t = make("t")
      t.appendChild(part.createTextNode(line))
      box.appendChild(make("p")).appendChild(make("r")).appendChild(t)
    }
    shape.insertBefore(box, path)
    shape.removeChild(path)
  }
}
