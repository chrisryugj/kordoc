/** parse-worker 공통 파싱 — protocol 1·2 가 같은 경로로 parse() 를 부른다 */

import type { ParseOptions, ParseResult } from "../types.js"
import { toArrayBuffer, sanitizeError, classifyError } from "../utils.js"
import { readInputFile } from "../shared/input-file.js"

/** 파일 하나를 파싱한다. 실패는 던지지 않고 success:false 결과로 (CLI --format json 과 같은 계약) */
export async function parseWorkerFile(absPath: string, options: ParseOptions): Promise<ParseResult> {
  try {
    // 상주 워커는 이벤트 루프가 하나뿐이다. 동기로 읽으면 큰 파일을 읽는 동안 신호 처리·stdout 비우기가 멈춘다(#224).
    // 일반 파일만, CLI 와 같은 500MB 상한(장치·FIFO 는 stat 크기 0 이라 크기로는 못 걸렀다)
    const buf = await readInputFile(absPath)
    const { parse } = await import("../parse.js")
    return await parse(toArrayBuffer(buf), options)
  } catch (err) {
    return { success: false, fileType: "unknown", error: sanitizeError(err), code: classifyError(err) }
  }
}
