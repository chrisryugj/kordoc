/**
 * PDF(renderHtml)의 별 강조 판정을 HWPX 생성(src/hwpx/md-emphasis.ts)에 맞춘다.
 *
 * CommonMark 는 문장부호 바로 안쪽의 별을, 바깥이 공백이나 문장부호일 때만 표지로 본다. 조사가 붙는 한국어에서는 "**전담기관(비영리)**의"·
 * "**“인용”**은" 의 닫는 별이 표지가 아니게 되어 별이 글자로 찍혔다. 바깥 글자가 한글·한자·가나면 공백과 같게 본다.
 * 거꾸로 가린 이름과 번호의 별("홍*동, 김*수"·"010-****-1234")은 표지로 읽혀 사라졌다: 여는 자리 판정을 생성기와 같이 쓴다
 */

import type MarkdownIt from "markdown-it"
import { isMaskStars, opensEmphasis } from "../hwpx/md-emphasis.js"

const STAR = 0x2a
/** 띄어 쓰지 않고 잇는 글자(한글·한자·가나). 바로 앞뒤 한 글자만 보며, 대리 쌍 한자는 뒤쪽 글자가 와도 짝째 읽는다 */
const CJK_BEFORE = /[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]$/u
const CJK_AT = /^[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c)

export function useKoreanEmphasis(md: MarkdownIt): void {
  const Base = md.inline.State
  md.inline.State = class extends Base {
    override scanDelims(start: number, canSplitWord: boolean): ReturnType<InstanceType<typeof Base>["scanDelims"]> {
      const r = super.scanDelims(start, canSplitWord)
      if (this.src.charCodeAt(start) !== STAR) return r
      const s = this.src, end = start + r.length
      if (isMaskStars(s, start, end)) return { ...r, can_open: false, can_close: false }
      const before = start > 0 && CJK_BEFORE.test(s.slice(Math.max(0, start - 2), start))
      const after = end < this.posMax && CJK_AT.test(s.slice(end, end + 2))
      return {
        ...r,
        can_open: (r.can_open || (before && !isSpace(s[end]))) && opensEmphasis(s, start, end),
        can_close: r.can_close || (after && !isSpace(s[start - 1])),
      }
    }
  }
}
