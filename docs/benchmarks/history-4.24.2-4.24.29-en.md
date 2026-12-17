# Benchmark details: 4.24.2 to 4.24.29

[Benchmark details: contents](../benchmarks-en.md)

## 4.24.29: HWP → HWPX conversion accuracy · patch emphasis · 2026-10-31

Benchmark metrics are the same as 4.24.28 (every `bench:gate` stage passes). HWP → HWPX conversion (`node bench/hwp2hwpx.mjs`, same reference set and scoring as 4.24.26):

| Metric | 4.24.28 | 4.24.29 |
| --- | --- | --- |
| Attribute match (232 pairs) | 0.99194 | **0.99214** |
| Exact matches | 14/232 | **69/232** |
| Part match (names of BinData and other parts, 264 pairs) | 0.82197 | **0.84091** |
| Text match (264 pairs) | 264/264 | 264/264 |

Forms that differed from the files Hangul saved were traced to fields in the HWP records and fixed: Hangul 2024's paragraph text direction (textDir, bit 3 of the paragraph shape's second attribute), merging paragraph shapes whose records are byte-identical, character units (CHAR) for odd margin and tab values, OLE BinData names, the memo extension part, border fill 0 references in older HWP files and more. The 95 reference files saved by Hangul 2022 have no textDir, which adds units there, but 55 reference files saved by Hangul 2024 differed only in it and so missed an exact match. The 10 documents affected by the changed forms were opened again in Hangul (Mac) next to the original HWP; page 1, the status bar and the multi-page view match.

The remaining 0.786% (41,309 units) is information the HWP does not hold. Counted by cause:

| Cause | Units |
| --- | --- |
| Fonts on the computer that saved the reference — localized font names (English↔Korean), substitutes for missing fonts, font type info | 13,107 |
| 34 reference HWPX files written by a tool other than Hangul (the rhwp editing engine) — their XML declaration and compression differ from Hangul's | 9,094 |
| Changes between saving the two files — char shape lists rebuilt, duplicated borders from pasted tables, edits | 8,986 |
| The Hangul version that saved the reference — Hangul 2022 writes no textDir (plus 2 files from early Hangul 2024 builds) | 6,791 |
| Values Hangul laid out again — paragraphs whose line layout was dropped, equation sizes, original image sizes filled only for images shown on screen | 2,975 |
| Meta tags from the saving session, object numbers Hangul assigned anew, change-tracking marks, a strikeout form found in one document only, and the like | 356 |

patch now applies emphasis marked on new text even when the original paragraph lacked that formatting, and keeps the formatting of text between several edits in one paragraph. Edit-kind experiment (one kind of edit on three text units per document, residual compared after parsing again, formatting included):

| Experiment | 4.24.28 | 4.24.29 |
| --- | --- | --- |
| HWPX inserting a bold word (117 documents · 265 edits) residual | 241 | **121** |
| HWPX two edits in one paragraph (227 edits) residual | 1 | **0** |
| HWP 5.x inserting a bold word (30 documents · 64 edits) residual | 115,442 (includes one stress-test document whose units were misaligned as a whole) | **14** |
| HWP 5.x two edits in one paragraph (54 edits) applied · residual | 52 · 4 | **54 · 0** |
| HWP 5.x table cell edits (24 documents, two cells each) append · replace a word · two edits | 83/93 · 58/75 · 36/61 | **93/93 · 74/75 · 59/61** |
| Same document parsed from HWP and HWPX (37 pairs) differing units | 118 | **98** |

## 4.24.28: formatting of appended text in patch · memos · 2026-10-31

Benchmark metrics are the same as 4.24.27 (every `bench:gate` stage passes). In the patch edit experiment (same method as 4.24.25) the number of applied edits is unchanged, and the verification residual — units that differ when the patched file is parsed again, formatting included — went down:

| Experiment | 4.24.27 | 4.24.28 |
| --- | --- | --- |
| HWPX text edits (117 documents · 540 edits) residual | 45 | **3** |
| HWP 5.x text edits (30 documents · 140 edits) residual | 8 (24 once the parser emits emphasis) | **4** |
| Wider HWP sample (138 documents · 605 edits) residual | 2 (37 once the parser emits emphasis) | **0** |
| HWP rewrites in the original formatting (98 rewrites) | 90 | **94** |
| Same document parsed from HWP and HWPX (37 pairs), differing units | 390 | **118** |

The residual dropped because text appended after a bold or superscript run no longer inherits that formatting — it is inserted with the formatting its Markdown shows. The low 4.24.27 HWP residuals came from the HWP parser not emitting bold, which hid formatting differences; with emphasis now emitted they read 24 and 37, and this release brings them down to 4 and 0. Of the 7 that remain, 5 (2 HWPX, 3 HWP) are a word appended to a short title written with even letter spacing ("재 무 상 태 표"), which the parser reads back joined as evenly spaced text; 1 HWPX residual is a table caption (captions are edited by finding the original text, without matching formatting); and 1 HWP residual is a stress-test document of 115,000 paragraphs that repeat the same four, which hits the 500,000-record reader limit and reads one more trailing paragraph after the edit. Except for the caption, the document changes as intended.

## 4.24.27: patch edit coverage · HWP form filling · 2026-10-31

Benchmark metrics are the same as 4.24.26 (every `bench:gate` stage passes — only the patch and form-filling paths changed). The patch edit experiment (same method as 4.24.25):

| Experiment | 4.24.26 | 4.24.27 |
| --- | --- | --- |
| HWPX text edits (117 documents · 540 edits) | 539 | **540** |
| HWPX table cell edits (117 documents · 467 edits, 195 empty cells) | 465 | **467** |
| HWP 5.x text edits (30 documents · 140 edits) | 132 | **140** |

