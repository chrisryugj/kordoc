/** 명령 오류 문구 (사람이 보는 stderr·실패 JSON 의 error) */

import { basename } from "node:path"
import { KordocError, sanitizeError } from "../utils.js"

/**
 * sanitizeError 에 어느 파일 탓인지 이름을 붙인다: 파일을 둘 이상 받는 명령(patch·compare·fill -j·seal --image·generate --profile …)은
 * "파일 또는 디렉토리를 찾을 수 없습니다" 만으로 어느 파일인지 알 수 없었다. 이름만 내고 폴더 경로는 넣지 않는다.
 * known: 문구 앞에 이미 적은 이름(같으면 붙이지 않는다)
 */
export function commandError(err: unknown, known?: string): string {
  const path = (err as NodeJS.ErrnoException | null | undefined)?.path
  const name = err instanceof KordocError || typeof path !== "string" ? "" : basename(path)
  return `${sanitizeError(err)}${name && name !== known ? `: ${name}` : ""}`
}
