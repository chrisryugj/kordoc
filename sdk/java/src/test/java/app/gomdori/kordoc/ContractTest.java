package app.gomdori.kordoc;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/** 공유 wire fixture(sdk/fixtures/protocol-v2.json) — 옵션 인코딩·응답 해독. 엔진 없이 돈다 */
class ContractTest {
    private static JsonNode fixture() throws IOException {
        return Json.MAPPER.readTree(Support.PROTOCOL_FIXTURE.toFile());
    }

    @Test
    void optionsEncodeLikeFixture() throws IOException {
        JsonNode reqs = fixture().get("requests");
        assertEquals(reqs.get(1).get("options"), ParseOptions.builder().tableFormat("gfm").ocr(false).build().wireOptions());
        assertTrue(ParseOptions.defaults().wireOptions().isEmpty(), "지정하지 않으면 키가 없다(엔진 기본값)");
        assertEquals("[1,3]", ParseOptions.builder().pages(List.of(1, 3)).build().wireOptions().get("pages").toString());
        assertEquals("force", ParseOptions.builder().ocrForce().build().wireOptions().get("ocr").asText());
        assertEquals(reqs.get(3).get("options"), ParseOptions.builder().ocr(true).ocrWatermark(true).ocrLinesAll().ocrDet("server").ocrDetLongSide(1920)
                .ocrRec(new OcrModelFile(Path.of("/abs/models/rec.onnx"), "a".repeat(64))).build().wireOptions());
        // 손글씨 rec 프리셋은 문자열 그대로(경로로 바꾸지 않는다)
        assertEquals(reqs.get(4).get("options"), ParseOptions.builder().ocr(true).ocrRec("handwriting").build().wireOptions());
        assertEquals(reqs.get(5).get("options"), ParseOptions.builder().ocr(false).pageImages(true).build().wireOptions());
        assertEquals(reqs.get(6).get("options"), ParseOptions.builder().pageImages("webp").build().wireOptions());
        assertEquals(reqs.get(7).get("options"), ParseOptions.builder().ocr(true).ocrLinesAll().ocrLineCandidates(3).build().wireOptions());
        assertEquals(reqs.get(8).get("options"), ParseOptions.builder().ocr(true).ocrLinesAll().ocrChars(2).build().wireOptions());
        assertEquals(reqs.get(9).get("options"), ParseOptions.builder().ocr(false).pageImages("watermark-reduced").build().wireOptions());
        assertTrue(ParseOptions.builder().ocrChars(true).build().wireOptions().get("ocrChars").isBoolean());
    }

    @Test
    void ocrModelFilesBecomeAbsolutePaths() {
        String sha = "b".repeat(64);
        ObjectNode w = ParseOptions.builder().ocrDet(new OcrModelFile(Path.of("det.onnx"), sha))
                .ocrRecDict(new OcrModelFile(Path.of("/m/dict.yml"), sha)).ocrLines(true).build().wireOptions();
        assertEquals(Path.of("det.onnx").toAbsolutePath().toString(), w.get("ocrDet").get("path").asText());
        assertEquals(sha, w.get("ocrDet").get("sha256").asText());
        assertEquals("/m/dict.yml", w.get("ocrRecDict").get("path").asText());
        assertTrue(w.get("ocrLines").asBoolean());
        assertEquals("mobile", ParseOptions.builder().ocrDet("mobile").build().wireOptions().get("ocrDet").asText());
        assertThrows(NullPointerException.class, () -> new OcrModelFile(Path.of("/m/rec.onnx"), null));
    }

    private static Set<String> optionKeys() throws IOException {
        Set<String> keys = new TreeSet<>();
        fixture().get("options").forEach(n -> keys.add(n.asText()));
        return keys;
    }