The wider sample (138 HWP documents · 605 edits) reaches 600 — the remaining 5 are in a distribution-only document, refused by design.

Rewrites for edits that cannot be applied in place (paragraph insertion or deletion in HWP and the like, `.rewrite.hwpx`) now apply the edits to the HWPX converted from the HWP with formatting intact. In an experiment editing 5 text units and inserting and deleting a paragraph in 101 HWP documents, of 98 rewrites: applied in the original's formatting 0 → **90**, rewritten from the original as a template 0 → 8, kordoc default formatting 98 → 0.

## 4.24.26: HWP → HWPX conversion · 2026-10-31

New measurement for converting HWP 5.x to HWPX with formatting preserved (`kordoc to-hwpx`, MCP `convert_to_hwpx`): `node bench/hwp2hwpx.mjs`, with a no-regression gate in `bench:gate`.

- Ground truth: documents Hangul saved as both .hwp and .hwpx. Only same-name pairs of the same revision (identical Hangul preview text) whose HWPX was saved by Hangul are used — HWPX files produced by another conversion tool (853) are excluded by a rule fixed before looking at results. 264 pairs; attribute comparison uses the 232 pairs in the Hangul 2020+ format (xmlVersion 1.5).
- Scoring: header, section and master-page XML trees are compared node by node; the share of attribute values and text nodes that match (missing or extra nodes count in the denominator).

| Metric | Result |
| --- | --- |
| Attribute match (232 pairs) | **0.99194** (header 0.98193 · section 0.99763) |
| Text match (264 pairs) | **264/264** |
| Exact match | 14/232 |

Most remaining differences are information the HWP does not hold — the Hangul version that saved the reference (textDir written only by Hangul 2024, the level-8 heading form), font substitution on the machine Hangul ran on, and edits between the two saves. 80 documents were opened side by side in Hangul (Mac) as the original HWP and the converted HWPX (page 1, the status-bar page/character/section counts, a multi-page view): all open, and every document that differed was fixed until it matched (one very large document was captured before pagination finished and left out).

The patch edit experiment's HWP 5.x text edits rise from 123 to **132**/140 now that paragraphs with tabs or fields are edited byte by byte. Other benchmark metrics are the same as 4.24.25.

## 4.24.25: patch edit coverage · 2026-10-30

Benchmark metrics are the same as 4.24.24 (only the patch and password-render paths changed). How many edits patch applies in place was measured separately on the corpus: per document, a word appended to five text units, or two cells changed per table unit (a word appended to a text cell, an empty cell filled).

| Experiment | 4.24.24 | 4.24.25 |
| --- | --- | --- |
| HWPX text edits (117 documents · 540 edits) | 487 | **539** |
| HWPX table-cell edits (117 documents · 467 edits, 195 empty cells) | 455 | **465** |
| HWP 5.x text edits (30 documents · 140 edits) | 111 | **123** |

The remaining HWP 5.x misses are paragraphs with control characters (tabs, fields) in the middle of the text and paragraph insertion or deletion (not supported for HWP 5.x). When edits remain unapplied, the MCP tool and CLI also write a rewrite in the original's formatting (`.rewrite.hwpx`).

### Reading the OCR table score

OCR table ground truth is the same PDF's text layer read by the kordoc parser, so it includes cell boundaries and layout frames that are not visible on the page. Of the 33 tables missed as of 4.24.24, about 20 have no visual evidence to match (dense ground-truth grids of statutory forms 14 · table-of-contents and layout frames about 6 · boxes without rules 3 · empty indent columns in budget tables about 2). Actual OCR errors (cell assignment, header rows, merged columns) account for about 8. Scoring stays identical to the public release (HF `Chrisryugj/kordoc-ocr-bench`) and is not changed.

## 4.24.24: OCR tables and rendering · 2026-10-30

Every benchmark was compared document by document against 4.24.23 with the same corpora and scorers (rounds 255–260; suite x258 had no per-document decrease in any stage, and after the OCR ruling fix x259 had one degraded-input decrease — see the changelog notes). Rendering text runs and images were compared document by document on the Hancom PDF pairs, including documents with fewer than 20 runs.

| Metric | 4.24.23 | 4.24.24 |
| --- | --- | --- |
| OCR table structure match · cell F1 | 33/67 · 0.5899 | **34/67 · 0.5904** |
| Render page-count match | 1,507 / 1,565 | **1,508 / 1,565** |
| Render text position (±1.5pt) | 106,818 / 111,423 | **106,904 / 111,480** (5 documents up, 0 down; 1 newly measured document 57/57) |
| Render image position (±2pt) | 4,169 / 4,259 | **4,213 / 4,300** (1 newly measured document 41/41) |
| PDF text · tables · statute annexes · ODL · HWPX · round trip · generation · OCR characters | — | unchanged |

## 4.24.23: PDF tables, OCR tables and rendering · 2026-10-30

Every benchmark was compared document by document against 4.24.22 with the same corpora and scorers (rounds 245–254; suites x245 and x252 had no per-document decrease in any stage). Rendering text runs and images were compared document by document on the Hancom PDF pairs.

| Metric | 4.24.22 | 4.24.23 |
| --- | --- | --- |
| Statute annex PDF table exact match · cell F1 | 342/346 (98.84%) · 0.99778 | **343/346 (99.13%) · 0.99789** |
| OCR table structure match · cell F1 | 31/67 · 0.5850 | **33/67 · 0.5899** |
| Render text position (±1.5pt) · image position (±2pt) | 106,790 / 111,423 · 4,167 / 4,259 | **106,818 / 111,423 · 4,169 / 4,259** (0 down) |
| Render page count · PDF text · tables · ODL · HWPX · round trip · generation · OCR characters · degraded input | — | unchanged |

