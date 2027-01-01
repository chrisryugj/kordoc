/**
 * 문서에 든 사진 가운데 찍은 곳의 위치(위도·경도)가 남은 것을 찾는다. 공개하거나 밖으로 보낼 문서를 점검할 때 쓴다.
 * 좌표는 돌려주지 않는다. 지우는 것은 redactDocument 의 주소 룰(redact-scrub.ts scrubImageMeta)이 한다.
 */

import JSZip from "jszip"
import { decompressStream } from "./hwp5/record.js"
import { readCfb } from "./hwp5/cfb-read.js"
import { MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, readZipEntry } from "./hwpx/parser-shared.js"
import { PHOTO_LOCATION_MARK, isMetaImage, scrubImageMeta, type ScrubCtx } from "./redact-scrub.js"
import { inspectOle2Format, isZipFile } from "./detect.js"
import { KordocError, precheckZipSize } from "./utils.js"

/** HWPX·OOXML·ODF 가 그림을 두는 폴더 */
const PICTURE_PART = /^(?:BinData|(?:word|ppt|xl)\/media|Pictures)\//i

const CHECK: ScrubCtx = { rules: ["address"], maskChar: "●", literals: [] }

function located(data: Buffer): boolean {
  let found = false
  if (isMetaImage(data)) scrubImageMeta(data, CHECK, "check", (h) => { if (h.masked === PHOTO_LOCATION_MARK) found = true })
  return found
}

/**
 * 촬영 위치가 남은 사진의 문서 안 이름(HWPX "BinData/image1.jpg", HWP "BinData/BIN0001.jpg", DOCX "word/media/image1.jpeg").
 * HWPX·HWP 5.x·DOCX·PPTX·XLSX·ODT 의 JPEG 과 PNG 를 본다. 그 밖의 형식은 빈 목록.
 */
export async function findPhotoLocations(input: ArrayBuffer): Promise<string[]> {
  const out: string[] = []
  if (isZipFile(input)) {
    precheckZipSize(input, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES * 20)
    const zip = await JSZip.loadAsync(input)
    for (const [name, entry] of Object.entries(zip.files)) {
      if (!entry.dir && PICTURE_PART.test(name) && located(Buffer.from(await readZipEntry(entry, "uint8array")))) out.push(name)
    }
  } else if (inspectOle2Format(input) === "hwp") {
    let cfb: ReturnType<typeof readCfb>
    try { cfb = readCfb(Buffer.from(input)) } catch (err) { throw new KordocError(`HWP 컨테이너를 읽을 수 없습니다: ${err instanceof Error ? err.message : String(err)}`) }
    cfb.FileIndex.forEach((entry, i) => {
      const name = cfb.FullPaths[i].replace(/^[^/]*\//, "")
      if (entry.type !== 2 || !name.startsWith("BinData/") || !entry.content) return
      const content = Buffer.from(entry.content)
      let data: Buffer = content
      try { data = decompressStream(content) } catch { /* 압축하지 않은 그림 */ }
      if (located(data)) out.push(name)
    })
  }
  return out
}
