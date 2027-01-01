/** Windows-1252 해독. Node 20 의 TextDecoder("windows-1252") 는 0x80~0x9F 를 제어 글자로 낸다("10–20" 이 "10\x9620"). 표로 읽어 판마다 같게 한다 */

/** 0x80~0x9F. 비어 있는 다섯 자리(81·8D·8F·90·9D)는 WHATWG 표처럼 같은 번호의 제어 글자 */
const HIGH = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178"

export function decodeCp1252(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1").replace(/[\x80-\x9f]/g, c => HIGH[c.charCodeAt(0) - 0x80])
}
