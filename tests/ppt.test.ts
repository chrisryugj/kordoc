/**
 * PowerPoint 97-2003 (.ppt) 파서 시험:슬라이드 구조·글·발표자 노트.
 *
 * 픽스처는 [MS-PPT]·[MS-ODRAW] 레코드 꼴로 이 파일에서 직접 짠다(OLE2 는 cfb 패키지로 감싼다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import CFB from "cfb"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { parsePptDocument } from "../src/ppt/parser.js"
import { budget } from "./time-budget.js"

// ─── 레코드 짜기 ─────────────────────────────────────

const u16 = (...vs: number[]) => { const b = Buffer.alloc(2 * vs.length); vs.forEach((v, i) => b.writeUInt16LE(v & 0xffff, i * 2)); return b }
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
/** 꼬리표 그릇: ProgTags → ProgBinaryTag(이름 "___PPT9" + BinaryTagDataBlob 안에 레코드들) */
const pp9Tags = (records: Buffer[]) => box(0x1388, [box(0x138a, [rec(0x0fba, Buffer.from("___PPT9", "utf16le")), rec(0x138b, Buffer.concat(records))])])

interface Shape {
  /** PlaceholderAtom.placementId */
  ph?: number
  /** 글상자 안 글: [textType, 글]:글 atom 은 bytes 가 true 면 TextBytesAtom */
  text?: [number, string]
  bytes?: boolean
  /** 슬라이드 목록 글 번호(OutlineTextRefAtom) */
  ref?: number
  deleted?: boolean
  /** 글상자 글 뒤 StyleTextPropAtom */
  style?: Buffer
  /** 도형 꼬리표 "___PPT9" 에 담을 StyleTextProp9Atom */
  prop9?: Buffer
  /** 그림 도형: 주 속성표(OfficeArtFOPT)의 pib (BStore 1부터 센 번호) */
  pib?: number
  /** 주 속성표를 통째로 바꿈 / 제3 속성표(OfficeArtTertiaryFOPT) */
  fopt?: Buffer
  tertiary?: Buffer
  /** 글상자 글 뒤에 붙일 레코드(누르면 할 일·글 범위 등) */
  after?: Buffer[]
  /** 그룹 좌표 사각형(OfficeArtChildAnchor) [왼, 위, 오른, 아래] */
  anchor?: [number, number, number, number]
  /** 도형 종류(FSP instance): 20 = 선 */
  kind?: number
}

function shape(s: Shape): Buffer {
  const kids = [rec(0xf00a, u32(1024, s.deleted ? 0x8 : 0), 2, s.kind ?? (s.pib !== undefined ? 75 : 1))]
  // 속성표: 앞에 다른 속성(회전·선 색)을 두어 pib 를 찾아 읽는지 본다
  if (s.fopt) kids.push(s.fopt)
  else if (s.pib !== undefined) kids.push(rec(0xf00b, Buffer.concat([u16(0x0004), u32(0), u16(0x01c0), u32(0x00ff00), u16(0x4104), u32(s.pib)]), 3, 3))
  if (s.tertiary) kids.push(s.tertiary)
  if (s.anchor) kids.push(rec(0xf00f, Buffer.concat(s.anchor.map(v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b }))))
  const clientData: Buffer[] = []
  if (s.ph !== undefined) {
    const ph = Buffer.alloc(8); ph.writeInt32LE(0, 0); ph[4] = s.ph
    clientData.push(rec(0x0bc3, ph))
  }
  if (s.prop9) clientData.push(pp9Tags([s.prop9]))
  if (clientData.length) kids.push(box(0xf011, clientData))
  if (s.ref !== undefined) kids.push(box(0xf00d, [outlineRef(s.ref)]))
  else if (s.text) kids.push(box(0xf00d, [textHeader(s.text[0]), s.bytes ? bytes(s.text[1]) : chars(s.text[1]), ...(s.style ? [s.style] : []), ...(s.after ?? [])]))
  return box(0xf004, kids)
}
/** 그룹:첫 도형은 그룹 자신 */
const group = (items: Buffer[]) => box(0xf003, [box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2)]), ...items])
const drawing = (items: Buffer[]) => box(0x040c, [box(0xf002, [group(items)])])

interface Slide {
  shapes: Buffer[]
  /** 슬라이드 목록 글 [textType, 글, StyleTextPropAtom, 뒤에 붙일 레코드]:도형의 ref 가 가리킨다 */
  outline?: [number, string, Buffer?, Buffer[]?][]
  notes?: string
  /** 노트 글 뒤에 둘 레코드(링크 범위 등) */
  notesAfter?: Buffer[]
  hidden?: boolean
  /** 슬라이드 꼬리표 그릇(SlideProgTagsContainer)에 담을 레코드 */
  tags?: Buffer
  /** 슬라이드 레코드에 그림(Drawing)을 넣지 않는다: 슬라이드 목록 글만 남는다 */
  noDrawing?: boolean
}

interface Built { doc: Buffer; user: Buffer; pictures?: Buffer }

/**
 * 문서 스트림 짜기: [문서][슬라이드…][노트…][persist 표][편집]. persist 1 = 문서, 2.. = 슬라이드, 그 뒤 노트.
 * extraEdit 이 있으면 그 뒤에 새 편집(덮어쓴 슬라이드 + persist 표 + 편집)을 더 붙인다(빠른 저장)
 */
interface StreamOpts {
  extraEdit?: { slide: number; shapes: Buffer[] }
  badLastEdit?: boolean
  /** 주 마스터의 TextMasterStyleAtom 들:슬라이드가 마스터 목록으로 가리키는 MainMasterContainer 에 담는다 */
  master?: Buffer[]
  /** 슬라이드가 제목 마스터를 가리키고, 제목 마스터가 주 마스터를 가리킨다 */
  titleMaster?: boolean
  /** 문서 기본 TextMasterStyleAtom 들(DocumentTextInfoContainer) */
  docStyles?: Buffer[]
  /** 문서 꼬리표의 OutlineTextProps9Container 항목: 슬라이드 번호(0부터)·그 슬라이드의 글 번호·StyleTextProp9Atom */
  outline9?: { slide: number; index: number; prop9: Buffer }[]
  /** 그림 저장소(OfficeArtBStoreContainer)의 rgfb: FBSE 나 BLIP 레코드들 */
  bstore?: Buffer[]
  /** "Pictures" 스트림 */
  pictures?: Buffer
  /** 바깥 개체 목록의 링크(ExHyperlinkContainer): 번호·대상 주소 */
  hyperlinks?: { id: number; target: string }[]
}

