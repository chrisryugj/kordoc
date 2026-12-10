package app.gomdori.kordoc;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** 58차 리뷰: 응답 자산 경로 검사 */
class Review58Test {
    @TempDir
    Path tmp;

    @ParameterizedTest
    @ValueSource(strings = {"inline", "files"})
    void responseAssetsDirOutsideRequestIsRefused(String transport) {
        // 워커가 준 assetsDir 를 검사 없이 믿어 INLINE 요청에도 /etc/hosts 를 이미지로 읽었다
        ParseOptions opts = transport.equals("files") ? ParseOptions.builder().fileImageTransport(tmp).build() : ParseOptions.defaults();
        try (KordocClient client = KordocClient.start(Support.fault("assets-outside", Map.of()).build())) {
            List<Long> first = client.workerPids();
            KordocWorkerCrashedException e = assertThrows(KordocWorkerCrashedException.class, () -> client.parse(tmp.resolve("a.docx"), opts));
            assertTrue(e.getMessage().contains("assetsDir"), e.getMessage());
            assertNotEquals(first, client.workerPids());
        }
    }

    @Test
    @DisabledOnOs(OS.WINDOWS)
    void dataRefMustBeFileNameInsideAssetsDir() throws Exception {
        try (KordocClient client = KordocClient.start(Support.fault("assets-refs", Map.of()).build())) {
            ParseResult r = client.parse(tmp.resolve("a.docx"), ParseOptions.builder().fileImageTransport(tmp).build());
            assertEquals(tmp.toRealPath(), r.assetsDir().orElseThrow().getParent());
            List<Image> images = r.images();
            assertArrayEquals("PNG".getBytes(StandardCharsets.UTF_8), images.get(0).read());
            for (Image bad : images.subList(1, 4)) {
                IllegalStateException e = assertThrows(IllegalStateException.class, bad::read);
                assertTrue(e.getMessage().contains("자산 폴더"), e.getMessage());
            }
        }
    }
}
