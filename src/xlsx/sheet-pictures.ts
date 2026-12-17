/** XLSX 그림: 시트 그리기 파트의 그림(xdr:pic)이 가리키는 xl/media 파트를 그림 블록과 결과 images 로 */
import type JSZip from "jszip"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { detectImageMime } from "../hwp5/images.js"
import { IMAGE_MIME_BY_EXT, toPicture, type OdtPicture } from "../odt/pictures.js"
import type { ExtractedImage, ParseWarning } from "../types.js"
import { partExtension } from "../utils.js"
import { WarningCap } from "../shared/warning-cap.js"

/**
 * 그림 파트에 파일 이름(image_001.png)을 매기고 결과 images 를 모은다. 파트마다 한 번만 풀고(시트 여럿·그림 여럿이 같은 파트를
 * 가리켜도 같은 이름), 번호는 시트·그리기 파트에 놓인 차례대로 매긴다. 쓸 수 없는 파트(없음·그림 아님·풀기 실패)는 번호를
 * 차지하지 않고 SKIPPED_IMAGE 를 한 번 남긴다. readBytes 가 false(images: false)면 바이트는 담지 않지만, 확장자로 형식을 모르는
 * 파트는 바이트로 가린다: 자리 표시(번호·확장자)가 images: true 와 같아야 한다
 */
export class XlsxImages {
  readonly images: ExtractedImage[] = []
  private readonly names = new Map<string, string | undefined>()
  private count = 0
  private readonly skips = new WarningCap("XLSX 그림")

  constructor(private readonly zip: JSZip, private readonly warnings: ParseWarning[], private readonly readBytes: boolean) {}

  /** part 가 없으면 패키지 밖 링크 그림: 읽지 않고(네트워크·바깥 파일 0) 주소 없이 문서에 한 번 알린다. page 는 시트 순번 */
  async name(part: string | undefined, page?: number): Promise<string | undefined> {
    const key = part ?? "\0link"
    if (this.names.has(key)) return this.names.get(key)
    // 실패도 기억한다: 같은 파트를 가리키는 그림마다 다시 풀지 않는다
    this.names.set(key, undefined)
    // 같은 사유는 문서마다 처음 몇 건 뒤 한 줄로(없는 파트 2만 개 → 경고 1만 줄이었다)
    const skip = (where: string, why: string) => { this.skips.push(this.warnings, why, { ...(page ? { page } : {}), code: "SKIPPED_IMAGE", message: `XLSX 그림을 읽지 못함 (${where}): ${why}` }); return undefined }
    if (!part) return skip("링크", "패키지 밖 그림(링크)은 읽지 않음")
    const picture = await this.load(part)
    if (picture.error !== undefined) return skip(part, picture.error)
    const filename = `image_${String(++this.count).padStart(3, "0")}.${picture.ext}`
    if (picture.data) this.images.push({ filename, data: picture.data, mimeType: picture.mimeType, source: part })
    this.names.set(part, filename)
    return filename
  }

  private async load(part: string): Promise<OdtPicture> {
    const file = this.zip.file(part)
    if (!file) return { mimeType: "", ext: "", error: "패키지에 파트가 없음" }
    const pathExt = partExtension(part)
    let mimeType: string | undefined = IMAGE_MIME_BY_EXT[pathExt]
    let data: Uint8Array | undefined
    if (this.readBytes || !mimeType) {
      try {
        data = await readZipEntry(file, "uint8array")
      } catch (err) {
        return { mimeType: "", ext: "", error: `풀기 실패: ${err instanceof Error ? err.message : String(err)}` }
      }
      mimeType ??= detectImageMime(data) ?? undefined
    }
    return toPicture(mimeType, pathExt, data, this.readBytes)
  }
}