function buildStream(slides: Slide[], opts: StreamOpts = {}): Built {
  const slideIds = slides.map((_, i) => 256 + i)
  const notesSlides = slides.map((s, i) => (s.notes ? i : -1)).filter(i => i >= 0)
  const slidePersist = (i: number) => 2 + i
  const notesPersist = (k: number) => 2 + slides.length + k
  const slideList = box(0x0ff0, slides.flatMap((s, i) => [
    rec(0x03f3, u32(slidePersist(i), 0, s.outline?.length ?? 0, slideIds[i], 0)),
    ...(s.outline ?? []).flatMap(([t, txt, style, after]) => [textHeader(t), chars(txt), ...(style ? [style] : []), ...(after ?? [])]),
  ]), 0)
  const MAIN_ID = 0x80000000, TITLE_ID = 0x80000001
  const mainPersist = 2 + slides.length + notesSlides.length, titlePersist = mainPersist + 1
  const masterList = opts.master ? [box(0x0ff0, [
    rec(0x03f3, u32(mainPersist, 0, 0, MAIN_ID, 0)),
    ...(opts.titleMaster ? [rec(0x03f3, u32(titlePersist, 0, 0, TITLE_ID, 0))] : []),
  ], 1)] : []
  const slideAtom = (masterId: number, notesId = 0) => rec(0x03ef, Buffer.concat([u32(0), Buffer.alloc(8), u32(masterId, notesId), Buffer.alloc(4)]), 2)
  const notesList = box(0x0ff0, notesSlides.map((_, k) => rec(0x03f3, u32(notesPersist(k), 0, 0, 512 + k, 0))), 2)
  const docAtom = rec(0x03e9, Buffer.alloc(40), 1)
  const environment = opts.docStyles ? [box(0x03f2, opts.docStyles)] : []
  const docInfo = opts.outline9 ? [box(0x07d0, [pp9Tags([box(0x0fae, opts.outline9.flatMap(o => [rec(0x0faf, u32(slideIds[o.slide], 1), 0, o.index), o.prop9]))])])] : []
  const drawingGroup = opts.bstore ? [box(0x040b, [box(0xf000, [box(0xf001, opts.bstore, opts.bstore.length)])])] : []
  const exObjList = opts.hyperlinks ? [box(0x0409, [rec(0x040a, u32(opts.hyperlinks.length)), ...opts.hyperlinks.map(h => box(0x0fd7, [
    rec(0x0fd3, u32(h.id)), rec(0x0fba, Buffer.from("보이는 이름", "utf16le")), rec(0x0fba, Buffer.from(h.target, "utf16le"), 0, 1),
  ]))])] : []
  const document = box(0x03e8, [docAtom, ...exObjList, ...environment, ...drawingGroup, ...docInfo, ...masterList, slideList, ...(notesSlides.length ? [notesList] : [])])
  const slideRec = (s: Slide, i: number) => {
    const atom = slideAtom(opts.titleMaster ? TITLE_ID : MAIN_ID, s.notes ? 512 + notesSlides.indexOf(i) : 0)
    const showInfo = Buffer.alloc(16); if (s.hidden) showInfo.writeUInt16LE(0x4, 10)
    return box(0x03ee, [atom, ...(s.hidden ? [rec(0x03f9, showInfo)] : []), ...(s.noDrawing ? [] : [drawing(s.shapes)]), ...(s.tags ? [s.tags] : [])])
  }
  const notesRec = (i: number) => box(0x03f0, [
    rec(0x03f1, u32(slideIds[i], 0), 1),
    drawing([shape({ ph: 0x0b }), shape({ ph: 0x0c, text: [2, slides[i].notes!], ...(slides[i].notesAfter ? { after: slides[i].notesAfter } : {}) })]),
  ])

  const parts: Buffer[] = []
  const offsets = new Map<number, number>()
  let at = 0
  const put = (id: number | null, b: Buffer) => { if (id !== null) offsets.set(id, at); parts.push(b); at += b.length }
  put(1, document)
  slides.forEach((s, i) => put(slidePersist(i), slideRec(s, i)))
  notesSlides.forEach((i, k) => put(notesPersist(k), notesRec(i)))
  if (opts.master) put(mainPersist, box(0x03f8, [slideAtom(0), ...opts.master]))
  if (opts.master && opts.titleMaster) put(titlePersist, box(0x03ee, [slideAtom(MAIN_ID)]))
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
  return { doc: Buffer.concat(parts), user, ...(opts.pictures ? { pictures: opts.pictures } : {}) }
}

function pptFile(b: Built, opts: { noUser?: boolean; user?: Buffer } = {}): ArrayBuffer {
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/PowerPoint Document", b.doc)
  if (!opts.noUser) CFB.utils.cfb_add(cfb, "/Current User", opts.user ?? b.user)
  if (b.pictures) CFB.utils.cfb_add(cfb, "/Pictures", b.pictures)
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

async function md(slides: Slide[], parseOpts?: Parameters<typeof parse>[1], streamOpts?: StreamOpts) {
  const r = await parse(pptFile(buildStream(slides, streamOpts)), parseOpts)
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

  it("레코드 수 상한: 도형의 자식 레코드는 그림·글을 함께 읽어도 한 번만 세어, 그림을 읽기 전과 같은 도형에서 멈춘다", async () => {
    // 도형마다 빈 자식 레코드 999개 + FSP + 글상자(안에 2개): 도형 하나가 상한 100만에서 1003개를 쓴다
    const filler = Buffer.alloc(8 * 999)
    for (let i = 0; i < 999; i++) filler.writeUInt16LE(0x0bad, i * 8 + 2)
    const shapes = Array.from({ length: 1100 }, (_, i) => box(0xf004, [rec(0xf00a, u32(1024 + i, 0), 2, 1), filler, box(0xf00d, [textHeader(OTHER), chars(`도형${i}`)])]))
    const r = await md([{ shapes }])
    assert.equal(r.blocks.filter(b => b.type === "paragraph").length, 995)
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /레코드 수 상한/.test(w.message)))
  })

  it("깨진 파일 퍼징: 바이트를 바꾸고 자른 파일 400개가 예외 없이 빨리 끝난다", async () => {
    const built = buildStream(basic())
    const good = Buffer.from(pptFile(built))
    let seed = 12345
    const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 16) % n }
    const docAt = good.indexOf(built.doc.subarray(0, 32))
    assert.ok(docAt > 0)
    const t0 = Date.now()
    for (let i = 0; i < 400; i++) {
      const buf = Buffer.from(good)
      // 문서 스트림 안을 주로 흔든다:레코드 길이·종류·오프셋 자리
      for (let k = 0, n = 1 + rand(8); k < n; k++) buf[docAt + rand(built.doc.length)] = rand(256)
      const cut = i % 5 === 0 ? buf.subarray(0, 512 + rand(buf.length - 512)) : buf
      const r = await parse(cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength))
      assert.equal(typeof r.success, "boolean")
    }
    assert.ok(Date.now() - t0 < budget(20_000), `퍼징 ${Date.now() - t0}ms`)
  })
})

// ─── 글머리·수준 (StyleTextPropAtom·TextMasterStyleAtom) ───────────

/** TextPFException:bullet 이 있으면 masks.hasBullet + bulletFlags.fHasBullet 만 */
const pf = (bullet?: boolean) => bullet === undefined ? u32(0) : Buffer.concat([u32(0x1), u16(bullet ? 1 : 0)])
/** 필드를 다 채운 pf:bulletFlags(hasBullet·bulletHasFont)·bulletChar·bulletFontRef·bulletSize·bulletColor·textAlignment·lineSpacing·spaceBefore·spaceAfter·
 *  leftMargin·indent·defaultTabSize·tabStops(2개)·fontAlign·wrapFlags·textDirection */
