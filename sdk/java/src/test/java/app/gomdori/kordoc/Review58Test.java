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

/** 58차 리뷰: 응답 자산 경로 검사, 문자열 error, 설정값 검사·요청 상한 기본, 제한 시간 요청 id */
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
    void stringErrorIsWorkerCrash() {
        // error 가 문자열이면 code UNKNOWN·빈 message 의 KordocProtocolException 으로 내용을 잃고 워커를 계속 썼다
        try (KordocClient client = KordocClient.start(Support.fault("string-error", Map.of()).build())) {
            List<Long> first = client.workerPids();
            KordocWorkerCrashedException e = assertThrows(KordocWorkerCrashedException.class, () -> client.parse(tmp.resolve("a.docx")));
            assertTrue(e.getMessage().contains("잘못된 요청"), e.getMessage());
            assertNotEquals(first, client.workerPids());
        }
    }

    @Test
    void configRejectsBadValuesAndDefaultsMatchEngine() {
        // 설정값 검사가 없어 0·음수 상한과 0초 제한 시간을 받았다. 요청 상한 기본은 엔진·Python 과 다른 1MiB 였다
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().maxRequestBytes(0).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().maxResponseBytes(-1).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().stderrTailBytes(-1).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().maxWorkerRssBytes(0L).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().requestTimeout(java.time.Duration.ZERO).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().startTimeout(java.time.Duration.ofSeconds(-1)).build());
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().closeTimeout(java.time.Duration.ZERO).build());
        KordocConfig ok = KordocConfig.builder().requestTimeout(null).maxWorkerRssBytes(null).stderrTailBytes(0).build();
        assertEquals(8 * 1024 * 1024, ok.maxRequestBytes);
    }

    @Test
    void timeoutTellsRequestIdForLeftAssetsDir() {
        // 제한 시간으로 끝난 FILES 요청은 워커가 쓰던 kordoc-<id>-* 폴더를 남길 수 있는데 호출자가 id 를 몰랐다
        try (KordocClient client = KordocClient.start(Support.fault("hang", Map.of()).build())) {
            KordocTimeoutException e = assertThrows(KordocTimeoutException.class, () -> client.parse(tmp.resolve("a.docx"),
                    ParseOptions.builder().fileImageTransport(tmp).timeout(java.time.Duration.ofMillis(500)).build()));
            long id = e.requestId().orElseThrow();
            assertTrue(e.getMessage().contains("kordoc-" + id + "-"), e.getMessage());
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