The OCR table gain 31 → 33 comes from the text-layer unit-line fix: OCR table ground truth is the same parser's text layer, so the caption row dropped out of two Goesan budget tables on the reference side and now matches the OCR output. The fix did not change PDF text, table, annex or ODL results.

## 4.24.22: OCR tables and rendering · 2026-10-30

Every benchmark was compared document by document against 4.24.21 with the same corpora and scorers (rounds 238–247; suite x239e had no per-document decrease in any stage). Rendering was compared document by document on the Hancom PDF pairs.

| Metric | 4.24.21 | 4.24.22 |
| --- | --- | --- |
| OCR table structure match · cell F1 | 26/67 · 0.5759 | **31/67 · 0.5850** |
| Render text position (±1.5pt) | 106,570 / 111,416 | **106,790 / 111,423** (5 documents up, 0 down) |
| Render page-count match · image position | 1,507 · 4,167 / 4,259 | unchanged |
| PDF text · tables · statute annexes · ODL · HWPX · round trip · generation · OCR characters · degraded input | — | unchanged |

Of the 10 documents scoring 0 on render text position, 7 are Hancom PDFs whose whole page was shifted uniformly at print time (9.4–12pt in both directions) and 1 was printed at 70% scale. Scoring is unchanged and these are recorded as a measurement limit. The 58 remaining page-count mismatches are 14 render failures (13 HWP5 files with a .hwpx extension and 1 distribution-encrypted HWPX), about 31 PDFs printed two pages per sheet, and about 13 others.

## 4.24.21: rendering · 2026-10-29

Every benchmark was compared document by document against 4.24.20 with the same corpora and scorers (rounds 226–235; rejected 226, 227, 232, 234). Render text position is measured only on documents whose page count matches the PDF, so documents whose page counts now match enter the denominator.

| Metric | 4.24.20 | 4.24.21 |
| --- | --- | --- |
| Render page count match · mismatch · render failure (1,565 pairs) | 1,505 · 46 · 14 | **1,507 · 44 · 14** |
| Render text position (±1.5pt) | 100,019 / 105,145 | **106,570 / 111,416** (4 existing documents up, 0 down, 3 newly measured) |
| Render image position (±2pt) | 4,149 / 4,240 | **4,167 / 4,259** |
| PDF text · tables · statute annexes · ODL · HWPX · round trip · generation · OCR · degraded input | — | unchanged |

One measurement exception: another saved copy of the same textbook went from 46 to 47 pages (PDF 46). Its cache creates an empty page that the same-edition PDF re-laid away; its page count had only matched by accident because trailing empty sections were dropped. Most remaining page-count mismatches are press-release PDFs printed two pages per landscape A4 sheet, PDFs that add or omit pages not in the HWPX (statistical table bundles, a later section), and editions Hancom re-laid when printing.

## 4.24.20: rendering · 2026-10-29

Compared document by document against 4.24.19 with the same corpora and scorers across the full suite (rounds 206–225; 206–219, 221 and 223 rejected). No document decreased.

| Metric | 4.24.19 | 4.24.20 |
| --- | --- | --- |
| Render page count match · mismatch · render failure (1,565 pairs) | 1,504 · 47 · 14 | **1,505 · 46 · 14** |
| Rendered text position (±1.5pt) | 100,015 / 105,137 | **100,019 / 105,145** |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation · OCR · degraded input | — | unchanged |

Documents whose page counts still differ now overlap far less: a regulatory impact report went from 116 to 66 pages (PDF 64), another from 142 to 155 (PDF 156), and a document drawn off the page from 2 to 6 pages (PDF 5).

## 4.24.19: rendering · 2026-10-29

Compared document by document against 4.24.18 with the same corpora and scorers across the full suite (rounds 196–205; 196, 197, 199, 200 and 205 rejected). Rendered text position counts only documents whose page count matches the PDF, so documents whose page counts now match add to the denominator.

| Metric | 4.24.18 | 4.24.19 |
| --- | --- | --- |
| Render page count match · mismatch · render failure (1,565 pairs) | 1,492 · 56 · 17 | **1,504 · 47 · 14** |
| Rendered text position (±1.5pt) | 97,156 / 101,352 | **100,015 / 105,137** (3 existing documents up, none down; 8 newly measured) |
| Rendered image position (±2pt) | 4,149 / 4,240 | 4,149 / 4,240 |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation · OCR · degraded input | — | unchanged |

The 14 render failures are 13 HWP 5.x files with an .hwpx extension and one encrypted document. Page-count mismatches include PDFs printed two pages per landscape A4 sheet.

## 4.24.18: rendering · 2026-10-29

Compared document by document against 4.24.17 with the same corpora and scorers across the full suite (rounds 186–195; 190, 191, 192 and 195 rejected). Render layout is now measured on every paired PDF (1,565 Hancom PDFs that have an .hwpx of the same name); the earlier README figure (4.24.14, 90,840 text runs) covered only some folders, so its rate is not directly comparable. 4.24.17 and 4.24.18 were measured the same way.

| Metric | 4.24.17 | 4.24.18 |
| --- | --- | --- |
| Rendered text position (±1.5pt) | 96,993 / 101,309 | **97,156 / 101,352** (12 documents up, none down; 43 more pairs where page counts now match) |
| Rendered image position (±2pt) | 4,148 / 4,240 | **4,149 / 4,240** |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation · OCR · degraded input | — | unchanged |

