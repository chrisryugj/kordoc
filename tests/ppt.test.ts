/**
 * PowerPoint 97-2003 (.ppt) 파서 시험 — 슬라이드 구조·글·발표자 노트.
 *
 * 픽스처는 [MS-PPT]·[MS-ODRAW] 레코드 꼴로 이 파일에서 직접 짠다(OLE2 는 cfb 패키지로 감싼다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import CFB from "cfb"
import { parse } from "../src/index.js"

// ─── 레코드 짜기 ─────────────────────────────────────

const u32 = (...vs: number[]) => { const b = Buffer.alloc(4 * vs.length); vs.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b }

/** 레코드 머리(ver 4비트 + instance 12비트, type, len) + 데이터 */
function rec(type: number, data: Buffer, ver = 0, instance = 0): Buffer {
  const h = Buffer.alloc(8)
  h.writeUInt16LE((instance << 4) | ver, 0)
  h.writeUInt16LE(type, 2)
  h.writeUInt32LE(data.length, 4)
  return Buffer.concat([h, data])
}
const box = (type: number, kids: Buffer[], instance = 0) => rec(type, Buffer.concat(kids), 0xf, instance)

const textHeader = (textType: number) => rec(0x0f9f, u32(textType))
const chars = (s: string) => rec(0x0fa0, Buffer.from(s, "utf16le"))
const bytes = (s: string) => rec(0x0fa8, Buffer.from(s, "latin1"))
const outlineRef = (i: number) => rec(0x0f9e, u32(i))

interface Shape {
  /** PlaceholderAtom.placementId */
  ph?: number
  /** 글상자 안 글: [textType, 글] — 글 atom 은 bytes 가 true 면 TextBytesAtom */
  text?: [number, string]
  bytes?: boolean
  /** 슬라이드 목록 글 번호(OutlineTextRefAtom) */
  ref?: number
  deleted?: boolean
}

function shape(s: Shape): Buffer {
  const kids = [rec(0xf00a, u32(1024, s.deleted ? 0x8 : 0), 2, 1)]
  if (s.ph !== undefined) {
    const ph = Buffer.alloc(8); ph.writeInt32LE(0, 0); ph[4] = s.ph
    kids.push(box(0xf011, [rec(0x0bc3, ph)]))
  }
  if (s.ref !== undefined) kids.push(box(0xf00d, [outlineRef(s.ref)]))
  else if (s.text) kids.push(box(0xf00d, [textHeader(s.text[0]), s.bytes ? bytes(s.text[1]) : chars(s.text[1])]))
  return box(0xf004, kids)
}
/** 그룹 — 첫 도형은 그룹 자신 */
const group = (items: Buffer[]) => box(0xf003, [box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2)]), ...items])
const drawing = (items: Buffer[]) => box(0x040c, [box(0xf002, [group(items)])])

interface Slide {
  shapes: Buffer[]
  /** 슬라이드 목록 글 [textType, 글] — 도형의 ref 가 가리킨다 */
  outline?: [number, string][]
  notes?: string
  hidden?: boolean
}

interface Built { doc: Buffer; user: Buffer }

/**
 * 문서 스트림 짜기: [문서][슬라이드…][노트…][persist 표][편집]. persist 1 = 문서, 2.. = 슬라이드, 그 뒤 노트.
 * extraEdit 이 있으면 그 뒤에 새 편집(덮어쓴 슬라이드 + persist 표 + 편집)을 더 붙인다(빠른 저장)
 */
