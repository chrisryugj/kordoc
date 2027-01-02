/** 머리 기호(글머리표·자동 번호)를 문단 모양이 찍는 시험 문서 */

import { docOf, type Format } from "./patch-doc.js"

/** 글 앞에 붙이면 그 문단을 글머리표 "-"·자동 번호 "1." 문단으로 만든다 */
export const B = "‹점›", N = "‹수›"
const SHAPES = [[B, `<hh:heading type="BULLET" idRef="1" level="0"/>`], [N, `<hh:heading type="NUMBER" idRef="2" level="0"/>`]] as const
/** 만든 문서의 문단 모양 0~7, 번호 정의 1 뒤에 덧붙인다 */
const PR = 8
const header = (h: string, bullet: string): string => {
  const base = /<hh:paraPr\b[\s\S]*?<\/hh:paraPr>/.exec(h)![0]
  const made = SHAPES.map(([, heading], i) => base.replace(/\bid="\d+"/, `id="${PR + i}"`).replace(/<hh:heading\b[^>]*\/>/, heading))
  const head = (text: string) => `<hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">${text}</hh:paraHead>`
  const bullets = `<hh:bullets itemCnt="1"><hh:bullet id="1" char="${bullet}" useImage="0">${head("")}</hh:bullet></hh:bullets>`
  const out = h.replace("</hh:paraProperties>", `${made.join("")}</hh:paraProperties>`)
  return out.replace(/(<hh:paraProperties itemCnt=)"8"/, `$1"${PR + 2}"`).replace(/(<hh:numberings itemCnt=)"1"/, '$1"2"')
    .replace("</hh:numberings>", `<hh:numbering id="2" start="0">${head("^1.")}</hh:numbering></hh:numberings>${bullets}`)
}
const section = (xml: string): string => xml.replace(/<hp:p\b(?:(?!<hp:p\b)[\s\S])*?<\/hp:p>/g, p => {
  const i = SHAPES.findIndex(([mark]) => p.includes(mark))
  return i < 0 ? p : p.replace(/paraPrIDRef="\d+"/, `paraPrIDRef="${PR + i}"`).replace(SHAPES[i][0], "")
})
/** 마크다운 → 문서. edit 는 기호 문단으로 바꾼 본문 XML 을 더 손본다. bullet 은 글머리표 글자 */
export const headDoc = (format: Format, md: string, edit: (xml: string) => string = x => x, bullet = "-") =>
  docOf(format, md, xml => edit(section(xml)), h => header(h, bullet))