    @Test
    void allAllowlistOptionsHaveBuilders() throws IOException {
        ObjectNode all = ParseOptions.builder().tableFormat("gfm").htmlTables(false).htmlCellLinks(true).layoutTables("keep").classifyTables(true)
                .rowPages(true).tables(false).plain(true).scriptTags(false).removeHeaderFooter(false).dedupeRunningHeaders(true)
                .keepTrailingEmptyCols(true).keepEmptyParagraphs(true).includeFieldPlaceholders(true).memos(true).pages("1-2").reflowPages(true)
                .images(false).inlineImages(true).qrCodes(true).imageAlt(true).xlsxPercent(true).xlsxImages(true).pptxOrder("position")
                .charts(true).chartImages(true).imageFormat("webp").imagePlacement("flow").dropBlankImages(true)
                .maxImages(3).maxImageBytes(5_000_000_000L).ocr(true).formulaOcr(false).password("pw")
                .ocrWatermark(true).ocrLines(true).ocrDet("server").ocrDetLongSide(1920).ocrRec(new OcrModelFile(Path.of("/m/rec.onnx"), "a".repeat(64)))
                .ocrRecDict(new OcrModelFile(Path.of("/m/rec.yml"), "a".repeat(64))).pageImages("webp").ocrLineCandidates(3).ocrChars(3).build().wireOptions();
        Set<String> keys = new TreeSet<>();
        all.fieldNames().forEachRemaining(keys::add);
        assertEquals(optionKeys(), keys);
    }

    /** 빌더 메서드가 내는 wire 키 전체가 엔진 허용 목록의 사본(fixture options)과 같다. 58차 리뷰: imageAlt·xlsxPercent·pptxOrder·maxImages·maxImageBytes·memos 가 없었다 */
    @Test
    void builderOptionKeysMatchEngineAllowlist() throws Exception {
        Set<String> keys = new TreeSet<>();
        for (java.lang.reflect.Method m : ParseOptions.Builder.class.getMethods()) {
            if (m.getDeclaringClass() != ParseOptions.Builder.class || m.getReturnType() != ParseOptions.Builder.class) continue;
            Object[] args = new Object[m.getParameterCount()];
            Class<?>[] types = m.getParameterTypes();
            for (int i = 0; i < args.length; i++) {
                Class<?> t = types[i];
                args[i] = t == boolean.class ? true : t == int.class ? 1 : t == long.class ? 1L : t == String.class ? "x"
                        : t == List.class ? List.of(1) : t == OcrModelFile.class ? new OcrModelFile(Path.of("/m/x.onnx"), "a".repeat(64))
                        : t == Path.class ? Path.of("/tmp") : t == java.time.Duration.class ? java.time.Duration.ofSeconds(1) : null;
            }
            ParseOptions.Builder b = ParseOptions.builder();
            m.invoke(b, args);
            b.build().wireOptions().fieldNames().forEachRemaining(keys::add);
        }
        assertEquals(optionKeys(), keys);
        ObjectNode w = ParseOptions.builder().imageAlt(true).xlsxPercent(true).pptxOrder("position").maxImages(3).maxImageBytes(5_000_000_000L).memos(true).build().wireOptions();
        assertEquals("{\"imageAlt\":true,\"xlsxPercent\":true,\"pptxOrder\":\"position\",\"maxImages\":3,\"maxImageBytes\":5000000000,\"memos\":true}", w.toString());
    }

    @Test
    void decodeResponsesKeepUnknownFields() throws IOException {
        JsonNode res = fixture().get("responses");
        ParseResult ok = new ParseResult((ObjectNode) res.get(0).get("result"), null);
        assertTrue(ok.success());
        assertEquals("# 제목", ok.markdown());
        assertTrue(ok.raw().get("futureField").get("kept").asBoolean());

        ParseResult failed = new ParseResult((ObjectNode) res.get(1).get("result"), null);
        assertFalse(failed.success());
        assertEquals("FILE_NOT_FOUND", failed.code().orElseThrow());
        KordocParseFailedException e = assertThrows(KordocParseFailedException.class, failed::throwIfFailed);
        assertEquals("FILE_NOT_FOUND", e.code());

        JsonNode files = res.get(2);
        ParseResult withFiles = new ParseResult((ObjectNode) files.get("result"), Path.of(files.get("assetsDir").asText()));
        Image img = withFiles.images().get(0);
        assertEquals("image_001.png", img.filename());
        assertEquals(14L, img.byteLength().orElseThrow());
        assertEquals(Path.of("/abs/assets/kordoc-3-AbC123/image_001.png"), img.path().orElseThrow());
        assertTrue(ok.ocrLines().isEmpty(), "옵션을 안 준 결과");
    }

