/** 결과 파일 쓰기 공용: CLI 명령·watch (MCP 쓰기 도구는 mcp/shared.ts writeOutputFile) */

import { randomBytes } from "node:crypto"
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { detectImageMime } from "../hwp5/images.js"
import type { ExtractedImage } from "../types.js"

/**
 * 결과 파일 쓰기: 같은 폴더의 임시 파일에 다 쓴 뒤 이름을 바꿔 끼운다(MCP writeOutputFile 과 같은 방식). 종전 제자리 쓰기는 디스크가 차면 앞서 만든
 * 결과까지 0바이트로 만들고 빈 파일·반쪽 파일을 남겼다. 링크는 종전처럼 가리키는 파일에 쓴다. 하드 링크인 결과(다른 이름도 함께 바뀌어야 한다)와 바꿔
 * 끼울 수 없는 자리(/dev/stdout·FIFO, 새 파일을 못 만드는 폴더, 백신이 임시 파일을 잡은 윈도우)는 종전처럼 바로 쓰되, 디스크가 찬 때는 있던 결과를
 * 지키고 실패한다
 */
export function writeResult(path: string, data: string | Uint8Array): void {
  const old = statSync(path, { throwIfNoEntry: false })
  if (old ? !old.isFile() || old.nlink > 1 : lstatSync(path, { throwIfNoEntry: false })) return writeFileSync(path, data)
  const target = old ? realpathSync(path) : path
  if (old) accessSync(target, constants.W_OK) // 읽기 전용 결과는 이름 바꾸기로도 덮지 않는다
  const temp = join(dirname(target), `.kordoc-${randomBytes(8).toString("hex")}.tmp`)
  try {
    writeFileSync(temp, data, { flag: "wx", mode: old ? 0o600 : 0o666 })
    if (old) chmodSync(temp, old.mode & 0o777)
    renameSync(temp, target)
  } catch (err) {
    try { rmSync(temp, { force: true }) } catch { /* 백신이 잡고 있는 임시 파일: 결과 쓰기가 먼저다 */ }
    const { code } = err as NodeJS.ErrnoException
    if (old && code !== "ENOSPC" && code !== "EDQUOT" && code !== "EFBIG") return writeFileSync(target, data)
    throw Object.assign(err as Error, { path }) // 임시 이름이 아니라 결과 이름으로 알린다
  }
}

/** 링크에 쓰는 images/<문서 이름>/ 폴더 */
const savedFolder = (docStem: string): string => "images/" + docStem
  .replace(/[\s"#%&<>?[\]\\`|\x00-\x1f\x7f]/g, encodeURIComponent)
  .replace(/\(/g, "%28").replace(/\)/g, "%29") + "/"

/** 저장한 그림을 가리키는 링크: 마크다운 옆 images/<문서 이름>/ 아래. <img src> 는 병합·중첩 표 칸(table/builder.ts)의 그림이다 */
export function linkSavedImages(markdown: string, docStem: string): string {
  return markdown.replace(/(!\[image\]\(|<img\b[^<>]*\bsrc=")image_/g, (_match, prefix: string) => `${prefix}${savedFolder(docStem)}image_`)
}

/** dir/images/<문서 이름>/ 에 그림과 manifest.json 을 쓰고 그 폴더를 돌려준다 */
export function saveImageFiles(dir: string, docStem: string, images: ExtractedImage[]): string {
  const imgDir = resolve(dir, "images", docStem)
  mkdirSync(imgDir, { recursive: true })
  for (const img of images) writeResult(resolve(imgDir, img.filename), img.data)
  // 소비자가 확장자·매직바이트 추측 없이 형식 분기(#70). mimeType 은 매직바이트로 잰 값이 먼저다: 확장자에서 온 선언값은 실데이터와 어긋날 수 있다
  const manifest = images.map(img => ({
    name: img.filename,
    mimeType: detectImageMime(img.data) ?? img.mimeType,
    bytes: img.data.length,
    ...(img.source ? { source: img.source } : {}),
  }))
  writeResult(resolve(imgDir, "manifest.json"), JSON.stringify(manifest, null, 2))
  return imgDir
}