const fullPf = (bullet: boolean) => Buffer.concat([
  u32(0x1 | 0x2 | 0x10 | 0x20 | 0x40 | 0x80 | 0x100 | 0x400 | 0x800 | 0x1000 | 0x2000 | 0x4000 | 0x8000 | 0x10000 | 0x20000 | 0x100000 | 0x200000),
  u16(bullet ? 0x3 : 0x2, 0x2022, 1, 100), u32(0xfe000000), u16(0, 100, 0, 0, 360, 0, 576), u16(2), u32(720, 1440), u16(0, 1, 0),
])
/** 필드를 다 채운 TextCFException:fontStyle·fontRef·oldEAFontRef·ansiFontRef·symbolFontRef·fontSize·color·position */
const fullCf = () => Buffer.concat([u32(0x1 | 0x2 | 0x10000 | 0x20000 | 0x40000 | 0x80000 | 0x200000 | 0x400000 | 0x800000), u16(0x3, 0, 1, 2, 3, 24), u32(0xfe000000), u16(0)])
const emptyCf = () => u32(0)
/** StyleTextPropAtom:CR 로 나눈 문단마다 [수준, 글머리] run(끝 문단은 보이지 않는 문단 끝까지) + 글자 run.
 *  글자 run 은 [글자 수, pp9rt] 들(pp9rt 가 0 이 아니면 masks.fHasStyle 로 fontStyle 을 넣는다), 없으면 글 전체 하나 */
function styleOf(text: string, specs: [number, boolean?][], cf?: [number, number][]): Buffer {
  const counts = text.split("\r").map(line => line.length + 1)
  const cfRuns = (cf ?? [[text.length + 1, 0]]).map(([n, rt]) => Buffer.concat([u32(n), rt ? Buffer.concat([u32(0x400), u16(rt << 10)]) : emptyCf()]))
  return rec(0x0fa1, Buffer.concat([...counts.map((n, i) => Buffer.concat([u32(n), u16(specs[i][0]), pf(specs[i][1])])), ...cfRuns]))
}
/** TextMasterStyleAtom:수준마다 [pf, cf], 글 종류 5 이상은 수준 번호가 앞에 붙는다 */
const masterStyle = (textType: number, levels: Buffer[][]) =>
  rec(0x0fa3, Buffer.concat([u16(levels.length), ...levels.flatMap(([p, c], i) => [...(textType >= 5 ? [u16(i)] : []), p, c])]), 0, textType)

describe("PPT 글머리·수준 (StyleTextPropAtom·TextMasterStyleAtom)", () => {
  it("본문 개체 틀 문단의 수준: 수준 1 은 앞 항목의 2단 목록", async () => {
    const body = "흡수\r위장관\r간 초회 통과\r분포"
    const r = await md([{
      outline: [[TITLE, "약동학"], [BODY, body, styleOf(body, [[0], [1], [1], [0]])]],
      shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })],
    }])
    assert.equal(r.markdown, "## 약동학\n\n- 흡수\n  - 위장관\n  - 간 초회 통과\n- 분포")
  })

  it("본문 개체 틀 문단의 수준 2 이상은 바로 위 수준 항목의 하위 목록", async () => {
    const body = "흡수\r위장관\r소장\r간\r분포"
    const r = await md([{
      outline: [[BODY, body, styleOf(body, [[0], [1], [2], [1], [0]])]],
      shapes: [shape({ ph: PT_BODY, ref: 0 })],
    }])
    assert.equal(r.markdown, "- 흡수\n  - 위장관\n    - 소장\n  - 간\n- 분포")
  })

  it("문단이 정한 글머리: 본문 개체 틀이라도 끈 문단은 문단, 글상자라도 켠 문단은 목록", async () => {
    const body = "요약\r핵심 하나\r핵심 둘", box = "주의\r금기 확인"
    const r = await md([{
      outline: [[BODY, body, styleOf(body, [[0, false], [0, true], [0, true]])]],
      shapes: [shape({ ph: PT_BODY, ref: 0 }), shape({ text: [OTHER, box], style: styleOf(box, [[0, false], [0, true]]) })],
    }])
    assert.equal(r.markdown, "요약\n\n- 핵심 하나\n- 핵심 둘\n\n주의\n\n- 금기 확인")
  })

  it("문단이 정하지 않은 글머리는 글 종류별 주 마스터 수준 양식에서: 앞 수준의 필드 많은 pf·cf 를 건너뛰고, 개체 틀 아닌 본문 종류 글상자도 따른다", async () => {
    const body = "개요\r세부"
    const r = await md([{
      outline: [[BODY, body, styleOf(body, [[0], [1]])]],
      shapes: [
        shape({ ph: PT_BODY, ref: 0 }),
        shape({ text: [OTHER, "글상자"] }),
        shape({ text: [BODY, "본문 종류 글상자"], style: styleOf("본문 종류 글상자", [[1]]) }),
      ],
    }], undefined, { master: [masterStyle(TITLE, [[fullPf(false), fullCf()]]), masterStyle(BODY, [[fullPf(false), fullCf()], [pf(true), emptyCf()]])] })
    assert.equal(r.markdown, "개요\n\n- 세부\n\n글상자\n\n- 본문 종류 글상자")
  })

  it("제목 마스터는 그 주 마스터로, 마스터에 없는 글 종류는 문서 기본 양식으로", async () => {
    const r = await md([{
      outline: [[BODY, "하나", styleOf("하나", [[0]])]],
      shapes: [shape({ ph: PT_BODY, ref: 0 }), shape({ text: [OTHER, "둘"] })],
    }], undefined, { master: [masterStyle(BODY, [[pf(false), emptyCf()]])], titleMaster: true, docStyles: [masterStyle(OTHER, [[pf(true), emptyCf()]])] })
    assert.equal(r.markdown, "하나\n\n- 둘")
  })

  it("레코드를 넘는 run 은 버리고 앞 run 까지만 쓴다: 나머지 문단은 종전 기본값", async () => {
    const text = "가\r나"
    const good = Buffer.concat([u32(2), u16(0), pf(false)])
    const cut = Buffer.concat([u32(2), u16(1), u32(0x1)]) // masks.hasBullet 인데 bulletFlags 가 없다
    const r = await md([{ outline: [[BODY, text, rec(0x0fa1, Buffer.concat([good, cut]))]], shapes: [shape({ ph: PT_BODY, ref: 0 })] }])
    assert.equal(r.markdown, "가\n\n- 나")
  })
})

// ─── 자동 번호 (PP9 확장 StyleTextProp9Atom) ───────────────────

