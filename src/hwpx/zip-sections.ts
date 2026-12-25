/**
 * HWPX 손상 ZIP 복구 + Manifest 섹션 경로 해석 (parser.ts에서 분리).
 * Central Directory 손상 시 Local File Header(PK\x03\x04) 직접 스캔 (edu-facility-ai에서 포팅).
 */

import JSZip from "jszip"
import { inflateRawSync } from "zlib"
import { KordocError, isPathTraversal, stripDtd, normalizeSectionHref, compareSectionPaths } from "../utils.js"
import { forPlainMarkdown, blocksToMarkdown, tableBudgetWarning } from "../table/builder.js"
import type { InternalParseResult, IRBlock, ParseOptions, ParseWarning } from "../types.js"
import { applyPageText, createSectionShared, createXmlParser, MAX_DECOMPRESS_SIZE, MAX_ZIP_ENTRIES, readZipEntry, ZipBombError } from "./parser-shared.js"
import { parseSectionXml } from "./section-walker.js"
import { elementChildren, findChildByLocalName, localName } from "../shared/xml.js"

// ─── 손상 ZIP 복구 (edu-facility-ai에서 포팅) ──────────

export function extractFromBrokenZip(buffer: ArrayBuffer, options?: ParseOptions): InternalParseResult {
  const data = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let pos = 0
  const blocks: IRBlock[] = []
  const warnings: ParseWarning[] = [
    { code: "BROKEN_ZIP_RECOVERY", message: "손상된 ZIP 구조 — Local File Header 기반 복구 모드" },
  ]
  let totalDecompressed = 0
  let entryCount = 0
  let sectionNum = 0
  const shared = createSectionShared()

  while (pos < data.length - 30) {
    // PK\x03\x04 시그니처 확인 — 미매칭 시 다음 PK 시그니처까지 스캔 (중간 손상 복구)
    if (data[pos] !== 0x50 || data[pos + 1] !== 0x4b || data[pos + 2] !== 0x03 || data[pos + 3] !== 0x04) {
      pos++
      while (pos < data.length - 30) {
        if (data[pos] === 0x50 && data[pos + 1] === 0x4b && data[pos + 2] === 0x03 && data[pos + 3] === 0x04) break
        pos++
      }
      continue
    }

    if (++entryCount > MAX_ZIP_ENTRIES) {
      warnings.push({ code: "PARTIAL_PARSE", message: `손상된 ZIP 복구: 항목 ${MAX_ZIP_ENTRIES}개를 넘는 뒤 항목은 읽지 않았습니다` })
      break
    }

    const method = view.getUint16(pos + 8, true)
    const compSize = view.getUint32(pos + 18, true)
    const nameLen = view.getUint16(pos + 26, true)
    const extraLen = view.getUint16(pos + 28, true)

    // nameLen 상한 — 비정상 값에 의한 대규모 버퍼 할당 방지
    if (nameLen > 1024 || extraLen > 65535) { pos += 30 + nameLen + extraLen; continue }

    const fileStart = pos + 30 + nameLen + extraLen
    // 범위 초과 검증 — OOB 및 무한 루프 방지
    if (fileStart + compSize > data.length) {
      // 내려받다 끊긴 파일은 여기서 멈춘다. 이 항목과 뒤 항목(뒤 구역)이 빠진 것을 알린다(종전엔 말없이 앞 구역만 돌려줬다)
      const cut = new TextDecoder().decode(data.slice(pos + 30, pos + 30 + nameLen))
      warnings.push({ code: "PARTIAL_PARSE", message: `손상된 ZIP 복구: 파일이 "${cut.slice(0, 80)}" 항목 중간에서 잘려 그 항목과 뒤 내용을 읽지 못했습니다` })
      break
    }
    if (compSize === 0 && method !== 0) { pos = fileStart; continue }

    const nameBytes = data.slice(pos + 30, pos + 30 + nameLen)
    const name = new TextDecoder().decode(nameBytes)

    // 경로 순회 방지 — 상위 디렉토리 참조 및 절대 경로 차단
    if (isPathTraversal(name)) { pos = fileStart + compSize; continue }
    const fileData = data.slice(fileStart, fileStart + compSize)
    pos = fileStart + compSize

    if (!name.toLowerCase().includes("section") || !name.endsWith(".xml")) continue

    try {
      let content: string
      if (method === 0) {
        content = new TextDecoder().decode(fileData)
      } else if (method === 8) {
        let decompressed: Buffer
        try {
          decompressed = inflateRawSync(Buffer.from(fileData), { maxOutputLength: MAX_DECOMPRESS_SIZE })
        } catch (e) {
          // 상한을 넘는 출력은 정상 경로처럼 ZIP bomb 으로 문서 전체 실패. 그 밖(깨진 deflate)은 이 구역만 경고
          if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new ZipBombError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)")
          throw e
        }
        content = new TextDecoder().decode(decompressed)
      } else {
        throw new KordocError(`지원하지 않는 압축 방식 ${method}`)
      }
      totalDecompressed += content.length * 2
      if (totalDecompressed > MAX_DECOMPRESS_SIZE) throw new ZipBombError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)")
      sectionNum++
      const secBlocks = parseSectionXml(content, undefined, warnings, sectionNum, shared)
      // 복구 경로는 조판 캐시를 신뢰하지 않는다 — 섹션 근사 고정 (#66)
      for (const b of secBlocks) { b.pageNumber = sectionNum; blocks.push(b) }
    } catch (e) {
      // 종전엔 모든 오류를 삼켜 상한을 넘은 구역·깨진 구역이 알림 없이 빠지고 성공을 돌려줬다
      if (e instanceof ZipBombError) throw e
      warnings.push({ code: "PARTIAL_PARSE", message: `손상된 ZIP 복구: "${name.slice(0, 80)}" 구역을 읽지 못했습니다 (${e instanceof Error ? e.message.slice(0, 120) : "알 수 없는 오류"})` })
      continue
    }
  }

  if (blocks.length === 0) throw new KordocError("손상된 HWPX에서 섹션 데이터를 복구할 수 없습니다")
  const budgetWarning = tableBudgetWarning(shared.tableBudget)
  if (budgetWarning) warnings.push(budgetWarning)
  applyPageText(blocks, shared)
  const markdown = blocksToMarkdown(blocks, forPlainMarkdown({ tableFormat: options?.tableFormat, plain: options?.plain }))
  return { markdown, blocks, warnings: warnings.length > 0 ? warnings : undefined }
}

