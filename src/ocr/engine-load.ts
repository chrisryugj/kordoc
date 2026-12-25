/**
 * 내장 OCR 엔진 불러오기 도우미(engine.ts 에서 나눔): optional dependency import 와 로컬 모델 파일 SHA-256 대조 읽기
 * slop-gate: off (옮긴 줄의 원래 표기를 그대로 둔다)
 */

import { createHash } from "crypto"
import { readFile, stat } from "fs/promises"
import { basename } from "path"
import { KordocError, OPTIONAL_DEP_INSTALL_HINT } from "../utils.js"

/** 로컬 모델 파일 크기 상한 — PP-OCRv5 server det 가 88MB, 가장 큰 rec 도 수십 MB */
const MAX_LOCAL_MODEL_BYTES = 1024 * 1024 * 1024

export async function tryImport<T>(name: string, loader: () => Promise<T>, what = "내장 OCR"): Promise<T> {
  try {
    return await loader()
  } catch (e) {
    throw new Error(
      `${what} 을 사용하려면 optional dependency '${name}' 이 필요합니다. ` +
        `\`npm install ${name}\` 후 다시 실행하세요.${OPTIONAL_DEP_INSTALL_HINT} 원인: ${(e as Error).message}`,
    )
  }
}

/** 로컬 모델 파일을 읽어 SHA-256 을 대조한다 — 다르면 로드하지 않는다 */
export async function verifiedBytes(s: { file: { path: string; sha256: string } }): Promise<Uint8Array> {
  // 경로 전체는 내지 않는다(sanitizeError 와 같은 원칙) — 파일 이름과 원인만. errno(ENOENT) 를 그대로 쓰면 classifyError 가
  // 입력 문서가 없는 FILE_NOT_FOUND 로 분류한다
  const name = basename(s.file.path)
  const fail = (why: string) => new KordocError(`OCR 모델 파일을 읽지 못했습니다: ${name} (${why})`)
  const why = (e: unknown) => {
    const code = (e as NodeJS.ErrnoException).code
    return code === "ENOENT" ? "파일이 없음" : code === "EACCES" || code === "EPERM" ? "권한 없음" : "읽기 실패"
  }
  // 일반 파일만, 상한 안에서 — FIFO 는 readFile 이 끝나지 않고, 엉뚱한 큰 파일을 메모리에 다 올리지 않는다
  let st: Awaited<ReturnType<typeof stat>>
  try { st = await stat(s.file.path) } catch (e) { throw fail(why(e)) }
  if (!st.isFile()) throw fail("일반 파일이 아님")
  if (st.size > MAX_LOCAL_MODEL_BYTES) throw fail(`${Math.round(st.size / 1048576)}MB — 모델 파일로 보기에 너무 큽니다`)
  let bytes: Buffer
  try { bytes = await readFile(s.file.path) } catch (e) { throw fail(why(e)) }
  const actual = createHash("sha256").update(bytes).digest("hex")
  if (actual !== s.file.sha256) {
    throw new KordocError(`OCR 모델 SHA256 mismatch: ${basename(s.file.path)} — expected ${s.file.sha256}, got ${actual} (로드 거부)`)
  }
  return bytes
}