/** StyleTextProp9 항목 하나: num 이 [체계, 시작 번호] 면 fBulletHasAutoNumber 1 + bulletAutoNumberScheme. full 이면 cf9(pp10ext)·si 필드를 다 채운다 */
function prop9Item(num?: [number, number], full = false): Buffer {
  const pf9 = num ? Buffer.concat([u32(0x2000000 | 0x1000000), u16(1), u16(num[0], num[1])]) : u32(0)
  const cf9 = full ? u32(0x100000, 0) : u32(0)
  // si: spellInfo·lid·altLid·bidi·(pp10runid…4바이트)·smartTags(2개)
  const si = full ? Buffer.concat([u32(0x1 | 0x2 | 0x4 | 0x20 | 0x40 | 0x200), u16(0, 0x412, 0x409, 0), u32(0), u32(2, 0, 1)]) : u32(0)
  return Buffer.concat([pf9, cf9, si])
}
const prop9 = (items: Buffer[]) => rec(0x0fac, Buffer.concat(items))
// TextAutoNumberSchemeEnum
const ANM_ALPHA_UC_PERIOD = 0x1, ANM_ALPHA_LC_PAREN_R = 0x9, ANM_ARABIC_PAREN_BOTH = 0xc

describe("PPT 자동 번호 (StyleTextProp9Atom)", () => {
  it("글상자: 도형 꼬리표 ___PPT9 의 번호 체계·시작 번호로 번호 목록, 글머리를 끈 문단은 번호가 있어도 문단", async () => {
    const text = "준비물\r시약\r장갑"
    const r = await md([{
      shapes: [shape({ text: [OTHER, text], style: styleOf(text, [[0, false], [0, true], [0, true]]), prop9: prop9([prop9Item([ANM_ALPHA_LC_PAREN_R, 1])]) })],
    }])
    assert.equal(r.markdown, "준비물\n\na) 시약\nb) 장갑")
  })

  it("개체 틀 글: 문서 꼬리표의 OutlineTextProps9(슬라이드·글 번호), 글자 run 의 pp9rt 묶음이 항목을 고르고 i % 16 이 맞지 않는 항목은 건너뛴다", async () => {
    const body = "순서\r첫째\r둘째"
    const r = await md([{
      outline: [[TITLE, "실험 절차"], [BODY, body, styleOf(body, [[0], [0], [0]], [[3, 1], [body.length - 2, 2]])]],
      shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })],
    }], undefined, {
      outline9: [
        // 다른 글(제목)의 항목은 이 본문에 붙지 않는다
        { slide: 0, index: 0, prop9: prop9([prop9Item([ANM_ALPHA_UC_PERIOD, 1])]) },
        // 항목 0 은 묶음 pp9rt 1 과 맞지 않아 건너뛰고, 1 은 "순서"(번호 없음), 2 는 "첫째"·"둘째"
        { slide: 0, index: 1, prop9: prop9([prop9Item([ANM_ALPHA_UC_PERIOD, 1]), prop9Item(undefined, true), prop9Item([ANM_ARABIC_PAREN_BOTH, 3], true)]) },
      ],
    })
    assert.equal(r.markdown, "## 실험 절차\n\n- 순서\n(3) 첫째\n(4) 둘째")
  })

  it("잘린 StyleTextProp9Atom 은 읽은 항목까지만: 나머지 문단은 글머리", async () => {
    const text = "하나\r둘"
    const cut = prop9Item([ANM_ARABIC_PAREN_BOTH, 1]).subarray(0, 6)
    const r = await md([{
      shapes: [shape({ text: [BODY, text], style: styleOf(text, [[0, true], [0, true]], [[3, 0], [3, 1]]), prop9: prop9([prop9Item([ANM_ARABIC_PAREN_BOTH, 1]), cut]) })],
    }])
    assert.equal(r.markdown, "(1) 하나\n- 둘")
  })
})

// ─── 그림 (BStore · Pictures 스트림) ───────────────────

const uid = (n: number) => Buffer.alloc(16, n)
/** 비트맵 BLIP: UID 하나(recInstance 짝수) 또는 둘(홀수) + tag 1바이트 + 파일 데이터 */
const bitmapBlip = (type: number, instance: number, data: Buffer) => rec(type, Buffer.concat([uid(1), ...(instance & 1 ? [uid(2)] : []), Buffer.from([0xff]), data]), 0, instance)
/** EMF BLIP: UID + 34바이트 OfficeArtMetafileHeader(cbSize·rcBounds·ptSize·cbSave·압축·filter) + 데이터. cbSize 를 바꿔 풀린 크기 상한을 시험한다 */
function emfBlip(raw: Buffer, opts: { deflate?: boolean; cbSize?: number } = {}): Buffer {
  const body = opts.deflate === false ? raw : deflateSync(raw)
  const header = Buffer.concat([u32(opts.cbSize ?? raw.length), Buffer.alloc(16), Buffer.alloc(8), u32(body.length), Buffer.from([opts.deflate === false ? 0xfe : 0x00, 0xfe])])
  return rec(0xf01a, Buffer.concat([uid(3), header, body]), 0, 0x3d4)
}
/** FBSE: foDelay(Pictures 스트림 오프셋, 0xFFFFFFFF 면 이름 뒤 embeddedBlip) */
function fbse(bt: number, foDelay: number, opts: { name?: string; embedded?: Buffer } = {}): Buffer {
  const name = opts.name ? Buffer.from(opts.name + "\0", "utf16le") : Buffer.alloc(0)
  const head = Buffer.concat([Buffer.from([bt, bt]), uid(9), u16(0xff), u32(opts.embedded?.length ?? 0, 1, foDelay), Buffer.from([0, name.length, 0, 0])])
  return rec(0xf007, Buffer.concat([head, name, opts.embedded ?? Buffer.alloc(0)]), 2, bt)
}
// MSOBLIPTYPE
const BT_EMF = 2, BT_JPEG = 5, BT_PNG = 6, BT_DIB = 7

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("가짜 PNG 본문")])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("가짜 JPEG 본문")])
const EMF = Buffer.concat([u32(1, 108), Buffer.alloc(32), Buffer.from(" EMF"), Buffer.alloc(200, 7)])
/** 2×2 8비트 DIB: BITMAPINFOHEADER(40) + 색표 2칸(clrUsed 2) + 화소 4바이트씩 2줄 */
const DIB = Buffer.concat([u32(40, 2, 2), u16(1, 8), u32(0, 8, 2835, 2835, 2, 0), u32(0x000000, 0xffffff), Buffer.from([0, 1, 0, 0, 1, 0, 0, 0])])