Reproduce with `python3 bench/layout/pdf-spans.py spans.json <paired PDFs…>` → `node_modules/.bin/tsx bench/layout/textpos.mts spans.json`; images with `pdf-imgs.py` and `imgpos.mts`.

## 4.24.17: OCR · 2026-10-29

Compared document by document against 4.24.16 with the same corpora and scorers across the full suite (rounds 172–185; 174, 175 and 182 rejected). The only decreases are the character precision of one OCR document (its CER improved) and one page of the blur degraded-input set, both listed under measurement exceptions in the CHANGELOG.

| Metric | 4.24.16 | 4.24.17 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.02499 · 0.05628 | **0.02442 · 0.05583** |
| OCR character recall · precision | 0.99266 · 0.99544 | **0.99318 · 0.99557** |
| Degraded-input OCR CER (clean · skew +1° · −2° · +3°) | 0.0394 · 0.0487 · 0.0547 · 0.0555 | **0.0386 · 0.0467 · 0.0535 · 0.0527** |
| Degraded-input OCR CER (noise · blur · 150 dpi · JPEG · scan) | 0.0485 · 0.0550 · 0.0445 · 0.0450 · 0.0693 | **0.0472 · 0.0522 · 0.0438 · 0.0439 · 0.0668** |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation · rendering | — | unchanged |

## 4.24.16: OCR · 2026-10-28

Compared document by document against 4.24.15 with the same corpora and scorers across the full suite (rounds 162–171; 165, 169, 170 and 171 rejected). The only decrease is one page of the scan degraded-input set (web051, listed under measurement exceptions in the CHANGELOG).

| Metric | 4.24.15 | 4.24.16 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.02546 · 0.05665 | **0.02499 · 0.05628** |
| OCR character recall · precision | 0.99233 · 0.99525 | **0.99266 · 0.99544** |
| Degraded-input OCR CER (clean · blur · JPEG · noise · scan) | 0.0397 · 0.0551 · 0.0452 · 0.0486 · 0.0692 | **0.0394 · 0.0550 · 0.0450 · 0.0485** · 0.0693 |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation · rendering | — | unchanged |

## 4.24.15: OCR · 2026-10-28

Compared document by document against 4.24.14 with the same corpora and scorers across the full suite (rounds 151–161; 151 and 158 rejected). The only decrease is one page of the noise degraded-input set (web051, listed under measurement exceptions in the CHANGELOG).

| Metric | 4.24.14 | 4.24.15 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.02596 · 0.05713 | **0.02546 · 0.05665** |
| OCR character recall · precision | 0.99190 · 0.99504 | **0.99233 · 0.99525** |
| Degraded-input OCR CER (clean · blur · JPEG · scan · noise) | 0.0405 · 0.0554 · 0.0455 · 0.0694 · 0.0485 | **0.0397 · 0.0551 · 0.0452 · 0.0692** · 0.0486 |
| PDF word-boundary F1 | 0.99066 | **0.99067** |
| PDF tables · statute annexes · ODL · HWPX · round trip · generation · rendering | — | unchanged |

## 4.24.14: OCR and rendering · 2026-10-28

Compared document by document against 4.24.13 with the same corpora and scorers across the full suite (rounds 141–150; 144 rejected). No decreases. Rendered text position uses the same measurement (Hancom PDF pair text runs).

| Metric | 4.24.13 | 4.24.14 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.02630 · 0.05740 | **0.02596 · 0.05713** |
| OCR character recall · precision | 0.99155 · 0.99480 | **0.99190 · 0.99504** |
| Degraded-input OCR CER (clean · blur · JPEG · scan) | 0.0409 · 0.0555 · 0.0457 · 0.0697 | **0.0405 · 0.0554 · 0.0455 · 0.0694** |
| Rendered text position (same measurement) | 87,577/90,840 | **87,643/90,840** |
| PDF text · PDF tables · statute annexes · ODL · HWPX · round trip · generation | — | unchanged |

## 4.24.13: OCR, PDF and agency packs · 2026-10-27

Compared document by document against 4.24.12 with the same corpora and scorers across the full suite (rounds 132–138; 131, 139 and 140 rejected). The eight decreases are listed in the CHANGELOG (measurement exceptions): order changes inside false tables, soft hyphens deleted by the ground truth or reference extractors, and decorative heading order. Agency-pack reproduction comes from bench/pack-repro.mjs (leave-one-out packs, docs/agency-pack-en.md).

| Metric | 4.24.12 | 4.24.13 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.02806 · 0.05913 | **0.02630 · 0.05740** |
| OCR character recall · precision | 0.99141 · 0.99451 | **0.99155 · 0.99480** |
| Degraded-input OCR CER (clean · blur · JPEG · scan) | 0.0429 · 0.0586 · 0.0460 · 0.0726 | **0.0409 · 0.0555 · 0.0457 · 0.0697** |
| PDF text recall · precision · reading order | 0.99881 · 0.99677 · 0.99309 | **0.99883 · 0.99678 · 0.99312** |
| ODL overall (default · best options) | 0.96370 · 0.97512 | **0.96374 · 0.97516** |
| Agency-pack reproduction of unseen documents (Seoul plans · Gwangyang style 1 · Gwangyang notices) | plain preset 68.3% · 77.1% · 58.3% | **74.3% · 94.5% · 71.1%** |
| PDF tables · statute annexes · HWPX · round trip · generation · rendering | — | unchanged |

## 4.24.12: OCR · 2026-10-27

Compared document by document against 4.24.11 with the same corpora and scorers for OCR, degraded-input OCR and ODL OCR (rounds 121, 127–130). The full suite was rerun to confirm PDF text, PDF tables, statute annexes, HWPX, round trip, generation and rendering are unchanged. One exception is listed in the CHANGELOG (measurement exceptions).

