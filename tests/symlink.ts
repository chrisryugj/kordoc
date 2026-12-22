import { copyFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** 심볼릭 링크를 만들 수 없는 환경(관리자 권한도 개발자 모드도 없는 윈도우)이면 시험을 건너뛸 이유, 아니면 false */
export const NO_SYMLINK: string | false = (() => {
  if (process.platform !== "win32") return false
  const dir = mkdtempSync(join(tmpdir(), "kordoc-symlink-"))
  try {
    symlinkSync(dir, join(dir, "link"))
    return false
  } catch {
    return "심볼릭 링크를 만들 권한이 없음"
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})()

/** 링크를 만들고, 못 만들면(윈도우 비관리자 EPERM) 복사한다. 만든 경로를 돌려준다 */
export function linkOrCopy(src: string, dst: string): string {
  try { symlinkSync(src, dst) } catch { copyFileSync(src, dst) }
  return dst
}