describe("PPT 그림 (BStore·Pictures 스트림)", () => {
  /** Pictures 스트림에 BLIP 들을 잇고, FBSE 가 그 오프셋을 가리킨다 */
  function store(blips: [number, Buffer][]): Pick<StreamOpts, "bstore" | "pictures"> {
    let at = 0
    const bstore = blips.map(([bt, blip]) => { const f = fbse(bt, at); at += blip.length; return f })
    return { bstore, pictures: Buffer.concat(blips.map(([, b]) => b)) }
  }

  it("그림 도형은 그리는 차례 그대로 image 블록, PNG·JPEG 바이트는 그대로, 같은 그림을 다시 쓰면 이름 하나", async () => {
    const slides: Slide[] = [
      { outline: [[TITLE, "구조도"]], shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ pib: 2 }), shape({ text: [OTHER, "설명"] }), shape({ pib: 1 })] },
      { shapes: [shape({ pib: 2 }), shape({ pib: 1, deleted: true })] },
    ]
    const r = await md(slides, undefined, store([[BT_PNG, bitmapBlip(0xf01e, 0x6e0, PNG)], [BT_JPEG, bitmapBlip(0xf01d, 0x46b, JPEG)]]))
    assert.equal(r.markdown, "## 구조도\n\n\n![image](image_001.jpg)\n\n설명\n\n\n![image](image_002.png)\n\n\n![image](image_001.jpg)")
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => [b.text, b.pageNumber]), [["image_001.jpg", 1], ["image_002.png", 1], ["image_001.jpg", 2]])
    assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType, Buffer.from(i.data).equals(i.filename.endsWith("jpg") ? JPEG : PNG)]), [["image_001.jpg", "image/jpeg", true], ["image_002.png", "image/png", true]])
    assert.equal(r.warnings, undefined)
    // images:false 면 블록만 내고 바이트는 없다(PPTX 와 같다)
    const off = await md(slides, { images: false }, store([[BT_PNG, bitmapBlip(0xf01e, 0x6e0, PNG)], [BT_JPEG, bitmapBlip(0xf01d, 0x46b, JPEG)]]))
    assert.equal(off.markdown, r.markdown)
    assert.equal(off.images, undefined)
  })

  it("FBSE 안 embeddedBlip(이름 뒤)·DEFLATE 로 줄인 EMF 는 풀고, 머리 없는 DIB 에는 BMP 파일 머리를 붙인다", async () => {
    const bstore = [fbse(BT_EMF, 0xffffffff, { name: "그림.emf", embedded: emfBlip(EMF) }), fbse(BT_DIB, 0xffffffff, { embedded: bitmapBlip(0xf01f, 0x7a8, DIB) })]
    const built = buildStream([{ shapes: [shape({ pib: 1 }), shape({ pib: 2 })] }], { bstore })
    const raw = await parsePptDocument(pptFile(built))
    assert.deepEqual(raw.images?.map(i => [i.filename, i.mimeType]), [["image_001.emf", "image/emf"], ["image_002.bmp", "image/bmp"]])
    assert.ok(Buffer.from(raw.images![0].data).equals(EMF))
    const bmp = Buffer.from(raw.images![1].data)
    // BITMAPFILEHEADER: "BM"·파일 크기·화소 시작 = 14 + 40 + 색표 2칸×4
    assert.equal(bmp.toString("latin1", 0, 2), "BM")
    assert.equal(bmp.readUInt32LE(2), 14 + DIB.length)
    assert.equal(bmp.readUInt32LE(10), 14 + 40 + 8)
    assert.ok(bmp.subarray(14).equals(DIB))
  })

  it("무압축 메타파일은 그대로, 읽을 수 없는 그림(없는 번호·스트림 밖 오프셋·풀린 크기가 cbSize 를 넘는 EMF)은 경고하고 건너뛴다", async () => {
    const ok = emfBlip(EMF, { deflate: false })
    const bomb = emfBlip(Buffer.alloc(100_000), { cbSize: 1000 })
    const r = await md([{ shapes: [shape({ pib: 1 }), shape({ pib: 9 }), shape({ pib: 2 }), shape({ pib: 3 }), shape({ text: [OTHER, "끝"] })] }], undefined, {
      bstore: [fbse(BT_EMF, 0), fbse(BT_PNG, 1 << 20), fbse(BT_EMF, ok.length)],
      pictures: Buffer.concat([ok, bomb]),
    })
    assert.equal(r.markdown, "![image](image_001.emf)\n\n끝")
    assert.ok(Buffer.from(r.images![0].data).equals(EMF))
    const skipped = r.warnings?.filter(w => w.code === "SKIPPED_IMAGE" && w.message.startsWith("PPT")) ?? []
    assert.deepEqual(skipped.map(w => w.message.match(/그림 (\d+)번/)?.[1]), ["9", "2", "3"])
  })

  it("읽지 못한 그림은 파일 번호를 차지하지 않는다: 낸 그림만 image_001 부터 차례대로", async () => {
    const ok = emfBlip(EMF, { deflate: false })
    const bomb = emfBlip(Buffer.alloc(100_000), { cbSize: 1000 })
    const png = bitmapBlip(0xf01e, 0x6e0, PNG)
    const opts = {
      bstore: [fbse(BT_EMF, 0), fbse(BT_EMF, ok.length), fbse(BT_PNG, ok.length + bomb.length)],
      pictures: Buffer.concat([ok, bomb, png]),
    }
    const r = await md([{ shapes: [shape({ pib: 2 }), shape({ pib: 1 }), shape({ pib: 9 }), shape({ pib: 3 }), shape({ pib: 1 })] }], undefined, opts)
    assert.equal(r.markdown, "![image](image_001.emf)\n\n\n![image](image_002.png)\n\n\n![image](image_001.emf)")
    assert.deepEqual(r.images?.map(i => i.filename), ["image_001.emf", "image_002.png"])
  })

  it("풀다 cbSize 에 걸려 멈춘 메타파일도 푼 만큼 그림 예산을 쓴다: 같은 폭탄을 가리키는 그림 여럿이 상한까지 되풀이해 풀지 못한다", async () => {
    const MB = 1 << 20
    const bomb = emfBlip(Buffer.alloc(64 * MB + 16), { cbSize: 64 * MB })
    const n = 6
    const r = await md([{ shapes: [...Array.from({ length: n }, (_, i) => shape({ pib: i + 1 })), shape({ text: [OTHER, "끝"] })] }], undefined, {
      bstore: Array.from({ length: n }, () => fbse(BT_EMF, 0)),
      pictures: bomb,
    })
    assert.equal(r.markdown, "끝")
    const skipped = r.warnings?.filter(w => w.code === "SKIPPED_IMAGE") ?? []
    // 앞 둘이 64MB 씩 풀다 멈춰 문서 예산 128MB 를 다 썼다: 나머지는 풀지 않고 상한으로 건너뛴다
    assert.deepEqual(skipped.map(w => w.message.includes("상한")), [false, false, true, true, true, true])
  })

  it("깨진 그림 퍼징: 그림 저장소·Pictures 스트림을 바꾸고 자른 파일 300개가 예외 없이 빨리 끝난다", async () => {
    const pictures = Buffer.concat([emfBlip(EMF), bitmapBlip(0xf01f, 0x7a8, DIB)])
    const bstore = [fbse(BT_EMF, 0), fbse(BT_DIB, emfBlip(EMF).length), fbse(BT_PNG, 0xffffffff, { name: "a", embedded: bitmapBlip(0xf01e, 0x6e1, PNG) })]
    const built = buildStream([{ shapes: [shape({ pib: 1 }), shape({ pib: 2 }), shape({ pib: 3 }), shape({ pib: 1 })] }], { bstore, pictures })
    const good = Buffer.from(pptFile(built))
    let seed = 777
    const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 16) % n }
    const docAt = good.indexOf(built.doc.subarray(0, 32)), picAt = good.indexOf(pictures.subarray(0, 32))
    assert.ok(docAt > 0 && picAt > 0)
    const t0 = Date.now()
    for (let i = 0; i < 300; i++) {
      const buf = Buffer.from(good)
      for (let k = 0, n = 1 + rand(6); k < n; k++) {
        if (rand(2)) buf[picAt + rand(pictures.length)] = rand(256)
        else buf[docAt + rand(built.doc.length)] = rand(256)
      }
      const cut = i % 5 === 0 ? buf.subarray(0, 512 + rand(buf.length - 512)) : buf
      const r = await parse(cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength))
      assert.equal(typeof r.success, "boolean")
    }
    assert.ok(Date.now() - t0 < budget(20_000), `퍼징 ${Date.now() - t0}ms`)
  })
})

