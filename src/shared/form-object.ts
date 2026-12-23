/**
 * 양식 개체(선택 상자·라디오 단추·명령 단추·콤보·입력 상자): HWPX 요소와 HWP5 FORM_OBJECT 가 같이 쓰는 속성 판독과 보이는 글.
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

/** 이름표가 찍히는 최소 개체 폭 (HWPUNIT): 이름표는 표시(10pt 글자에서 1,050) + 240 뒤에서 시작해 오른쪽 안쪽 225 앞까지다. 그리기(render/form-draw.ts)와
 *  같은 셈. 한컴 PDF 에서 폭 1,295·1,297 은 상자만 나오고(rhwp issue2470, 서울 결재), 폭 2,267·2,270 은 "E"·"S"·"G"·"TV" 가 나온다(form-002, request) */
export const FORM_CAPTION_MIN_WIDTH = 1516

/** 양식 선택 상자(☐/☑)·라디오 단추(○/●)의 보이는 글: bench/ref/hwpx-ref.mjs 와 같은 규칙 */
export function formButtonLabel(checked: boolean, radio: boolean, width: number, rawCaption: string): string {
  const mark = radio ? (checked ? "●" : "○") : (checked ? "☑" : "☐")
  const caption = formCaption(rawCaption).trim()
  return caption && width >= FORM_CAPTION_MIN_WIDTH ? `${mark} ${caption}` : mark
}

/** 명령 단추에 찍히는 이름. 개체끼리는 떨어져 있어 옆 글과 띄운다 */
export const pushButtonText = (rawCaption: string): string => { const t = formCaption(rawCaption).trim(); return t && ` ${t} ` }

/** 입력 상자의 글. 암호 칸(PasswordChar)은 글자마다 암호 문자다 */
export const editText = (raw: string, mask: string): string => (mask ? [...mask][0].repeat([...raw].length) : raw)