    @Test
    void decodeOcrLinesTyped() throws IOException {
        ParseResult r = new ParseResult((ObjectNode) fixture().get("responses").get(5).get("result"), null);
        List<OcrPageLines> pages = r.ocrLines().orElseThrow();
        assertEquals(2, pages.size());
        assertEquals(new OcrPageLines(1, 1260, 390, 3, 0, false, List.of(
                new OcrPageLines.Line("대한민국 정부 2026", new OcrPageLines.Box(118, 105, 640, 60), 0.9987, false),
                new OcrPageLines.Line("잡음", new OcrPageLines.Box(900, 300, 40, 20), 0.31, true))), pages.get(0));
        OcrPageLines region = pages.get(1);
        assertTrue(region.regionsOnly());
        assertEquals(0.42, region.deskewAngle());
        assertEquals(new OcrPageLines.Box(200.5, 1000, 300, 40.5), region.lines().get(0).box());
        ObjectNode empty = Json.MAPPER.createObjectNode().put("success", true);
        empty.putArray("ocrLines");
        assertEquals(List.of(), new ParseResult(empty, null).ocrLines().orElseThrow());
    }

    @Test
    void decodePageImages() throws IOException {
        JsonNode res = fixture().get("responses");
        List<PageImage> inline = new ParseResult((ObjectNode) res.get(6).get("result"), null).pageImages();
        assertEquals(1, inline.size());
        PageImage p = inline.get(0);
        assertEquals(List.of(1, 5, 3), List.of(p.pageNumber(), p.width(), p.height()));
        assertEquals("page_001.png", p.image().filename());
        assertEquals("image/png", p.image().mimeType());
        assertTrue(p.image().path().isEmpty());
        assertArrayEquals(new byte[] {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 1, 2, 3, 4}, p.image().read());

        JsonNode files = res.get(7);
        List<PageImage> refs = new ParseResult((ObjectNode) files.get("result"), Path.of(files.get("assetsDir").asText())).pageImages();
        assertEquals(List.of(1, 1786, 2526), List.of(refs.get(0).pageNumber(), refs.get(0).width(), refs.get(0).height()));
        assertEquals("image/webp", refs.get(0).image().mimeType());
        assertEquals(20480L, refs.get(0).image().byteLength().orElseThrow());
        assertEquals(Path.of("/abs/assets/kordoc-7-XyZ789/page_001.webp"), refs.get(0).image().path().orElseThrow());
        // WebP 로 내지 못한 페이지는 PNG 로 온다 — 포맷은 페이지마다 mimeType 으로 본다
        assertEquals("image/png", refs.get(1).image().mimeType());
        assertEquals(Path.of("/abs/assets/kordoc-7-XyZ789/page_002.png"), refs.get(1).image().path().orElseThrow());
        // 옵션을 안 준 결과는 빈 목록
        assertEquals(List.of(), new ParseResult((ObjectNode) res.get(0).get("result"), null).pageImages());
    }

    @Test
    void decodeOcrLineCandidates() throws IOException {
        JsonNode res = fixture().get("responses");
        ParseResult r = new ParseResult((ObjectNode) res.get(8).get("result"), null);
        List<List<OcrLineCandidate>> page = r.ocrLineCandidates().get(0);
        assertEquals(List.of(new OcrLineCandidate("대한민국 정부 2026", 0.9488), new OcrLineCandidate("대한민국 정부2026", 0.0354),
                new OcrLineCandidate("대한민국 정부  2026", 0.0069)), page.get(0));
        // 줄과 같은 자리 — 후보가 없는 줄(이어 붙였거나 고친 줄)은 빈 목록, 버린 줄도 후보를 싣는다
        assertEquals(r.ocrLines().orElseThrow().get(0).lines().size(), page.size());
        assertEquals(List.of(), page.get(1));
        assertEquals(List.of(new OcrLineCandidate("잡음", 0.2)), page.get(2));
        // 옵션을 안 준 결과는 줄마다 빈 목록, ocrLines 가 없으면 빈 목록
        assertEquals(List.of(List.of(List.of(), List.of()), List.of(List.of())), new ParseResult((ObjectNode) res.get(5).get("result"), null).ocrLineCandidates());
        assertEquals(List.of(), new ParseResult((ObjectNode) res.get(0).get("result"), null).ocrLineCandidates());
    }