// ─── 그림 설명 (imageAlt, wzDescription) ─────────────────

/** 속성표 [opid, 값]: 값이 글이면 복합 속성(fComplex, 값 = 바이트 수, 글은 항목 배열 뒤에 차례대로 NUL 끝 UTF-16) */
function fopt(type: number, props: [number, number | string][]): Buffer {
  const entries: Buffer[] = [], complex: Buffer[] = []
  for (const [opid, v] of props) {
    if (typeof v === "number") { entries.push(Buffer.concat([u16(opid), u32(v)])); continue }
    const data = Buffer.from(v + "\0", "utf16le")
    entries.push(Buffer.concat([u16(opid | 0x8000), u32(data.length)]))
    complex.push(data)
  }
  return rec(type, Buffer.concat([...entries, ...complex]), 3, props.length)
}
const PIB = 0x4104, PIB_NAME = 0x4105, WZ_NAME = 0x0380, WZ_DESCRIPTION = 0x0381

describe("PPT 그림 설명 (imageAlt)", () => {
  const pictures = () => {
    const blip = bitmapBlip(0xf01e, 0x6e0, PNG)
    return { bstore: [fbse(BT_PNG, 0)], pictures: blip }
  }
  const alts = (r: { blocks: { type: string; alt?: string }[] }) => r.blocks.filter(b => b.type === "image").map(b => b.alt)

  it("주 속성표의 wzDescription: 앞 복합 속성(원본 이름·도형 이름)의 글을 건너뛰어 읽고, 제3 속성표에 있어도 읽는다. 끄면 출력 불변", async () => {
    const slides: Slide[] = [{ shapes: [
      shape({ fopt: fopt(0xf00b, [[PIB, 1], [PIB_NAME, "C:\\사진\\원본.png"], [WZ_NAME, "Picture 3"], [WZ_DESCRIPTION, "세포막의 인지질 이중층 $5"]]) }),
      shape({ pib: 1, tertiary: fopt(0xf122, [[WZ_NAME, "그림 4"], [WZ_DESCRIPTION, "혈구 <sub> 모식도"]]) }),
    ] }]
    const r = await md(slides, { imageAlt: true }, pictures())
    assert.deepEqual(alts(r), ["세포막의 인지질 이중층 \\$5", "혈구 \\<sub> 모식도"])
    assert.ok(r.markdown.includes("![image](image_001.png)\n*그림: 세포막의 인지질 이중층 \\$5*"), r.markdown)
    const off = await md(slides, undefined, pictures())
    assert.deepEqual(alts(off), [undefined, undefined])
    assert.ok(!off.markdown.includes("*그림:"))
  })

  it("사람이 쓴 설명이 아니면 켜도 내지 않는다: 경로·그림 파일 이름·기본 이름·빈 따옴표, 크기가 속성표를 넘는 복합 속성", async () => {
    const pic = (description: string) => shape({ fopt: fopt(0xf00b, [[PIB, 1], [WZ_DESCRIPTION, description]]) })
    const broken = rec(0xf00b, Buffer.concat([u16(PIB), u32(1), u16(WZ_DESCRIPTION | 0x8000), u32(1000), Buffer.from("짧음", "utf16le")]), 3, 2)
    const r = await md([{ shapes: [pic("C:\\Users\\kim\\a.png"), pic("scan.jpg"), pic("그림 7"), pic("\"\""), shape({ fopt: broken }), pic("간 소엽 구조")] }], { imageAlt: true }, pictures())
    assert.deepEqual(alts(r), [undefined, undefined, undefined, undefined, undefined, "간 소엽 구조"])
  })
})

// ─── 글 링크 (MouseClickInteractiveInfoContainer·TextInteractiveInfoAtom·ExHyperlinkContainer) ─────────────────

/** 누르면(instance 0)·올리면(1) 할 일: InteractiveInfoAtom 의 exHyperlinkIdRef·action(4 = 주소 열기, 3 = 슬라이드로 건너뛰기) */
const interactive = (id: number, action = 4, instance = 0) => box(0x0ff2, [rec(0x0ff3, Buffer.concat([u32(0, id), Buffer.from([action, 0, 0, 0]), Buffer.from([8, 0, 0, 0])]))], instance)
/** 바로 앞 할 일이 걸린 글 범위 [begin, end) */
const textRange = (begin: number, end: number, instance = 0) => rec(0x0fdf, u32(begin, end), 0, instance)

describe("PPT 글 링크", () => {
  const hyperlinks = [
    { id: 1, target: "https://a.example/x_(1)" },
    { id: 2, target: "mailto:kim@example.com" },
    { id: 3, target: "javascript:alert(1)" },
  ]

  it("글상자 글의 링크 범위를 [글](주소) 로: 문단을 넘는 범위는 문단마다, 같은 주소가 이어진 범위는 한 링크, 라벨의 [·] 는 문자 참조", async () => {
    //           0123456789…
    const text = "앞 링크[글] 뒤\r메일 주소\r둘째 이어짐"
    const after = [
      interactive(1), textRange(2, 7),
      interactive(2), textRange(13, 18), // "주소\r둘째": 두 문단에 걸침
      interactive(1), textRange(19, 21), interactive(1), textRange(21, 22), // "이어짐" 둘로 나뉜 같은 주소
    ]
    const r = await md([{ shapes: [shape({ text: [OTHER, text], after })] }], undefined, { hyperlinks })
    assert.equal(r.markdown.trim(), [
      "앞 [링크&#91;글&#93;](https://a.example/x_%281%29) 뒤",
      "",
      "메일 [주소](mailto:kim@example.com)",
      "",
      "[둘째](mailto:kim@example.com) [이어짐](https://a.example/x_%281%29)",
    ].join("\n"))
  })

  it("슬라이드 목록 글(개체 틀)의 링크도 읽는다", async () => {
    const r = await md([{ shapes: [shape({ ph: 1, ref: 0 })], outline: [[BODY, "첫 항목\r참고 사이트", undefined, [interactive(1), textRange(8, 11)]]] }], undefined, { hyperlinks })
    assert.ok(r.markdown.includes("- 참고 [사이트](https://a.example/x_%281%29)"), r.markdown)
  })

  it("발표자 노트의 링크도 [글](주소) 로, 허용하지 않는 주소는 글만 (PPTX 와 같다)", async () => {
    const r = await md([{ shapes: [shape({ text: [OTHER, "본문"] })], notes: "출처: 참고 자료\r차단", notesAfter: [interactive(1), textRange(4, 9), interactive(3), textRange(10, 12)] }], undefined, { hyperlinks })
    assert.equal(r.markdown.trim(), "본문\n\n> 발표자 노트: 출처: [참고 자료](https://a.example/x_%281%29)\n> \n> 차단")
  })

  it("링크가 아닌 것은 글 그대로: 올리면 할 일·슬라이드 건너뛰기·허용하지 않는 주소·목록에 없는 번호·바깥 개체 목록이 없는 문서", async () => {
    const after = [
      interactive(1, 4, 1), textRange(0, 2, 1), // 마우스를 올리면
      interactive(1, 3), textRange(3, 5), // 슬라이드로 건너뛰기
      interactive(3), textRange(6, 8), // javascript:
      interactive(9), textRange(9, 11), // 목록에 없는 번호
    ]
    const slides = [{ shapes: [shape({ text: [OTHER, "가나 다라 마바 사아"] as [number, string], after })] }]
    assert.equal((await md(slides, undefined, { hyperlinks })).markdown.trim(), "가나 다라 마바 사아")
    const none = await md([{ shapes: [shape({ text: [OTHER, "가나 다라"], after: [interactive(1), textRange(0, 2)] })] }])
    assert.equal(none.markdown.trim(), "가나 다라")
  })
})