function buildStream(slides: Slide[], opts: { extraEdit?: { slide: number; shapes: Buffer[] }; badLastEdit?: boolean } = {}): Built {
  const slideIds = slides.map((_, i) => 256 + i)
  const notesSlides = slides.map((s, i) => (s.notes ? i : -1)).filter(i => i >= 0)
  const slidePersist = (i: number) => 2 + i
  const notesPersist = (k: number) => 2 + slides.length + k
  const slideList = box(0x0ff0, slides.flatMap((s, i) => [
    rec(0x03f3, u32(slidePersist(i), 0, s.outline?.length ?? 0, slideIds[i], 0)),
    ...(s.outline ?? []).flatMap(([t, txt]) => [textHeader(t), chars(txt)]),
  ]), 0)
  const notesList = box(0x0ff0, notesSlides.map((_, k) => rec(0x03f3, u32(notesPersist(k), 0, 0, 512 + k, 0))), 2)
  const docAtom = rec(0x03e9, Buffer.alloc(40), 1)
  const document = box(0x03e8, [docAtom, slideList, ...(notesSlides.length ? [notesList] : [])])
  const slideRec = (s: Slide, i: number) => {
    const atom = rec(0x03ef, Buffer.concat([u32(0), Buffer.alloc(8), u32(0x80000000, s.notes ? 512 + notesSlides.indexOf(i) : 0), Buffer.alloc(4)]), 2)
    const showInfo = Buffer.alloc(16); if (s.hidden) showInfo.writeUInt16LE(0x4, 10)
    return box(0x03ee, [atom, ...(s.hidden ? [rec(0x03f9, showInfo)] : []), drawing(s.shapes)])
  }
  const notesRec = (i: number) => box(0x03f0, [
    rec(0x03f1, u32(slideIds[i], 0), 1),
    drawing([shape({ ph: 0x0b }), shape({ ph: 0x0c, text: [2, slides[i].notes!] })]),
  ])

  const parts: Buffer[] = []
  const offsets = new Map<number, number>()
  let at = 0
  const put = (id: number | null, b: Buffer) => { if (id !== null) offsets.set(id, at); parts.push(b); at += b.length }
  put(1, document)
  slides.forEach((s, i) => put(slidePersist(i), slideRec(s, i)))
  notesSlides.forEach((i, k) => put(notesPersist(k), notesRec(i)))
  const dir = (ids: number[]) => rec(0x1772, Buffer.concat(ids.map(id => u32(id | (1 << 20), offsets.get(id)!))))
  const edit = (lastEdit: number, dirAt: number) => rec(0x0ff5, Buffer.concat([u32(0), Buffer.from([0, 0, 0, 3]), u32(lastEdit, dirAt, 1, 100), Buffer.alloc(4)]))
  const dirAt = at
  put(null, dir([...offsets.keys()]))
  let editAt = at
  put(null, edit(opts.badLastEdit ? at : 0, dirAt))
  if (opts.extraEdit) {
    // 빠른 저장: 같은 persist 번호의 새 슬라이드 레코드가 뒤에 붙고, 새 persist 표가 그것만 다시 가리킨다
    const id = slidePersist(opts.extraEdit.slide)
    put(id, slideRec({ shapes: opts.extraEdit.shapes }, opts.extraEdit.slide))
    const dir2 = at
    put(null, dir([id]))
    const prev = editAt
    editAt = at
    put(null, edit(prev, dir2))
  }
  const name = Buffer.from("kordoc", "latin1")
  const user = rec(0x0ff6, Buffer.concat([u32(0x14, 0xe391c05f, editAt), Buffer.from([name.length, 0, 0xf4, 0x03, 3, 0, 0, 0]), name, u32(8)]))
  return { doc: Buffer.concat(parts), user }
}

function pptFile(b: Built, opts: { noUser?: boolean; user?: Buffer } = {}): ArrayBuffer {
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/PowerPoint Document", b.doc)
  if (!opts.noUser) CFB.utils.cfb_add(cfb, "/Current User", opts.user ?? b.user)
  const out = Buffer.from(CFB.write(cfb, { type: "buffer" }) as Uint8Array)
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)
}

// TextTypeEnum · PlaceholderEnum
const TITLE = 0, BODY = 1, OTHER = 4, CENTER_BODY = 5, CENTER_TITLE = 6
const PT_TITLE = 0x0d, PT_BODY = 0x0e, PT_CENTER_TITLE = 0x0f, PT_SUBTITLE = 0x10, PT_DATE = 0x07, PT_SLIDE_NUMBER = 0x08, PT_FOOTER = 0x09

