/** 문서 입력 파일 읽기 공용: parse(경로)·parse-worker·CLI·MCP 가 같은 규칙으로 읽는다 */
import { constants } from "fs"
import { open } from "fs/promises"
import { KordocError } from "../utils.js"
import { decodeCp949 } from "./cp949.js"

/** 문서 입력 파일 상한 (500MB) */
export const MAX_INPUT_BYTES = 500 * 1024 * 1024
/** fstat 크기만큼 읽은 뒤 더 있으면 이만큼씩 */
const CHUNK = 1024 * 1024

const tooLarge = (bytes: number, max: number) =>
  new KordocError(`파일이 너무 큽니다 (${(bytes / 1024 / 1024).toFixed(1)}MB, 최대 ${Math.round(max / 1024 / 1024)}MB)`)

/**
 * 문서 파일을 읽는다. 먼저 열고(O_NONBLOCK: 쓰는 쪽이 없는 FIFO 에서 열기가 멈추지 않게) 연 fd 의 fstat 으로 일반 파일인지 본다.
 * /dev/zero·FIFO 는 stat 크기가 0 이라 크기 검사를 지나 끝없이 읽혔다. 읽기는 fstat 크기만큼 한 번에, 더 있으면(연 뒤에 자란 파일)
 * 이어 읽되 상한 + 1 바이트에서 멈춘다
 */
export async function readInputFile(path: string, maxBytes = MAX_INPUT_BYTES): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await handle.stat()
    if (!st.isFile()) throw new KordocError("일반 파일이 아닙니다(장치·FIFO·소켓·폴더). 문서를 일반 파일로 저장한 뒤 그 경로를 주세요")
    if (st.size > maxBytes) throw tooLarge(st.size, maxBytes)
    const chunks: Buffer[] = []
    let total = 0
    for (let want = st.size || CHUNK; ; want = CHUNK) {
      const buf = Buffer.alloc(Math.min(want, maxBytes + 1 - total))
      let n = 0
      while (n < buf.length) {
        const { bytesRead } = await handle.read(buf, n, buf.length - n, total + n)
        if (!bytesRead) break
        n += bytesRead
      }
      if (n) chunks.push(n === buf.length ? buf : buf.subarray(0, n))
      total += n
      if (total > maxBytes) throw tooLarge(total, maxBytes)
      if (n < buf.length) break // 파일 끝
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
  } finally {
    await handle.close()
  }
}

/**
 * 글 파일(원고 마크다운·편집본·CSV·JSON)의 바이트 → 글. BOM 이 있으면 그 인코딩(UTF-8·UTF-16)으로 읽고 BOM 은 뺀다. 없으면 UTF-8, 올바른 UTF-8 이
 * 아니면 CP949 로 읽는다. 한국어 윈도우의 엑셀이 저장한 CSV 와 메모장 ANSI 는 CP949, PowerShell 5.1 의 > 와 메모장 "유니코드" 는 UTF-16 이다. 종전엔
 * 모두 UTF-8 로 읽어 깨진 글로 문서를 만들고 성공으로 끝났고, 검수는 깨진 글을 "위반 0건" 으로 통과시켰다
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes)
  const utf8 = new TextDecoder().decode(bytes)
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes) } catch { /* UTF-8 이 아님 */ }
  try { return decodeCp949(bytes, true) } catch { /* CP949 도 아님 */ }
  // 어느 쪽으로도 다 읽지 못하면(잘린 파일·깨진 바이트) 못 읽는 글자가 적은 쪽으로
  const cp949 = decodeCp949(bytes)
  const broken = (text: string): number => { let n = 0; for (let i = text.indexOf("\ufffd"); i >= 0; i = text.indexOf("\ufffd", i + 1)) n++; return n }
  return broken(cp949) < broken(utf8) ? cp949 : utf8
}

/** 표준 입력(CLI 의 "-")을 끝까지 읽되 상한을 넘으면 그 조각에서 멈춘다. readFileSync(0) 은 끝없는 파이프를 다 받았다 */
export async function readInputStdin(maxBytes = MAX_INPUT_BYTES, input: AsyncIterable<Buffer | string> = process.stdin): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of input) {
    const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk
    total += b.length
    if (total > maxBytes) throw tooLarge(total, maxBytes)
    chunks.push(b)
  }
  return Buffer.concat(chunks, total)
}