// ─── 표 (그룹 도형의 tableProperties fIsTable, 칸 = 그룹 좌표 사각형) ─────────────────

/** 그룹:첫 도형(그룹 자신)의 속성표에 tableProperties(0x039F). where 가 "tertiary" 면 제3 속성표(PowerPoint 가 쓰는 곳) */
const tableGroup = (items: Buffer[], flags = 1, where: "main" | "tertiary" = "tertiary") => {
  const props = rec(where === "main" ? 0xf00b : 0xf122, Buffer.concat([u16(0x039f), u32(flags), u16(0x03a0), u32(0)]), 3, 2)
  return box(0xf003, [box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2), props]), ...items])
}
const cell = (anchor: [number, number, number, number], text?: string) => shape({ anchor, ...(text === undefined ? {} : { text: [OTHER, text] as [number, string] }) })
const line = (anchor: [number, number, number, number]) => shape({ anchor, kind: 20 })
const cellsOf = (r: { blocks: { type: string; table?: { cells: { text: string; colSpan: number; rowSpan: number }[][] } }[] }) =>
  r.blocks.filter(b => b.type === "table").map(b => b.table!.cells.map(row => row.map(c => [c.text, c.colSpan, c.rowSpan])))

describe("PPT 표", () => {
  it("fIsTable 그룹을 표로: 칸 사각형 모서리로 격자를 짓고 덮는 칸은 병합, 테두리 선·지운 도형은 빼고, 그리는 차례 자리에", async () => {
    const r = await md([{ shapes: [
      shape({ text: [OTHER, "표 앞"] }),
      tableGroup([
        cell([0, 0, 100, 50], "구분"), cell([100, 0, 300, 50], "값"), // 머리 둘째 칸은 두 열
        cell([0, 50, 100, 150], "가"), cell([100, 50, 200, 100], "1"), cell([200, 50, 300, 100]), // 첫 열은 두 행, 빈 칸
        cell([100, 100, 200, 150], "둘째\r문단"), cell([200, 100, 300, 150], "$3"),
        line([0, 50, 300, 50]), line([100, 0, 100, 150]),
        shape({ anchor: [300, 0, 400, 50], text: [OTHER, "지운 칸"], deleted: true }),
      ]),
      shape({ text: [OTHER, "표 뒤"] }),
    ] }])
    assert.deepEqual(r.blocks.map(b => b.type), ["paragraph", "table", "paragraph"])
    // IR 격자는 병합에 덮인 자리도 빈 칸으로 둔다(PPTX 표와 같은 꼴)
    assert.deepEqual(cellsOf(r), [[
      [["구분", 1, 1], ["값", 2, 1], ["", 1, 1]],
      [["가", 1, 2], ["1", 1, 1], ["", 1, 1]],
      [["", 1, 1], ["둘째\n문단", 1, 1], ["\\$3", 1, 1]],
    ]])
    assert.ok(!r.markdown.includes("지운 칸"))
  })

  it("주 속성표의 fIsTable 도 읽고, fIsTable 이 꺼졌거나 칸 사각형이 없는 그룹은 종전처럼 도형 글", async () => {
    const two = [cell([0, 0, 10, 10], "왼"), cell([10, 0, 20, 10], "오른")]
    assert.deepEqual(cellsOf(await md([{ shapes: [tableGroup(two, 1, "main")] }])), [[[["왼", 1, 1], ["오른", 1, 1]]]])
    const off = await md([{ shapes: [tableGroup(two, 0x2)] }])
    assert.deepEqual(off.blocks.map(b => [b.type, b.text]), [["paragraph", "왼"], ["paragraph", "오른"]])
    const noAnchor = await md([{ shapes: [tableGroup([shape({ text: [OTHER, "글"] })])] }])
    assert.deepEqual(noAnchor.blocks.map(b => [b.type, b.text]), [["paragraph", "글"]])
  })
})

/** 슬라이드 꼬리표 "___PPT10" 안의 메모들 ([MS-PPT] 2.5.24~2.5.29) */
const pp10Tags = (records: Buffer[]) => box(0x1388, [box(0x138a, [rec(0x0fba, Buffer.from("___PPT10", "utf16le")), rec(0x138b, Buffer.concat(records))])])
function comment(c: { author?: string; text?: string; initials?: string; time?: number[] }): Buffer {
  const atom = Buffer.alloc(28)
  atom.writeInt32LE(1, 0)
  ;(c.time ?? [2026, 12, 1, 14, 10, 20, 30, 123]).forEach((v, i) => atom.writeUInt16LE(v, 4 + i * 2))
  return box(0x2ee0, [
    ...(c.author !== undefined ? [rec(0x0fba, Buffer.from(c.author, "utf16le"), 0, 0)] : []),
    ...(c.text !== undefined ? [rec(0x0fba, Buffer.from(c.text, "utf16le"), 0, 1)] : []),
    ...(c.initials !== undefined ? [rec(0x0fba, Buffer.from(c.initials, "utf16le"), 0, 2)] : []),
    rec(0x2ee1, atom),
  ])
}