const basic = (): Slide[] => [
  {
    outline: [[CENTER_TITLE, "분기 보고"], [CENTER_BODY, "기획팀\r2026년 12월"]],
    shapes: [shape({ ph: PT_CENTER_TITLE, ref: 0 }), shape({ ph: PT_SUBTITLE, ref: 1 })],
  },
  {
    outline: [[TITLE, "주요 일정"], [BODY, "착수 회의\r중간 점검\r\r최종 보고"]],
    shapes: [
      shape({ ph: PT_TITLE, ref: 0 }),
      shape({ ph: PT_BODY, ref: 1 }),
      shape({ text: [OTHER, "예산 $5 ~ $10 <sub>"] }),
      shape({ ph: PT_FOOTER, text: [OTHER, "바닥글"] }),
      shape({ ph: PT_SLIDE_NUMBER, text: [OTHER, "*"] }),
      shape({ ph: PT_DATE, text: [OTHER, "2026-12-11"] }),
    ],
    notes: "먼저 일정을 말한다\r질문은 끝에 받는다",
  },
]

async function md(slides: Slide[], parseOpts?: Parameters<typeof parse>[1]) {
  const r = await parse(pptFile(buildStream(slides)), parseOpts)
  assert.equal(r.success, true, r.success ? "" : r.error)
  if (!r.success) throw new Error()
  return r
}

// ─── 시험 ───────────────────────────────────────────

