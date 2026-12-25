import { z } from "zod"
import { MAX_SHEET_COLS, MAX_SHEET_ROWS, MAX_SHEETS } from "../xlsx/sheet-blocks.js"

export { MAX_SHEETS }

const text = z.string().nullish()
const uint = z.int().nonnegative()
const address = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/)
const range = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?$/)
const cell = z.tuple([
  z.int().min(1).max(MAX_SHEET_ROWS),
  z.int().min(1).max(MAX_SHEET_COLS),
  z.string().nullable(),
  z.object({
    kind: z.enum(["number", "date", "boolean", "error", "blank", "unsupported"]).optional(),
    raw: z.string().optional(),
    number_format_id: uint.optional(),
    effective_number_format_id: uint.optional(),
    formula: z.string().optional(),
  }).optional(),
])
const diagnostic = z.object({
  code: z.string(), severity: z.enum(["info", "warning", "error"]), message: z.string(), sheet_id: z.string().optional(),
})
const point = z.object({ index: uint, value: z.string() })
const sheet = z.object({
  id: z.string().min(1),
  name: z.string(),
  order: uint.max(MAX_SHEETS - 1),
  observed_bounds: range.nullable(),
  cells: z.array(cell),
  merges: z.array(range),
  hyperlinks: z.array(z.object({ range, target: text, location: text, display: text })),
  comments: z.array(z.object({ address, text: z.string(), author: text })),
  drawing_text: z.array(z.object({ paragraphs: z.array(z.string()) })),
  charts: z.array(z.object({
    title: text,
    series: z.array(z.object({ kind: z.string(), name: text, categories: z.array(point), values: z.array(point) })),
  })),
  diagnostics: z.array(diagnostic),
})

const workbook = z.object({
  schema_version: z.literal(1),
  format: z.literal("han_cell2010_binary"),
  extraction_status: z.enum(["complete_for_supported_scope", "partial"]),
  sheet_count: uint.max(MAX_SHEETS),
  sourceSheetCount: uint,
  core_properties: z.object({ title: text, creator: text, description: text, created: text, modified: text }).optional(),
  diagnostics: z.array(diagnostic),
  sheets: z.array(sheet).max(MAX_SHEETS),
}).refine(value => {
  if (value.sheet_count !== Math.min(value.sourceSheetCount, MAX_SHEETS)
    || value.sheet_count !== value.sheets.length
    || !value.sheets.every((sheet, order) => sheet.order === order)
    || new Set(value.sheets.map(sheet => sheet.id)).size !== value.sheet_count) return false

  const limits = value.diagnostics.filter(item => item.code === "sheet_limit_reached")
  return value.sourceSheetCount > value.sheet_count
    ? limits.length === 1 && limits[0].severity === "warning"
    : limits.length === 0
})

export const workerReply = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("success"), workbook }),
  z.object({ kind: z.literal("parse"), code: z.string().optional() }),
  z.object({ kind: z.literal("load") }),
])

export type Cell8Workbook = z.infer<typeof workbook>
export type Cell8Sheet = z.infer<typeof sheet>
