/**
 * 엑셀 글(ECMA-376 ST_Xstring)의 _xHHHH_ 이스케이프를 푼다: 줄바꿈이 "_x000D_" 글자로, 원문 글자 "_x000D_" 는 "_x005F_x000D_" 로 저장된다.
 * \r\n·\r 은 줄바꿈 하나로, 글이 아닌 제어 문자는 뺀다
 */
export function decodeXstring(text: string): string {
  if (!text.includes("_x")) return text
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => {
    const code = parseInt(hex, 16)
    return code >= 32 || code === 9 || code === 10 || code === 13 ? String.fromCharCode(code) : ""
  }).replace(/\r\n?/g, "\n")
}
