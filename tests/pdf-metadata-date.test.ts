import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractPdfMetadata } from "../src/pdf/document-info.js"
import type { DocumentMetadata } from "../src/types.js"

describe("PDF 메타데이터 날짜 — ISO 8601 시간대 오프셋 보존", () => {
  it("Z 및 ±HH'mm' 시간대 오프셋을 ISO 8601 로 보존하고, 시간대 없는 날짜는 종전대로 유지한다", () => {
    const cases: Array<[raw: string, expected: string]> = [
      ["D:20250501143000+09'00'", "2025-05-01T14:30:00+09:00"],
      ["D:20250501053000Z", "2025-05-01T05:30:00Z"],
      ["D:20250501091500-05'30'", "2025-05-01T09:15:00-05:30"],
      ["D:20250501143000+09", "2025-05-01T14:30:00+09:00"],
      ["D:20250501143000", "2025-05-01T14:30:00"],
    ]

    for (const [raw, expected] of cases) {
      const md: DocumentMetadata = {}
      extractPdfMetadata({ CreationDate: raw, ModDate: raw }, md)
      assert.equal(md.createdAt, expected, raw)
      assert.equal(md.modifiedAt, expected, raw)
    }
  })
})
