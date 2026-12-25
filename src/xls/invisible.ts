/**
 * XLS(BIFF8) 의 보이지 않는 글 찾기에 쓰는 서식. 판정과 모으기는 XLSX 와 같다(xlsx/invisible.ts). 숨긴 시트(BoundSheet8.hsState)는 parser.ts,
 * 숨긴 행·열과 칠한 범위는 cell.ts 가 셀 레코드를 읽으면서 모은다.
 * 레코드 구조: [MS-XLS] 2.4.122 Font · 2.4.353 XF · 2.5.20 CellXF · 2.4.188 Palette · 2.5.161 Icv
 */
import { INVISIBLE_PT, isWhitish } from "../invisible-text.js"
import { escapeLiteralTags } from "../script-tags.js"
import { escapeLiteralDollar } from "../table/builder.js"
import { hidingFormat, hidingStyles, type HidingStyles, type TextRun } from "../xlsx/invisible.js"

/** FontIndex → Font 레코드 번호: 4 는 없는 번호라 4 보다 크면 하나 앞 레코드 ([MS-XLS] 2.5.129) */
export const fontAt = <T>(fonts: T[], ifnt: number): T | undefined => (ifnt === 4 ? undefined : fonts[ifnt > 4 ? ifnt - 1 : ifnt])

/** 색 번호가 흰색 계열인가: 1·9 는 흰색, 65 는 창 바탕, 8~63 은 문서가 바꾼 색판이 먼저. 자동 색(0x7FFF)은 검은색이다 */
function isWhite(icv: number, palette: Buffer | undefined): boolean {
  const at = 2 + 4 * (icv - 8) // Palette: ccv(2) + [red green blue reserved][ccv]
  if (palette && icv >= 8 && icv < 64 && at + 3 <= palette.length) return isWhitish(palette[at], palette[at + 1], palette[at + 2])
  return icv === 1 || icv === 9 || icv === 65
}

export interface XlsHiding {
  styles: HidingStyles
  /** 서식 run([글자 자리, FontIndex] 차례)이 든 문자열의 조각. 안 보이는 글꼴과 상관없는 문자열이면 undefined. 안 보이는 글꼴이 없는 문서에는 없다 */
  pieces?: (text: string, runs: Array<[number, number]>) => TextRun[] | undefined
}

/** 글로벌의 Font·XF·Palette 레코드(차례가 번호다)와 표시 형식 → 글을 안 보이게 하는 서식 */
export function xlsHiding(fonts: Buffer[], xfs: Buffer[], palette: Buffer | undefined, formats: Map<number, string>): XlsHiding {
  const styles = hidingStyles()
  // Font: dyHeight(2, 1/20pt) flags(2) icv(2)
  const reasons = fonts.map(d => {
    const height = d.length >= 6 ? d.readUInt16LE(0) : 0
    if (!height) return undefined
    return height < INVISIBLE_PT * 20 ? "size" : isWhite(d.readUInt16LE(4), palette) ? "color" : undefined
  })
  // XF: ifnt(2) ifmt(2) … 채움 무늬 fls 는 14바이트째 u32 의 위 6비트(1 = 단색), 무늬 색 icvFore 는 18바이트째 아래 7비트
  xfs.forEach((d, i) => {
    const fill = d.length >= 20 ? d.readUInt32LE(14) >>> 26 : 0
    const painted = fill > 0 && !(fill === 1 && isWhite(d.readUInt16LE(18) & 0x7f, palette))
    const own = fontAt(reasons, d.readUInt16LE(0)), font = own === "color" && painted ? undefined : own, mode = hidingFormat(formats.get(d.readUInt16LE(2)))
    if (font || mode || painted) styles.xfs.set(i, { ...(font ? { font } : {}), ...(mode ? { mode } : {}), ...(painted ? { painted } : {}) })
  })
  if (!reasons.some(Boolean)) return { styles }
  // 칸 서식에 안 보이는 글꼴이 있으면 보이는 조각도 가려야 하니 조각이 든 문자열을 다 낸다
  const every = [...styles.xfs.values()].some(x => x.font), esc = (t: string) => escapeLiteralTags(escapeLiteralDollar(t))
  return {
    styles,
    pieces: (text, runs) => {
      const looks = runs.map(([, ifnt]) => fontAt(reasons, ifnt) ?? "shown")
      if (!every && looks.every(look => look === "shown")) return undefined
      // 첫 run 앞의 글은 칸 글꼴을 따른다
      return [{ text: esc(text.slice(0, runs[0][0])) }, ...runs.map(([from], k): TextRun => ({ text: esc(text.slice(from, runs[k + 1]?.[0])), look: looks[k] }))]
    },
  }
}