    /** 후보가 실린 응답을 읽어도 기존 타입의 구성 요소·toString·동등성은 그대로다 (후보는 ParseResult.ocrLineCandidates() 로만) */
    @Test
    void existingTypesUnchangedWithCandidates() throws IOException {
        assertEquals(4, OcrPageLines.Line.class.getRecordComponents().length);
        assertEquals(7, OcrPageLines.class.getRecordComponents().length);
        assertTrue(java.lang.reflect.Modifier.isFinal(Image.class.getModifiers()));
        OcrPageLines.Line line = new ParseResult((ObjectNode) fixture().get("responses").get(8).get("result"), null).ocrLines().orElseThrow().get(0).lines().get(0);
        assertEquals(new OcrPageLines.Line("대한민국 정부 2026", new OcrPageLines.Box(118, 105, 640, 60), 0.9868, false), line);
        assertEquals("Line[text=대한민국 정부 2026, box=Box[x=118.0, y=105.0, w=640.0, h=60.0], confidence=0.9868, dropped=false]", line.toString());
    }

    @Test
    void decodeOcrChars() throws IOException {
        JsonNode res = fixture().get("responses");
        ParseResult r = new ParseResult((ObjectNode) res.get(9).get("result"), null);
        List<List<OcrChar>> page = r.ocrChars().get(0);
        assertEquals(List.of(new OcrChar("정", new OcrPageLines.Box(118, 105, 58, 60), 0.99, List.of()),
                new OcrChar("부", new OcrPageLines.Box(176, 105, 62, 60), 0.81, List.of(new OcrCharAlternative("투", 0.15), new OcrCharAlternative("무", 0.02)))), page.get(0));
        // 줄과 같은 자리 — 글자가 없는 줄(표기 후처리로 글이 바뀐 줄 등)은 빈 목록
        assertEquals(r.ocrLines().orElseThrow().get(0).lines().size(), page.size());
        assertEquals(List.of(), page.get(1));
        // 옵션을 안 준 결과는 줄마다 빈 목록, ocrLines 가 없으면 빈 목록. 기존 Line 은 그대로
        assertEquals(List.of(List.of(List.of(), List.of()), List.of(List.of())), new ParseResult((ObjectNode) res.get(5).get("result"), null).ocrChars());
        assertEquals(List.of(), new ParseResult((ObjectNode) res.get(0).get("result"), null).ocrChars());
        assertEquals(new OcrPageLines.Line("정부", new OcrPageLines.Box(118, 105, 120, 60), 0.9, false), r.ocrLines().orElseThrow().get(0).lines().get(0));
    }

    @Test
    void decodeOcrDewarp() throws IOException {
        JsonNode res = fixture().get("responses");
        ParseResult r = new ParseResult((ObjectNode) res.get(5).get("result"), null);
        // 페이지와 같은 자리 — 행마다 편 페이지만 기준점이 있고, 나머지 페이지는 empty
        assertEquals(List.of(Optional.of(new OcrDewarp(629.5, List.of(new OcrDewarp.Knot(60, 1.8), new OcrDewarp.Knot(330, -0.6)))), Optional.empty()), r.ocrDewarp());
        assertEquals(r.ocrLines().orElseThrow().size(), r.ocrDewarp().size());
        // ocrLines 가 없으면 빈 목록. 기존 OcrPageLines 는 그대로(펴도 deskewAngle 은 0)
        assertEquals(List.of(), new ParseResult((ObjectNode) res.get(0).get("result"), null).ocrDewarp());
        assertEquals(0.0, r.ocrLines().orElseThrow().get(0).deskewAngle());
    }
}
