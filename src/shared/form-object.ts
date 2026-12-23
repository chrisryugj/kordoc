/**
 * 양식 개체(선택 상자·라디오 단추): HWPX hp:checkBtn·hp:radioBtn 과 HWP5 FORM_OBJECT 가 같이 쓰는 속성 판독과 보이는 글.
 */

/** HWP5 FORM_OBJECT 속성 문자열: "키:종류:값" 을 빈칸으로 잇는다. wstring 은 "키:wstring:글자 수:값", set 은 "키:set:길이:" 뒤에 안쪽 항목이 이어진다 */
export function formProps(s: string): Map<string, string> {
  const out = new Map<string, string>()
  let i = 0
  const word = (): string => {
    const j = s.indexOf(":", i)
    const w = j < 0 ? s.slice(i) : s.slice(i, j)
    i = j < 0 ? s.length : j + 1
    return w
  }
  while (i < s.length) {
    while (s[i] === " ") i++
    if (i >= s.length) break
    const key = word(), type = word()
    if (type === "set") { word(); continue }
    if (type === "wstring") {
      const n = Number(word())
      out.set(key, s.slice(i, i + n))
      i += n
      continue
    }
    const j = s.indexOf(" ", i) < 0 ? s.length : s.indexOf(" ", i)
    out.set(key, s.slice(i, j))
    i = j
  }
  return out
}

/** 단추 이름표의 "&&" 는 "&" 하나로 찍힌다(form-002: "R&&D 자율성트랙(일반)" → "R&D 자율성트랙(일반)") */
export const formCaption = (raw: string): string => raw.replaceAll("&&", "&")

/** 양식 단추 캡션을 그리는 최소 개체 폭 (HWPUNIT): 상자(≈1,300)에 글자 한 자 이상이 들어갈 때만 한컴이 캡션을 인쇄한다.
 *  폭 1,297 인 선택 상자는 기본 캡션 "선택 상자"가 PDF 에 안 나온다(rhwp issue2470), 폭 4,000 이상은 캡션이 나온다(form-002·서울 결재) */
export const FORM_CAPTION_MIN_WIDTH = 2300

/** 양식 선택 상자(☐/☑)·라디오 단추(○/●)의 보이는 글: bench/ref/hwpx-ref.mjs 와 같은 규칙 */
export function formButtonLabel(checked: boolean, radio: boolean, width: number, rawCaption: string): string {
  const mark = radio ? (checked ? "●" : "○") : (checked ? "☑" : "☐")
  const caption = rawCaption.trim()
  return caption && width >= FORM_CAPTION_MIN_WIDTH ? `${mark} ${caption}` : mark
}
