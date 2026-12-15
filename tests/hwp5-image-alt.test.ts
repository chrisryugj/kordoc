/**
 * imageAlt 를 HWP 5.x 에도: 그림($pic) 개체 공통 속성 끝의 개체 설명문(44바이트 뒤 WORD 길이 + WCHAR 글, HWP 5.0 공개 문서
 * "개체 공통 속성")을 HWPX hp:shapeComment 와 같은 규칙으로 그림 블록 alt 에. 한컴 자동 설명("그림입니다. …")·경로·파일 이름은 뺀다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseSection, createHwp5DocState } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_HEADER, TAG_CTRL_HEADER, TAG_SHAPE_COMPONENT, TAG_SHAPE_COMPONENT_PICTURE, type HwpDocInfo } from "../src/hwp5/record.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import type { IRBlock, ParseWarning } from "../src/types.js"

function rec(tagId: number, level: number, data: Buffer): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([header, data])
}

/** gso CTRL_HEADER: ctrl id " osg" + 개체 공통 속성 40바이트 + 설명문(길이 WORD + UTF-16) */
function gsoHeader(description?: string): Buffer {
  const head = Buffer.concat([Buffer.from(" osg", "ascii"), Buffer.alloc(40)])
  if (description === undefined) return head
  const len = Buffer.alloc(2)
  len.writeUInt16LE(description.length, 0)
  return Buffer.concat([head, len, Buffer.from(description, "utf16le")])
}

function picture(header: Buffer, kind = "cip$"): Buffer[] {
  const pic = Buffer.alloc(80)
  pic.writeUInt16LE(1, 71)
  return [
    rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)),
    rec(TAG_CTRL_HEADER, 1, header),
    rec(TAG_SHAPE_COMPONENT, 2, Buffer.from(kind, "ascii")),
    rec(TAG_SHAPE_COMPONENT_PICTURE, 3, pic),
  ]
}

function images(buffers: Buffer[], imageAlt: boolean): IRBlock[] {
  const docInfo: HwpDocInfo = { charShapes: [], paraShapes: [], styles: [], binData: [{ kind: "embed", storageId: 10, extension: "jpg" }], numberings: [], bullets: [], borderEdges: [] }
  const doc = createHwp5DocState()
  doc.imageAlt = imageAlt
  const warnings: ParseWarning[] = []
  return parseSection(readRecords(Buffer.concat(buffers)), docInfo, warnings, 1, doc).filter(b => b.type === "image")
}

describe("HWP5 그림 설명(imageAlt)", () => {
  it("사람이 쓴 개체 설명문은 그림 블록 alt 와 *그림: 설명* 줄로", () => {
    const [img] = images(picture(gsoHeader("구청장 직인")), true)
    assert.equal(img?.alt, "구청장 직인")
    assert.match(blocksToMarkdown([img]), /!\[image\]\(10\)\n\*그림: 구청장 직인\*/)
  })

  it("옵션을 끄면 종전과 같다", () => {
    assert.equal(images(picture(gsoHeader("구청장 직인")), false)[0]?.alt, undefined)
  })

  it("한컴 자동 설명·경로·파일 이름·설명 없음·잘린 설명은 내지 않는다", () => {
    const cut = gsoHeader("잘린 설명입니다만 길어요")
    const all = [
      ...picture(gsoHeader("그림입니다.\r\n원본 그림의 이름: a.jpg\r\n원본 그림의 크기: 가로 10pixel")),
      ...picture(gsoHeader("C:\\Users\\kim\\a.png")),
      ...picture(gsoHeader("scan_0001.jpg")),
      ...picture(gsoHeader()),
      ...picture(cut.subarray(0, cut.length - 6)),
    ]
    const imgs = images(all, true)
    assert.equal(imgs.length, 5)
    assert.ok(imgs.every(b => b.alt === undefined))
  })

  it("설명 속 제어 문자·짝 잃은 서러게이트는 빼고, NUL 이 마크다운 이스케이프 가림 표지를 건드리지 않는다", () => {
    const [img] = images(picture(gsoHeader("구청\u00000\u0000장\u0001 직인\uD800")), true)
    assert.equal(img?.alt, "구청0장 직인")
    const md = blocksToMarkdown([img])
    assert.ok(!md.includes("undefined") && !/[\u0000-\u0008]/.test(md), JSON.stringify(md))
  })

  it("묶음 개체($con)의 설명은 안쪽 그림 설명으로 쓰지 않는다", () => {
    const [img] = images(picture(gsoHeader("묶음 설명"), "noc$"), true)
    assert.equal(img?.alt, undefined)
  })
})