| Metric | 4.24.11 | 4.24.12 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.03055 · 0.06215 | **0.02806 · 0.05913** |
| OCR character recall · precision | 0.99121 · 0.99418 | **0.99141 · 0.99451** |
| OCR table structure match · cell F1 | 25/67 · 0.5664 | **26/67 · 0.5759** |
| Degraded-input OCR CER (clean · blur · JPEG · scan) | 0.0475 · 0.0630 · 0.0503 · 0.0730 | **0.0429 · 0.0586 · 0.0460 · 0.0726** |
| PDF text · tables · statute annexes · ODL · HWPX · round trip · generation · rendering | — | unchanged |

## 4.24.11: OCR, rendering and generation · 2026-10-27

Compared document by document against 4.24.10 on the same corpora and scorers: OCR, degraded inputs and ODL OCR (rounds 115, 116, 118, 119), rendered text and image positions and page counts (112), and generation fidelity and round trip (113). PDF text, table and annex code is unchanged. The two exceptions are listed in the changelog.

| Metric | 4.24.10 | 4.24.11 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.03096 · 0.06255 | **0.03055 · 0.06215** |
| OCR character recall | 0.99100 | **0.99121** |
| Degraded-input OCR CER (clean · blur · JPEG · scan) | 0.0476 · 0.0631 · 0.0504 · 0.0730 | **0.0475 · 0.0630 · 0.0503 · 0.0730** |
| Rendered text position (same measurement) | 87,546/90,840 | **87,577/90,840** |
| Generation fidelity (mean of 5) | 0.80596 | **0.80681** |
| PDF text · tables · statute annexes · ODL · round trip · image position · page count | — | unchanged |

## 4.24.10: security, OCR and PDF · 2026-10-26

Compared document by document against 4.24.9 on the same corpora and scorers for OCR, degraded inputs, PDF text and tables, statute annexes and ODL (no regressions; HWPX, round-trip, generation and rendering code is unchanged). This release fixes the vulnerable demo lockfile and the Java SDK build-file name that blocked the government GitLab mirror, plus OCR leading bullets (▣, ❐, ‣), Roman numerals read as a vertical bar and date-final periods, and PDF vertical-writing 、。, gradient backgrounds taken as rules and CJK–Latin autospacing.

| Metric | 4.24.9 | 4.24.10 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.03128 · 0.06278 | **0.03096 · 0.06255** |
| OCR character recall | 0.99064 | **0.99100** |
| Degraded-input OCR CER (clean · skew +1 · noise · blur · JPEG · scan) | 0.0481 · 0.0557 · 0.0530 · 0.0635 · 0.0508 · 0.0734 | **0.0476 · 0.0553 · 0.0526 · 0.0631 · 0.0504 · 0.0730** |
| PDF text precision · word-boundary F1 | 0.99676 · 0.99064 | **0.99677 · 0.99066** |
| PDF table content NED | 0.98794 | **0.98795** |
| Statute annexes · ODL · HWPX · round-trip · generation · rendering | — | unchanged |

## 4.24.9: table borders, OCR and PDF tables · 2026-10-26

Same corpora and scorers as 4.24.8; every suite benchmark compared per document (no regressions). Fixes double rules on every row of tables built from a template or grown by patch (round-trip and generation benchmarks unchanged — borders are not scored, so regression tests pin them), leading ○ bullets the OCR recognizer dropped, and PDF tables split across pages swallowing the next page's first row.

| Metric | 4.24.8 | 4.24.9 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.03140 · 0.06290 | **0.03128 · 0.06278** |
| OCR character recall | 0.99052 | **0.99064** |
| Degraded-input OCR CER (clean · noise · blur · JPEG · scan) | 0.0483 · 0.0540 · 0.0638 · 0.0517 · 0.0738 | **0.0481 · 0.0530 · 0.0635 · 0.0508 · 0.0734** |
| PDF table structure · cell F1 · content NED | 0.98198 · 0.99187 · 0.98767 | **0.98241 · 0.99193 · 0.98794** |
| PDF text · statutory annexes · HWPX · ODL · round trip · generation · rendering | — | unchanged |

## 4.24.8: security, OCR and PDF · 2026-10-26

Same corpora and scorers as 4.24.7; every suite benchmark compared per document (rendering measured for text, images and page counts — unchanged). This release brings known dependency vulnerabilities to zero (zod 4 — the input schemas and validation of all 18 MCP tools are unchanged), fixes two OCR cases (leading ring bullets read as digits, 「 touching the next character) and PDF tables clipped only in their header cells. One regression: table content NED of the rice/pepper statistics document 0.92767 → 0.92732 (the header text now sits in the 7-column grid and is one cell off the reference's 9-column merged cells; the same document's reading order went 0.99784 → 1 and its two phantom tables are gone).

| Metric | 4.24.7 | 4.24.8 |
| --- | --- | --- |
| `npm audit` (clone + `npm ci` · fresh npm install) | 6 · 2 | **0 · 0** |
| OCR CER (fair · strict) | 0.03274 · 0.06419 | **0.03140 · 0.06290** |
| OCR character recall · precision · table structure (67 tables) | 0.99043 · 0.99400 · 25 | **0.99052 · 0.99404** · 25 |
| Degraded-input OCR CER (clean · 1° skew · noise · blur · 150dpi · scan) | 0.0509 · 0.0585 · 0.0566 · 0.0663 · 0.0553 · 0.0764 | **0.0483 · 0.0559 · 0.0540 · 0.0638 · 0.0528 · 0.0738** |
| PDF reading order | 0.99307 | **0.99309** |
| PDF tables · statutory annexes · HWPX · ODL 200 documents · rendering | — | unchanged |

