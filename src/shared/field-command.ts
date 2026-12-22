/** 한글 필드의 명령 문자열 판독: HWPX fieldBegin 의 Command 매개변수와 HWP5 필드 컨트롤이 같은 글을 담는다 */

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
 * 누름틀 명령의 안내문, 비었으면 undefined. 요즘 꼴은 "Clickhere:set:48:Direction:wstring:<글자 수>:안내문 HelpState:…" 이고, 전자결재·경찰
 * 서식이 쓰는 옛 꼴은 "안내문;메모;" 다("본문을 입력하세요;", "계급;발신명의자 계급;")
 */
export function clickHereCommandGuide(command: string): string | undefined {
  const m = /Direction:wstring:(\d+):/.exec(command)
  if (m) return command.slice(m.index + m[0].length, m.index + m[0].length + Number(m[1])) || undefined
  return /^Clickhere:/i.test(command) ? undefined : firstCommandToken(command) || undefined
}