// ─── Manifest 해석 ───────────────────────────────────

/**
 * content.hpf의 kordoc 생성자 마커 판독 — 왕복 채널(자사 파일 한정 복원)의 게이트.
 * generator가 아닌 파일(한컴 산출물 등)은 null → id 기반 인라인 강조·인용 복원 꺼짐.
 */
export async function readKordocLayout(zip: JSZip): Promise<string | null> {
  const file = zip.file("Contents/content.hpf") ?? zip.file("content.hpf")
  if (!file) return null
  try {
    // 속성은 XML 파서로 읽는다. 종전 정규식([^>]*…[^>]*)은 닫히지 않은 opf:meta 가 이어지면 세제곱으로 되짚어 1KB 파일이 15초를 썼다
    const root = createXmlParser().parseFromString(stripDtd(await readZipEntry(file, "text")), "text/xml").documentElement as unknown as Element | null
    const md = root ? findChildByLocalName(root, "metadata") : null
    if (!md) return null
    const content = (name: string) => elementChildren(md).find(el => localName(el) === "meta" && el.getAttribute("name") === name)?.getAttribute("content")
    if (content("generator") !== "kordoc") return null
    return content("kordoc-layout") ?? null
  } catch {
    return null
  }
}

export function* hwpxManifests(zip: JSZip) {
  for (const mp of ["Contents/content.hpf", "content.hpf"]) {
    const mpLower = mp.toLowerCase()
    const file = zip.file(mp) || Object.values(zip.files).find(f => f.name.toLowerCase() === mpLower) || null
    if (file) yield file
  }
}

export async function resolveSectionPaths(zip: JSZip): Promise<string[]> {
  for (const file of hwpxManifests(zip)) {
    const xml = await readZipEntry(file, "text")
    const paths = parseSectionPathsFromManifest(xml)
    if (paths.length > 0) return paths
  }

  // fallback: section*.xml 직접 검색
  const sectionFiles = zip.file(/[Ss]ection\d+\.xml$/)
  return sectionFiles.map(f => f.name).sort(compareSectionPaths)
}

export function parseSectionPathsFromManifest(xml: string): string[] {
  const parser = createXmlParser()
  const doc = parser.parseFromString(stripDtd(xml), "text/xml")
  const opf = "http://www.idpf.org/2007/opf/"
  const namespacedItems = doc.getElementsByTagNameNS(opf, "item")
  const namespacedSpine = doc.getElementsByTagNameNS(opf, "itemref")
  const items = namespacedItems.length ? namespacedItems : doc.getElementsByTagName("opf:item")
  const spine = namespacedSpine.length ? namespacedSpine : doc.getElementsByTagName("opf:itemref")

  const idToHref = new Map<string, string>()
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const id = item.getAttribute("id") || ""
    const href = normalizeSectionHref(item.getAttribute("href") || "")
    if (id && href) idToHref.set(id, href)
  }

  if (spine.length > 0) {
    const ordered: string[] = []
    for (let i = 0; i < spine.length; i++) {
      const href = idToHref.get(spine[i].getAttribute("idref") || "")
      if (href) ordered.push(href)
    }
    if (ordered.length > 0) return ordered
  }
  return Array.from(idToHref.values()).sort(compareSectionPaths)
}