## 4.24.7: template generation, HWPML and OCR · 2026-10-26

Same corpora and scorers as 4.24.6. This release fixes three OCR cases (background pattern read as characters at line ends, numeric columns merged into the header row, hyphens and dashes decided by stroke length), template generation and HWPML reading. Template detection was compared against the previous release on 3,105 corpus HWPX files: 4 changed, all of them a table-of-contents box previously taken as the summary box. The other benchmarks pass the release gate (`bench:gate`).

| Metric | 4.24.6 | 4.24.7 |
| --- | --- | --- |
| OCR CER (fair · strict) | 0.03321 · 0.06461 | **0.03274 · 0.06419** |
| OCR character recall · table structure (67 tables) | 0.99019 · 25 | **0.99043** · 25 |

## 4.24.6: rounds 81–90 on OCR, PDF, rendering and HWPX · 2026-10-25

Measured again on the 4.24.5 corpora and scorers (every suite benchmark compared per document; rendering measured by text runs, images and page counts). The rendered-text denominator grows from 90,762 to 90,906 because page numbers that now follow page-number restarts pair with the Hancom PDF page numbers. Round 89 (whitespace in indented HWPX XML) changes the HWPX parse used as the PDF-text reference: that document (issue2019 form) gains reference text from 6,960 to 9,219 characters, so its recall and word-boundary F1 rise and its reading order falls from 0.904 to 0.871 while the PDF output is unchanged.

| Metric | 4.24.5 | 4.24.6 |
| --- | --- | --- |
| PDF text recall · precision · order · word F1 (744 pairs) | 0.99880 · 0.99676 · 0.99302 · 0.99055 | **0.99881** · 0.99676 · **0.99307** · **0.99064** |
| PDF tables structure · cell F1 · content NED (2,331 tables) | 0.98198 · 0.99187 · 0.98767 | unchanged |
| Statute annex PDF tables · cell F1 · equations | 342/346 · 0.99778 · 11/11 | unchanged |
| HWPX cell match · content NED (2,424 documents) | 1 · 1 | unchanged |
| OCR CER (fair · strict) | 0.04085 · 0.07996 | **0.03321 · 0.06461** |
| OCR tables matched · structure · cell F1 (67 tables) | 52 · 24 · 0.5538 | 52 · **25** · **0.5663** |
| Degraded-input OCR CER (clean · skew+3 · blur · scan) | 0.0554 · 0.0685 · 0.0745 · 0.0831 | **0.0514 · 0.0638 · 0.0665 · 0.0766** |
| Degraded-input OCR table cell F1 (clean · scan) | 0.5774 · 0.4382 | **0.5892 · 0.4464** |
| Rendered text position · image position · page count | 87,509/90,762 · 4,019/4,107 · 1,154/1,159 | **87,620/90,906** · 4,019 · 1,154 |
| opendataloader-bench 200 docs (default · best · ocr) | 0.96370 · 0.97512 · 0.96524 | unchanged |

| Round | Fix | Change |
| --- | --- | --- |
| 81 | PDF: four-glyph vertical side tabs inside the outer 12% page band | PDF reading order +0.00005 (two false tables in the handbook) |
| 82 | OCR: join header-band top edges split into cells by white gaps; extend in-band dividers to the band top | OCR table exact 24 → 25 |
| 83 | OCR and PDF: unruled sub-rows of budget statements (expense codes and calculation lines) | OCR CER 0.04085 → 0.03416; all nine degraded variants improve |
| 86 | Rendering: page-number restarts (`hp:newNum`) | rendered text position +111 (12 documents) |
| 88 | OCR: horizontally overlapping OCR boxes are neither one line nor a superscript | OCR CER 0.03416 → 0.03321 |
| 89 | HWPX: whitespace between runs in indented XML is not text | reference-side change, see above |

Tried and not shipped: keeping OCR unit lines out of tables (a table whose two-row header had matched row numbers by chance lost cell F1), capping or walling off OCR baseline snapping (similar or better overall CER but many documents fell), and joining page-break paragraphs across a table at the top of the next page (target unchanged, another document fell).

## 4.24.5: rounds 71–79 on PDF, OCR and parsers · 2026-10-25

Re-measured with the same corpus as 4.24.4 (full suite, compared per document). Rendering and reflow code did not change, so rendered text 87,509/90,762, images 4,019/4,107, page counts 1,154/1,159 and reflow stay the same. **Scoring change** (round 71): the HWPX reference units also place a below-table caption after the table cells. Part of the PDF reading-order gain below (+0.0001, seven documents up, and the Ebola press note 1 → 0.990) comes from that reference change, not from PDF output.

| Metric | 4.24.4 | 4.24.5 |
| --- | --- | --- |
| PDF text recall · precision · order · word F1 (744 pairs) | 0.99879 · 0.99670 · 0.99247 · 0.99049 | 0.99880 · 0.99676 · **0.99302** · 0.99055 |
| PDF table structure · cell F1 · content NED (2,331 tables) | 0.98198 · 0.99222 · 0.98760 | 0.98198 · 0.99187 · 0.98767 |
| Annex PDF equations · phantom text | 7/11 · 0.00045 | **11/11** · 0.00031 |
| HWPX cell exact · content NED (2,424 documents) | 0.99998 · 0.99996 | **1 · 1** |
| OCR tables matched · exact · cell F1 (67 tables) | 51 · 21 · 0.5432 | **52 · 24 · 0.5538** |
| OCR CER (fair · strict) | 0.04085 · 0.08296 | 0.04085 · **0.07996** |
| Degraded OCR table cell F1 (clean) · CER (blur · jpeg50) | 0.5563 · 0.0751 · 0.0588 | **0.5774** · 0.0745 · 0.0581 |
| ODL 200 documents (default · best · ocr) | 0.96367 · 0.97512 · 0.96521 | 0.96370 · 0.97512 · 0.96524 |