describe("PPT (PowerPoint 97-2003) 읽기", () => {
  it("슬라이드 글: 가운데 제목 1단·제목 2단, 본문 개체 틀은 글머리 목록, 부제·글상자는 문단, 쪽 번호·날짜·바닥글은 버린다", async () => {
    const r = await md(basic())
    assert.equal(r.fileType, "ppt")
    assert.equal(r.pageCount, 2)
    // 제목 앞 빈 줄 두 개·물결표 \~ 는 마크다운 렌더러 몫(PPTX 와 같다)
    assert.equal(r.markdown, [
      "# 분기 보고",
      "기획팀",
      "2026년 12월",
      "\n## 주요 일정",
      "- 착수 회의\n- 중간 점검\n- 최종 보고",
      "예산 \\$5 \\~ \\$10 \\<sub>",
      "> 발표자 노트: 먼저 일정을 말한다\n> \n> 질문은 끝에 받는다",
    ].join("\n\n"))
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 1, 1, 2, 2, 2, 2, 2, 2]) // 목록 항목은 블록 하나씩
    assert.deepEqual(r.outline?.map(o => [o.level, o.text, o.pageNumber]), [[1, "분기 보고", 1], [2, "주요 일정", 2]])
  })

  it("글상자 안 글: TextBytesAtom(한 바이트 글자)·줄바꿈(VT)은 공백, 지운 도형은 건너뛴다, 그룹 안 그룹도 읽는다", async () => {
    const r = await md([{
      shapes: [
        shape({ text: [OTHER, "Cafe\u000bMenu"], bytes: true }),
        shape({ text: [OTHER, "지운 글"], deleted: true }),
        group([shape({ text: [OTHER, "그룹 안"] }), group([shape({ text: [OTHER, "더 안쪽"] })])]),
      ],
    }])
    assert.equal(r.markdown, "Cafe Menu\n\n그룹 안\n\n더 안쪽")
  })

  it("숨긴 슬라이드는 쪽 번호를 지키고 건너뛰며 경고, pages 는 슬라이드 번호", async () => {
    const slides: Slide[] = [
      { shapes: [shape({ text: [OTHER, "하나"] })] },
      { shapes: [shape({ text: [OTHER, "숨김"] })], hidden: true },
      { shapes: [shape({ text: [OTHER, "셋"] })] },
    ]
    const r = await md(slides)
    assert.equal(r.markdown, "하나\n\n셋")
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 3])
    assert.ok(r.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED" && w.page === 2))
    assert.equal((await md(slides, { pages: "3" })).markdown, "셋")
  })

  it("빠른 저장으로 덧붙은 편집: 새 persist 표가 가리키는 슬라이드가 옛 것을 덮는다", async () => {
    const built = buildStream(
      [{ shapes: [shape({ text: [OTHER, "옛 글"] })] }, { shapes: [shape({ text: [OTHER, "그대로"] })] }],
      { extraEdit: { slide: 0, shapes: [shape({ text: [OTHER, "고친 글"] })] } },
    )
    const r = await parse(pptFile(built))
    assert.ok(r.success)
    if (r.success) assert.equal(r.markdown, "고친 글\n\n그대로")
  })

  it("Current User 스트림이 없으면 본문 스트림의 마지막 편집으로 읽고 경고", async () => {
    const r = await parse(pptFile(buildStream(basic()), { noUser: true }))
    // Current User 가 없는 OLE2 도 PowerPoint Document 스트림이 있으면 .ppt 로 판별한다
    assert.ok(r.success, r.success ? "" : r.error)
    if (!r.success) return
    assert.equal(r.fileType, "ppt")
    assert.match(r.markdown, /## 주요 일정/)
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /Current User/.test(w.message)))
  })

  it("암호화 문서(headerToken 0xF3D1C4DF)는 ENCRYPTED", async () => {
    const built = buildStream(basic())
    const user = Buffer.from(built.user)
    user.writeUInt32LE(0xf3d1c4df, 12)
    const r = await parse(pptFile(built, { user }))
    assert.equal(r.success, false)
    if (!r.success) assert.equal(r.code, "ENCRYPTED")
  })

  it("편집 사슬이 제자리를 가리켜도 끝난다", async () => {
    const r = await parse(pptFile(buildStream(basic(), { badLastEdit: true })))
    assert.ok(r.success)
    if (r.success) assert.match(r.markdown, /## 주요 일정/)
  })

  it("문서 레코드를 못 찾으면 CORRUPTED", async () => {
    const built = buildStream(basic())
    const doc = Buffer.from(built.doc)
    doc.writeUInt16LE(0x0fff, 2) // DocumentContainer 의 종류를 바꾼다
    const r = await parse(pptFile({ doc, user: built.user }))
    assert.equal(r.success, false)
    if (!r.success) assert.equal(r.code, "CORRUPTED")
  })

  it("그룹이 64겹 넘게 겹치면 바깥 글은 읽고 경고", async () => {
    let inner = shape({ text: [OTHER, "너무 깊음"] })
    for (let i = 0; i < 80; i++) inner = group([inner])
    const r = await md([{ shapes: [shape({ text: [OTHER, "바깥"] }), inner] }])
    assert.equal(r.markdown, "바깥")
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /중첩/.test(w.message)))
  })

  it("슬라이드 레코드를 못 읽으면 슬라이드 목록의 개체 틀 글로 대신하고 경고", async () => {
    const built = buildStream([{ outline: [[TITLE, "목록 제목"], [BODY, "목록 본문"]], shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })] }])
    const doc = Buffer.from(built.doc)
    const slideAt = doc.indexOf(Buffer.from([0x0f, 0x00, 0xee, 0x03]))
    doc.writeUInt16LE(0x0fff, slideAt + 2)
    const r = await parse(pptFile({ doc, user: built.user }))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.markdown, "## 목록 제목\n\n- 목록 본문")
    assert.ok(r.warnings?.some(w => /개체 틀 글만/.test(w.message)))
  })

  it("도형 여럿이 같은 큰 목록 글을 가리키면 낼 때마다 세어 글자 상한에서 멈춘다", async () => {
    const big = "가".repeat(1_000_000)
    const r = await parse(pptFile(buildStream([{ outline: [[OTHER, big]], shapes: Array.from({ length: 20 }, () => shape({ ref: 0 })) }])))
    assert.equal(r.success, false)
    if (!r.success) assert.match(r.error, /글자 수 크기 초과/)
  })

  it("깨진 파일 퍼징: 바이트를 바꾸고 자른 파일 400개가 예외 없이 빨리 끝난다", async () => {
    const built = buildStream(basic())
    const good = Buffer.from(pptFile(built))
    let seed = 12345
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const docAt = good.indexOf(built.doc.subarray(0, 32))
    assert.ok(docAt > 0)
    const t0 = Date.now()
    for (let i = 0; i < 400; i++) {
      const buf = Buffer.from(good)
      // 문서 스트림 안을 주로 흔든다 — 레코드 길이·종류·오프셋 자리
      for (let k = 0, n = 1 + rand(8); k < n; k++) buf[docAt + rand(built.doc.length)] = rand(256)
      const cut = i % 5 === 0 ? buf.subarray(0, 512 + rand(buf.length - 512)) : buf
      const r = await parse(cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength))
      assert.equal(typeof r.success, "boolean")
    }
    assert.ok(Date.now() - t0 < 20_000, `퍼징 ${Date.now() - t0}ms`)
  })
})
