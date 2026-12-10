/**
 * 기관팩 pack.json 모양 검사: 팩은 남이 준 파일일 수 있어 읽을 때 종류·글쓰기 프로필의 값 종류와 배열·목록 길이를 본다.
 * 상한은 pack build 가 만드는 값보다 넉넉하게 잡는다(글쓰기 프로필의 낱말 목록은 검수 시간이 낱말 수 × 원고 줄 수라 좁게).
 * 모르는 키는 그대로 두고(뒤 판이 더한 키), 검사를 통과한 원래 객체를 쓴다
 */

import { z } from "zod"
import { KordocError } from "../utils.js"

const MAX_KINDS = 16

const text = (max: number) => z.string().max(max)
const texts = (items: number, max = 200) => z.array(text(max)).max(items)
const count = z.number().int().min(0)
const share = z.number()
/** 키 몇 개짜리 수 목록(표기 버릇·종류별 비율) */
const tally = z.record(text(40), share).refine((o) => Object.keys(o).length <= 64, "항목이 64개를 넘습니다")

const range = z.object({ min: share, p10: share, median: share, p90: share, max: share })
const endingMix = z.object({ noun: share, num: share, ham: share, da: share, other: share, lines: count })
const structure = z.looseObject({
  docs: count,
  sections: z.array(z.object({ role: text(20), share, pos: share })).max(64),
  first: tally,
  last: tally,
  order: texts(64, 20),
})

const writing = z.looseObject({
  version: z.number(),
  samples: count,
  excluded: z.array(z.object({ index: count, signals: texts(32, 100) })).max(10_000),
  types: tally,
  structure,
  byType: z.record(text(20), structure).refine((o) => Object.keys(o).length <= 16, "문서 종류가 16개를 넘습니다"),
  counts: z.object({ L0: range, L1PerL0: range, L2PerL1: range }),
  endings: z.object({ L1: endingMix, L2: endingMix }),
  lead: tally,
  heads: z.object({ labelValue: share, paren: share, spacedLabel: share, parenP90: share.optional() }),
  notation: z.object({ yearQuote: tally, range: tally, eok: tally, refDash: tally.optional() }),
  phrases: texts(100, 100),
  aiWordsAbsent: texts(64, 40),
})

const kind = z.looseObject({
  template: text(64),
  samples: count,
  chosen: count,
  drift: texts(64),
  consensus: texts(64).optional(),
  roles: texts(64, 40),
  missing: texts(64, 40),
  agreement: z.array(share).max(10_000),
  leftover: texts(10_000, 1000),
  images: count,
  bandItem: text(40).nullable(),
  contactInTitle: z.boolean(),
  bareSyms: texts(64, 40),
  headBox: z.boolean().optional(),
  writing: writing.optional(),
})

const manifest = z.looseObject({
  kordocPack: z.number(),
  name: text(200),
  createdAt: text(64),
  kordocVersion: text(64),
  kinds: z.record(text(40), kind).refine((o) => Object.keys(o).length <= MAX_KINDS, `문서 종류가 ${MAX_KINDS}개를 넘습니다`),
  sources: z.array(z.object({ kind: text(40), sha256: text(64) })).max(10_000),
})

/** pack.json 값(JSON.parse 결과)의 모양을 보고 실패하면 KordocError. 형식 판(kordocPack) 비교는 부르는 쪽이 먼저 한다 */
export function checkPackManifest(raw: unknown): void {
  const r = manifest.safeParse(raw)
  if (r.success) return
  const issue = r.error.issues[0]
  const where = issue?.path.map(String).join(".").slice(0, 120) || "(맨 위)"
  throw new KordocError(`pack: pack.json 모양이 맞지 않습니다: ${where} ${issue?.message ?? ""}`.trim())
}
