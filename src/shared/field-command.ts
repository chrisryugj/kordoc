/** 한글 필드의 명령 문자열 판독: HWPX fieldBegin 의 Command 매개변수와 HWP5 필드 컨트롤이 같은 글을 담는다 */

import { sanitizeHref } from "../utils.js"

/** 명령의 첫 토큰. 토큰은 ";" 로 나누고 토큰 안의 ";" 는 "\;" 로 적는다 */
export function firstCommandToken(command: string): string {
  let token = ""
  for (let i = 0; i < command.length && command[i] !== ";"; i++) {
    if (command[i] === "\\" && i + 1 < command.length) i++
    token += command[i]
  }
  return token
}

/**
 * 링크 필드의 주소(살균한 것), 링크로 낼 수 없는 주소면 undefined. 겹쳐 저장된 "http://https://…" 는 안쪽 주소로, "www." 로만 적은 주소는
 * http:// 를 앞에 둔다(GFM 자동 링크와 같다). 한글이 글을 주소로 바꿀 때 뒤에 이어진 글까지 넣은 주소("(www.a.kr)의" → "www.a.kr)의")는
 * 짝 없는 닫는 괄호 앞까지만: 그대로면 없는 호스트라 열리지 않는다
 */
export function linkFieldHref(url: string): string | undefined {
  const full = url.trim().replace(/^https?:\/\/(?=https?:\/\/)/i, "").replace(/^(?=www\.)/i, "http://")
  return sanitizeHref(/^https?:/i.test(full) ? full.slice(0, addressEnd(full)) : full) ?? undefined
}

/** 주소가 끝나는 자리: 짝 없는 ")" 앞, 없으면 글 끝. 경로 안의 ")" 뒤에 주소 글자(영문·숫자·빗금)가 더 있으면 주소의 일부로 본다 */
function addressEnd(url: string): number {
  let depth = 0
  for (let i = 0; i < url.length; i++) {
    if (url[i] === "(") depth++
    if (url[i] !== ")" || --depth >= 0) continue
    const inHost = !/[/?#]/.test(url.slice(url.indexOf("//") + 2, i))
    return inHost || !/[a-z\d/]/i.test(url.slice(i).replace(/%[\da-f]{2}/gi, "")) ? i : url.length
  }
  return url.length
}

/**
 * 누름틀 명령의 안내문, 비었으면 undefined. 요즘 꼴은 "Clickhere:set:48:Direction:wstring:<글자 수>:안내문 HelpState:…" 이고, 전자결재·경찰
 * 서식이 쓰는 옛 꼴은 "안내문;메모;" 다("본문을 입력하세요;", "계급;발신명의자 계급;")
 */
export function clickHereCommandGuide(command: string): string | undefined {
  const m = /Direction:wstring:(\d+):/.exec(command)
  if (m) return command.slice(m.index + m[0].length, m.index + m[0].length + Number(m[1])) || undefined
  return /^Clickhere:/i.test(command) ? undefined : firstCommandToken(command) || undefined
}