describe("PPT 메모", () => {
  it("슬라이드 메모 → memos (작성자·시각·붙은 제목), memos 옵션이면 끝 절", async () => {
    const slides: Slide[] = [
      { shapes: [shape({ ph: PT_TITLE, text: [TITLE, "첫 장\r제목"] }), shape({ text: [OTHER, "본문"] })],
        tags: pp10Tags([comment({ author: "가상 검토자", text: "표지 확인\r두 줄째", initials: "가검" }), comment({ author: "Reviewer", text: "  ", time: [2026, 12, 1, 14, 11, 0, 5, 0] })]) },
      { shapes: [shape({ text: [OTHER, "둘째 장"] })],
        tags: pp10Tags([comment({ text: "작성자 없는 메모", time: [0, 13, 0, 0, 0, 0, 0, 0] })]) },
    ]
    const r = await parse(pptFile(buildStream(slides)), { memos: true })
    assert.ok(r.success)
    assert.deepEqual(r.memos, [
      { text: "표지 확인\n두 줄째", anchor: "첫 장 제목", paragraph: "첫 장 제목", offset: 0, author: "가상 검토자", createdAt: "2026-12-14T10:20:30", blockIndex: 0 },
      { text: "작성자 없는 메모", anchor: "", paragraph: "", offset: 0, blockIndex: 2 },
    ])
    assert.match(r.markdown, /\*\*메모\*\*\n\n1\. \(가상 검토자, 2026-12-14 10:20\) 「첫 장 제목」 — 표지 확인 \/ 두 줄째\n2\. 「」 — 작성자 없는 메모\n$/)
    const plain = await parse(pptFile(buildStream(slides)))
    assert.ok(plain.success)
    assert.equal(plain.memos?.length, 2)
    assert.doesNotMatch(plain.markdown, /메모/)
  })

  it("___PPT10 이 아닌 꼬리표의 메모 꼴 레코드는 읽지 않는다", async () => {
    const r = await parse(pptFile(buildStream([{ shapes: [shape({ text: [OTHER, "본문"] })], tags: pp9Tags([comment({ text: "아님" })]) }])), { memos: true })
    assert.ok(r.success)
    assert.equal(r.memos, undefined)
  })
})

// ─── 링크·표·메모 검토 (r69) ─────────────────────────

describe("PPT 링크·표·메모 검토", () => {
  const hyperlinks = [{ id: 1, target: "https://a.example/" }, { id: 2, target: "https://b.example/" }]

  it("문단 6만 개에 링크 6만 개여도 문단마다 링크 목록을 다시 거르지 않는다", async () => {
    const n = 60_000
    const after = Array.from({ length: n }, (_, i) => [interactive(1), textRange(i * 2, i * 2 + 1)]).flat()
    const t0 = performance.now()
    const r = await md([{ shapes: [shape({ text: [OTHER, "가\r".repeat(n)], after })] }], undefined, { hyperlinks })
    const ms = performance.now() - t0
    assert.equal(r.blocks.length, n)
    assert.equal(r.blocks[n - 1].text, "[가](https://a.example/)")
    assert.ok(ms < budget(3_000), `${Math.round(ms)}ms`)
  })

  it("긴 문단 하나를 다 덮는 링크 범위 1만 개는 앞 범위가 이기고 글자마다 다시 칠하지 않는다", async () => {
    const len = 200_000, n = 10_000
    const after = Array.from({ length: n }, (_, i) => [interactive(i % 2 ? 2 : 1), textRange(0, len)]).flat()
    const t0 = performance.now()
    const r = await md([{ shapes: [shape({ text: [OTHER, "나".repeat(len)], after })] }], undefined, { hyperlinks })
    const ms = performance.now() - t0
    assert.equal(r.blocks.length, 1)
    assert.equal(r.blocks[0].text, `[${"나".repeat(len)}](https://a.example/)`)
    assert.ok(ms < budget(3_000), `${Math.round(ms)}ms`)
  })

  it("글상자에 글 atom 이 다시 오면 앞 글의 링크 범위를 새 글에 걸지 않는다(첨자·메타 글자 양식과 같다)", async () => {
    const after = [interactive(1), textRange(0, 2), chars("새 글"), interactive(2), textRange(2, 3)]
    const r = await md([{ shapes: [shape({ text: [OTHER, "옛 글"], after })] }], undefined, { hyperlinks })
    assert.equal(r.markdown.trim(), "새 [글](https://b.example/)")
  })

  it("표 그룹 안의 칸이 아닌 도형·안쪽 그룹의 글은 버리지 않고 표 뒤에 그리는 차례대로", async () => {
    const r = await md([{ shapes: [tableGroup([
      cell([0, 0, 10, 10], "왼"), shape({ text: [OTHER, "칸 밖 글"] }), group([shape({ text: [OTHER, "안쪽 그룹"] })]), cell([10, 0, 20, 10], "오른"),
    ])] }])
    assert.deepEqual(r.blocks.map(b => (b.type === "table" ? "표" : b.text)), ["표", "칸 밖 글", "안쪽 그룹"])
    assert.deepEqual(cellsOf(r), [[[["왼", 1, 1], ["오른", 1, 1]]]])
  })

  it("표 칸의 자동 번호 문단은 번호를 글 앞에(PPTX 표 칸과 같다)", async () => {
    const text = "준비물\r시약\r장갑"
    const numbered = shape({ anchor: [0, 0, 10, 10], text: [OTHER, text], style: styleOf(text, [[0, false], [0, true], [0, true]]), prop9: prop9([prop9Item([ANM_ALPHA_LC_PAREN_R, 1])]) })
    assert.deepEqual(cellsOf(await md([{ shapes: [tableGroup([numbered, cell([10, 0, 20, 10], "옆")])] }])), [[[["준비물\na) 시약\nb) 장갑", 1, 1], ["옆", 1, 1]]]])
  })

  it("표 칸의 글머리표 문단은 '- ' 를 글 앞에, 꺼진 문단은 그대로(PPTX 표 칸과 같다)", async () => {
    const text = "준비물\r시약\r장갑"
    const bulleted = shape({ anchor: [0, 0, 10, 10], text: [OTHER, text], style: styleOf(text, [[0, false], [0, true], [1, true]]) })
    assert.deepEqual(cellsOf(await md([{ shapes: [tableGroup([bulleted, cell([10, 0, 20, 10], "옆")])] }])), [[[["준비물\n- 시약\n- 장갑", 1, 1], ["옆", 1, 1]]]])
  })

  it("메모가 붙은 제목의 쪽 번호 자리는 제목 블록처럼 슬라이드 번호로", async () => {
    const title = shape({ ph: PT_TITLE, text: [TITLE, "1부 *"], after: [rec(0x0fd8, u32(3))] })
    const r = await md([{ shapes: [title], tags: pp10Tags([comment({ text: "확인" })]) }])
    // 이 픽스처의 DocumentAtom.firstSlideNumber 는 0
    assert.equal(r.markdown.trim(), "## 1부 0")
    assert.deepEqual(r.memos?.map(m => [m.anchor, m.blockIndex]), [["1부 0", 0]])
  })

  it("슬라이드 그림을 못 읽어 슬라이드 목록 글만 낼 때도 링크를 낸다", async () => {
    const r = await md([{ shapes: [], noDrawing: true, outline: [[BODY, "참고 사이트", undefined, [interactive(1), textRange(3, 6)]]] }], undefined, { hyperlinks })
    assert.ok(r.markdown.includes("참고 [사이트](https://a.example/)"), r.markdown)
  })
})
