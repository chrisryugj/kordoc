package app.gomdori.kordoc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** 54차 리뷰: 긴 문자열 응답·감싼 실행기의 자식·디스패처 안 Error·리더 버퍼·PATH 따옴표 */
class WorkerLimitsTest {
    @TempDir
    Path tmp;

    @Test
    void responseStringLongerThanJacksonDefaultIsParsed() {
        // Jackson 기본 문자열 상한(2천만 자)을 넘는 markdown 이 든 정상 응답을 "JSON 아님"으로 보고 워커를 죽였다
        try (KordocClient client = KordocClient.start(Support.fault("big-string", Map.of()).requestTimeout(Duration.ofSeconds(60)).build())) {
            ParseResult r = client.parse(tmp.resolve("a.docx"));
            assertTrue(r.success());
            assertEquals(21_000_000, r.markdown().length());
        }
    }

    @Test
    void killAlsoEndsWorkerDescendants() throws Exception {
        // node 자리에 감싼 실행기를 주면 실제 엔진은 그 자식이다. 바깥 프로세스만 끄면 자식이 남았다
        Path state = tmp.resolve("child-pid");
        long child = -1;
        try (KordocClient client = KordocClient.start(Support.fault("hang-child", Map.of("KORDOC_FAULT_STATE", state.toString())).build())) {
            long worker = client.workerPids().get(0);
            assertThrows(KordocTimeoutException.class,
                    () -> client.parse(tmp.resolve("a.docx"), ParseOptions.builder().timeout(Duration.ofSeconds(2)).build()));
            waitDead(worker);
            child = Long.parseLong(Files.readString(state).trim());
            waitDead(child);
        } finally {
            if (child > 0) ProcessHandle.of(child).ifPresent(ProcessHandle::destroyForcibly);
        }
    }

    @Test
    void closeAlsoEndsDescendantsOfWorkerThatQuits() throws Exception {
        // 58차 리뷰: close 가 quit 를 보내 워커가 스스로 끝나면 kill 이 자손을 못 찾아(고아) 워커가 띄운 자식이 남았다
        Path state = tmp.resolve("child-pid");
        long child = -1;
        try {
            try (KordocClient client = KordocClient.start(Support.fault("child-ok", Map.of("KORDOC_FAULT_STATE", state.toString())).build())) {
                assertTrue(client.parse(tmp.resolve("a.docx")).success());
                child = Long.parseLong(Files.readString(state).trim());
                assertTrue(Support.alive(child));
            }
            waitDead(child);
        } finally {
            if (child > 0) ProcessHandle.of(child).ifPresent(ProcessHandle::destroyForcibly);
        }
    }

    @Test
    void errorInDispatcherEndsFutureAndNextRequestRuns() throws Exception {
        // 디스패처가 RuntimeException 만 잡아 Error 면 Future 가 끝나지 않고 그 자리 디스패처 스레드가 죽었다
        try (KordocClient client = KordocClient.start(Support.fault("ok", Map.of()).build())) {
            client.results = (raw, assets) -> {
                throw new OutOfMemoryError("시험 주입");
            };
            CompletableFuture<ParseResult> f = client.parseAsync(tmp.resolve("a.docx"));
            ExecutionException e = assertThrows(ExecutionException.class, () -> f.get(10, TimeUnit.SECONDS));
            assertInstanceOf(OutOfMemoryError.class, e.getCause());
            client.results = ParseResult::new;
            ParseResult next = client.parseAsync(tmp.resolve("b.docx")).get(10, TimeUnit.SECONDS);
            assertTrue(next.success());
        }
    }

    @Test
    void lineStreamsPartsAndReleasesThem() throws IOException {
        // 58차 리뷰: 줄을 한 배열에 이어 붙이고(두 배씩 다시 잡음) 다 읽은 뒤 또 복사해 응답 크기의 4~5배를 쥐었다.
        // 줄은 읽은 조각 그대로 들고 파서에 스트림으로 넘기며, 파서가 지나간 조각은 놓는다
        byte[] a = "{\"id\":1,\"result\":{\"markdown\":\"".getBytes(StandardCharsets.UTF_8);
        byte[] b = "가나다\"}}\r".getBytes(StandardCharsets.UTF_8);
        java.util.List<byte[]> parts = new java.util.ArrayList<>(java.util.List.of(a, b));
        WorkerProcess.Line line = new WorkerProcess.Line(parts);
        assertEquals("{\"id\":1", new String(line.head(7), StandardCharsets.UTF_8));
        java.io.InputStream in = line.stream();
        assertEquals("가나다", Json.MAPPER.readTree(in).path("result").path("markdown").asText());
        assertEquals(-1, in.read());
    }

    @Test
    void whichSkipsQuotedAndInvalidPathEntries() throws IOException {
        // Windows PATH 의 따옴표 항목("C:\Program Files\nodejs")과 경로로 쓸 수 없는 항목에서 Path.of 예외로 시작이 실패했다
        Path bin = Files.createDirectories(tmp.resolve("bin"));
        Path node = bin.resolve("node");
        Files.writeString(node, "#!/bin/sh\n");
        if (!System.getProperty("os.name", "").toLowerCase().contains("win")) Files.setPosixFilePermissions(node, PosixFilePermissions.fromString("rwxr-xr-x"));
        String invalid = "bad" + (char) 0 + "dir";
        assertEquals(node.toString(), KordocConfig.which("node", invalid + File.pathSeparator + "\"" + bin + "\"", true));
        assertEquals(node.toString(), KordocConfig.which("node", invalid + File.pathSeparator + bin, false));
    }

    private static void waitDead(long pid) {
        long end = System.nanoTime() + Duration.ofSeconds(5).toNanos();
        while (Support.alive(pid) && System.nanoTime() < end) {
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        assertFalse(Support.alive(pid), "pid " + pid + " 가 남아 있다");
    }
}