The PDF table cell F1 and one fewer matched table come from a single document printed by rhwp through cairo (75544, not a Hancom PDF): a 3×3 false match carrying a garbage header row is gone. The one content-NED drop (a regulatory-impact nested table) comes from round 74's change to the HWPX reference parse.

| Round | Fix | Change |
| --- | --- | --- |
| 71 | HWPX·HWP: below-table captions after the table (with the scoring change) | HWPX score: 2 documents up |
| 72 | PDF: fraction bars drawn as lines, and body-font numerators under equation-font bars, become `$\frac{}{}$` | annex equations 7 → 11/11 |
| 73 | PDF·OCR: bridge a broken vertical rule only when every cell between the broken columns holds text | OCR table exact 21 → 22 |
| 74 | Captions stay with the table band left after unwrapping an invisible frame | HWPX cell exact and content NED 100% |
| 75 | PDF: monospace word-per-item lines are not borderless-table rows; footers carrying a rule-glyph strip are stripped; a ruled and an unruled table are not joined across pages | PDF reading order +0.00047 |
| 76 | PDF: overprinted digits (overflowing table-of-contents page numbers such as "175") keep stream order | exam precision 0.964 → 0.971 |
| 77 | OCR·PDF: sub-rows stacked without rules (three+ columns with the same three+ line count) split into rows | OCR table cell F1 +0.0024 |
| 78 | OCR: no `<u>` underline markup on OCR text (plain-text contract) | ODL +0.00003 |
| 79 | OCR: faint white dividers inside a coloured header band become cell boundaries | OCR table exact 22 → 24 |

Tried and left out: bottom-aligned baselines from font descent (no effect — Malgun Gothic was already within 1.5pt), merging spurious PDF row boundaries (one-row box tables are outside the scored set; handbook tables −1), applying the overprint grouping to 1pt neighbours (flips the HL₂ subscript), and two-block-thick band dividers (tables weld further on the skew+3 input, CER 0.080 → 0.107).

## 4.24.4: ten rounds on rendering and PDF · 2026-10-24

