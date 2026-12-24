/** CP949(확장 완성형) 글 풀기 */

/**
 * 확장 영역의 (첫 바이트 << 8 | 둘째 바이트) → 음절. KS X 1001 의 2,350자에 없는 음절 8,822자를 유니코드 차례로 채운 자리라(첫 바이트 0x81~0xC6)
 * 표를 싣지 않고 셈으로 만든다
 */
let extended: string[] | undefined
function extendedTable(): string[] {
  const rows = new Uint8Array(25 * 94 * 2) // KS X 1001 한글 25행(0xB0~0xC8)
  for (let i = 0; i < 25 * 94; i++) rows.set([0xb0 + Math.floor(i / 94), 0xa1 + (i % 94)], i * 2)
  const basic = new Set(new TextDecoder("euc-kr").decode(rows))
  const table: string[] = []
  let lead = 0x81, trail = 0x41
  for (let c = 0xac00; c <= 0xd7a3; c++) {
    const ch = String.fromCharCode(c)
    if (basic.has(ch)) continue
    table[lead << 8 | trail++] = ch
    if (trail === 0x5b) trail = 0x61
    else if (trail === 0x7b) trail = 0x81
    else if (trail === (lead <= 0xa0 ? 0xff : 0xa1)) { lead++; trail = 0x41 }
  }
  return table
}

/**
 * CP949 바이트 → 글. Node 의 TextDecoder("euc-kr") 는 KS X 1001 만 풀어, 확장 영역의 「믜·펲·됬」을 "�c" 꼴로 깨뜨린다. 확장 영역 글자는 여기서 풀고
 * 나머지는 TextDecoder 에 맡긴다. fatal 이면 못 읽는 바이트에서 TypeError
 */
export function decodeCp949(bytes: Uint8Array, fatal = false): string {
  const basic = new TextDecoder("euc-kr", { fatal })
  extended ??= extendedTable()
  let out = "", from = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x81) continue
    const ch = extended[bytes[i] << 8 | bytes[i + 1]]
    if (ch) {
      out += basic.decode(bytes.subarray(from, i)) + ch
      from = i + 2
    }
    i++ // 두 바이트 글자의 둘째
  }
  return out + basic.decode(bytes.subarray(from))
}