Re-measured with the same corpus and scorers as 4.24.3. Rounds 61–68 and 70 change rendering only; round 69 changes only PDF cell-edge detection. **Measurement change**: rendered text positions are now measured with our run start moved past a leading figure-width space (U+2005 — the PDF prints no glyph there). On the same code this measurement-side correction moves 87,360/90,696 to 87,434/90,762; the 4.24.3 figures below were re-measured on the new basis (87,215/90,692 on the old one). The only document whose rendered text positions went down is the 2025 administrative handbook (−3, saved by Hangul 2024 and printed by 2022, so its line breaks differ), and no document gained a new page-count mismatch. Round 69 was checked per document against the 4.24.3 suite for PDF text, tables and annexes: no document went down. Rules were derived only from pairs whose PDF was printed by the same Hangul version that saved the file (round 70's pair has no version in its PDF metadata, but all 24 of its text runs are within 1.5pt).

| Metric | 4.24.3 | 4.24.4 |
| --- | --- | --- |
| Rendered text runs within 1.5pt (Hancom PDF pairs, new basis) | 87,289/90,758 | 87,509/90,762 |
| Rendered images within 2pt · pair documents with matching page count | 4,017/4,107 · 1,154/1,159 | 4,019/4,107 · 1,154/1,159 |
| Reflow: all line starts match, multi-line paragraphs (12 folders) | 24,941/25,187 | same |
| PDF table structure match · cell F1 (708 pairs · 2,331 tables) | 0.98155 · 0.99179 | 0.98198 · 0.99222 |
| PDF text, annexes, ODL 200 documents, OCR | — | same |

| Round | Change | Change in counts |
| --- | --- | --- |
| 61 | Overfull non-justified lines in paragraphs with a minimum space width also shrink their spaces to fit (replaced by the round 68 rule) | text +104 |
| 62 | Rows at the page bottom of cell-split tables are checked with the row bottom plus the table's outer bottom margin | text +12 |
| 63 | When the last row is fitted to the table height, merged cells reaching the last row may shrink too if their content fits | text +2 |
| 64 | Cell heights grown by floating objects include the object's outer bottom margin | text +29 |
| 65 | Documents whose KoPub font entries list a substitute font are drawn with the substitute's widths when the saved line breaks of the leading sections clearly match it | text +10 |
| 66 | Justified lines that start with a control (field begin, object anchor) also stretch the spaces after it | text +16 |
| 67 | Overfull justified lines shrink spaces to at most 20% of their width and spread the rest evenly over the other glyphs | text +26 |
| 68 | The round 67 rule applies to every overfull line regardless of alignment and minimum space width | text +23 |
| 69 | PDF: a single solid rule that leaves more than 2pt of a cell edge uncovered at one end belongs to the neighbouring cell, not this edge | PDF table exact +0.00043 |
| 70 | Top-and-bottom objects anchored in a line carried to the top of the next page stay on the earlier page where that line would have continued (previous line end + line spacing) | images +2 |

Rounds 61–64 were measured on the old basis, round 65 onwards on the new one.

Tried and not adopted: stretching leading spaces of justified lines too (−977); drawing every KoPub document with the substitute font (+585, but that depends on the fonts of the PC that printed the PDF, which the saved file cannot tell); lowering the PDF cell-edge gap limit from 3 to 1.6pt (handbook table exact 95 → 80 — double and thick rules are inset 1.1–1.9pt at corners); skipping footer tables that hold only a page number when joining tables across pages (one table that should join does, but two separate tables are glued, −1); turning off the string-level even-spacing cleanup for PDF body lines (word F1 +0.0001, but six documents went down).

## 4.24.3: ten rounds on rendering and PDF · 2026-10-24

Re-measured with the same corpus and scorers as 4.24.2. Rounds 51–58 and 60 change rendering only; round 59 changes only PDF cross-page table joining. No round lowered rendered text positions in any document (full per-document comparison) and no document gained a new page-count mismatch. Round 59 was checked per document against the 4.24.2 suite for PDF text, tables, annexes and ODL (default, best, OCR): no document went down. Rules were derived only from pairs whose PDF was printed by the same Hangul version that saved the file. From round 51 inherited odd/even master pages are drawn, so more text and images are compared and the denominators grew.

| Metric | 4.24.2 | 4.24.3 |
| --- | --- | --- |
| Rendered text runs within 1.5pt (Hancom PDF pairs) | 86,954/90,550 | 87,215/90,692 |
| Rendered images within 2pt · pair documents with matching page count | 3,881/3,976 · 1,154/1,159 | 4,017/4,107 · 1,154/1,159 |
| Reflow: all line starts match, multi-line paragraphs (12 folders) | 24,941/25,187 | same |
| Annex PDF text recall | 0.99976 | 0.99982 |
| PDF text and tables, ODL 200 documents | — | same |

| Round | Change | Change in counts |
| --- | --- | --- |
| 51 | A section that defines only an odd or even master page inherits the other from the previous section | text +128 · images +131 |
| 52 | Tables split by whole rows (pageBreak TABLE) keep rows tied by merged cells on one page | text +60 |
| 53 | The continuation top of nested split tables accumulates from the outer levels | text +36 |
| 54 | Scale/rotation pairs in grouped objects' transforms apply the scale first, then the rotation | images +2 |
| 55 | "Anchor after the first line = that line + offset" applies only to paragraph-end anchors; mid-paragraph anchors in paragraphs saved narrow from the first line use the paragraph top | images +1 |
| 56 | Behind/in-front/square objects in cell paragraphs are measured from before the space-before | images +1 |
| 57 | Merged cells that Hangul saved split across pages: the next part's row starts the next page, cell frames and text are drawn per page | text +29 |
| 58 | Empty rows of staggered merged tables are set top-down from cells ending on that row (stored height − rows above) | text +8 |
| 59 | PDF: continuations of rows split at an open page boundary are no longer removed as repeated header rows | annex recall +0.00006 |
| 60 | Shadowed inline pictures sit at the line top when the line was laid out with the shadow included | images +1 |

Tried and not adopted: right-aligning rows whose widths sum to less than the table width (boundaries propagated back from the right edge — −786 overall, −589 within 10pt only); stretching the last row before a forced page break to the body bottom (Hancom's 89.3pt matches neither the natural 79.7pt nor the 101.6pt to the bottom); requiring two filled cells for a repeated header row (annex +1, but three PDF-table documents went down).

## 4.24.2: ten rounds on render layout · 2026-10-24

Re-measured with the same corpus and scorers as 4.24.1 (4.22.15–4.24.1 did not change rendering, so the baseline equals 4.22.14). All ten rounds change rendering only; parser output and the saved-layout reflow metrics are unchanged. No round lowered rendered text positions in any document (full per-document comparison) and no document gained a new page-count mismatch. Rules were derived only from pairs whose PDF was printed by the same Hangul version that saved the file.

| Metric | 4.24.1 | 4.24.2 |
| --- | --- | --- |
| Rendered text runs within 1.5pt (Hancom PDF pairs) | 86,508/90,518 | 86,954/90,550 |
| Rendered images within 2pt · pair documents with matching page count | 3,872/3,976 · 1,154/1,159 | 3,881/3,976 · 1,154/1,159 |
| Reflow: all line starts match, multi-line paragraphs (12 folders) | 24,941/25,187 | same |

| Round | Change | Text runs |
| --- | --- | --- |
| 41 | A top-and-bottom table anchored on the first line of a new page that started at the end of the previous page (anchor line = carried-over rows + outer margin) is drawn from the previous page | +43 |
| 42 | A cell-split table starting near the page bottom keeps its first row only if merged cells starting in that row also fit | +15 |
| 43 | Paragraph area top = previous paragraph end + previous paragraph's space after | +43 |
| 44 | Top-and-bottom objects anchored on the first line whose vertical offset is at least the line height sit below the line (line − space before + offset) | +33 (images +2) |
| 45 | The pushed-line check and the pushed-position inverse include the vertical offset (it was counted twice) | +241 (images +1) |
| 46 | Several top-and-bottom objects in one cell paragraph stack (horizontally overlapping ones only); cell height no longer counts the vertical offset twice | +12 |
| 47 | Body tables whose stored row heights exceed the table height (sz) shrink the last row to fit, when its content fits | +18 (images +5) |
| 48 | Trailing spaces before a forced line break are excluded from alignment and justification width | +38 |
| 49 | Centered page numbers sit at the center of the body area | +3 |
| 50 | Square-wrapped objects anchored after the first line sit at that line + vertical offset | 0 (images +1) |

Tried and not adopted: +50 bold width for TTF HY Myeongjo (휴먼명조) — some Hancom PDFs draw it at 1.047em, but reflow multi-line matches drop 24,941 → 24,825 and rendering −83 (depends on the author's fonts); page-size scale correction for 595×841 PDFs (1,075 of 1,172 pair PDFs are 595×841 but most are not scaled, −536 overall).

