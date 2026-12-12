package app.gomdori.kordoc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** 63차 리뷰: 스스로 죽은 워커의 자식, 클라이언트끼리 겹친 요청 id, env 검사, PATH 의 상대 항목, kill 대기 상한 */
class Review63Test {
    @TempDir
    Path tmp;

    @ParameterizedTest
    @ValueSource(strings = {"during-request", "while-idle"})
    @DisabledOnOs(OS.WINDOWS)
    void childrenOfWorkerThatDiedByItselfAreEnded(String when) throws Exception {
        // 워커가 자식을 띄우고 스스로 죽으면 자식은 고아가 되어 자손으로 안 보여 끄지 않았다(60초 남음)
        Path state = tmp.resolve("child.pid");
        String mode = when.equals("during-request") ? "crash-child" : "child-ok";
        long child = 0;
        try (KordocClient client = KordocClient.start(Support.fault(mode, Map.of("KORDOC_FAULT_STATE", state.toString())).build())) {
            if (when.equals("during-request")) {
                assertThrows(KordocWorkerCrashedException.class, () -> client.parse(tmp.resolve("a.docx")));
                child = Long.parseLong(Files.readString(state).trim());
            } else {
                client.parse(tmp.resolve("a.docx"));
                child = Long.parseLong(Files.readString(state).trim());
                ProcessHandle worker = ProcessHandle.of(client.workerPids().get(0)).orElseThrow();
                worker.destroyForcibly(); // 요청 사이에 워커만 끝난다
                worker.onExit().get(5, TimeUnit.SECONDS);
                client.parse(tmp.resolve("b.docx")); // 새 워커를 띄우며 죽은 워커의 자식을 끈다
            }
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
            while (Support.alive(child) && System.nanoTime() < until) Thread.sleep(50);
            assertFalse(Support.alive(child), "죽은 워커의 자식 " + child + " 이 남았다");
        } finally {
            if (child > 0) ProcessHandle.of(child).ifPresent(ProcessHandle::destroyForcibly);
        }
    }

    @Test
    void requestIdsOfTwoClientsDiffer() throws Exception {
        // 요청 id 가 클라이언트마다 1 부터라 같은 assetsDir 를 쓰는 두 클라이언트의 자산 폴더 이름 앞부분(kordoc-1-)이 겹쳤다
        Path doc = Support.fixtures().resolve("이미지 문서.docx");
        ParseOptions files = ParseOptions.builder().fileImageTransport(tmp).build();
        try (KordocClient a = KordocClient.start(Support.engine().build()); KordocClient b = KordocClient.start(Support.engine().build())) {
            String da = a.parse(doc, files).assetsDir().orElseThrow().getFileName().toString();
            String db = b.parse(doc, files).assetsDir().orElseThrow().getFileName().toString();
            assertNotEquals(da.substring(0, da.lastIndexOf('-')), db.substring(0, db.lastIndexOf('-')), da + " " + db);
        }
        try (KordocClient c = KordocClient.start(Support.fault("hang", Map.of()).build())) {
            KordocTimeoutException e = assertThrows(KordocTimeoutException.class,
                    () -> c.parse(tmp.resolve("a.docx"), ParseOptions.builder().timeout(Duration.ofMillis(300)).build()));
            long id = e.requestId().orElseThrow();
            assertTrue(id > 0 && id <= (1L << 53) - 1, "JSON 안전 정수 밖 id: " + id);
        }
    }

    @Test
    void envIsCheckedWhenSet() {
        // 이름·값 꼴을 보지 않아 워커를 띄울 때 ProcessBuilder 의 IllegalArgumentException·NullPointerException 이 그대로 샜다
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().env("A=B", "1"));
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().env("", "1"));
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().env("X\0", "1"));
        assertThrows(IllegalArgumentException.class, () -> KordocConfig.builder().env("X", "a\0b"));
        assertThrows(NullPointerException.class, () -> KordocConfig.builder().env("X", null));
        assertThrows(NullPointerException.class, () -> KordocConfig.builder().env(null, "1"));
        assertEquals("1", KordocConfig.builder().env("KORDOC_OFFLINE", "1").build().env.get("KORDOC_OFFLINE"));
    }

    @Test
    @DisabledOnOs(OS.WINDOWS)
    void whichSkipsRelativePathEntries() throws Exception {
        // PATH 의 빈 항목·상대 항목은 현재 폴더 기준이라 그 폴더의 같은 이름 실행 파일을 골랐다
        Path rel = Path.of("target", "which-" + ProcessHandle.current().pid());
        Files.createDirectories(rel);
        Path exe = Files.createFile(rel.resolve("kordoc-which-test"), PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwxr-xr-x")));
        Path here = Files.createFile(Path.of("kordoc-which-test-" + ProcessHandle.current().pid()),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwxr-xr-x")));
        try {
            assertNull(KordocConfig.which("kordoc-which-test", rel.toString(), false));
            assertNull(KordocConfig.which(here.toString(), ":.", false)); // 빈 항목·"." = 현재 폴더
            assertEquals(exe.toAbsolutePath().toString(), KordocConfig.which("kordoc-which-test", "bin:" + rel.toAbsolutePath(), false));
        } finally {
            Files.delete(here);
            Files.delete(exe);
            Files.delete(rel);
        }
    }

    @Test
    void killReturnsWhenProcessDoesNotEnd() {
        // 강제 종료에도 끝나지 않는 프로세스(디스크 대기 등)면 kill 이 끝없이 기다려 close·제한 시간 정리가 멈췄다
        WorkerProcess w = new WorkerProcess(KordocConfig.builder().build());
        w.proc = new Process() {
            @Override public OutputStream getOutputStream() { return OutputStream.nullOutputStream(); }
            @Override public InputStream getInputStream() { return InputStream.nullInputStream(); }
            @Override public InputStream getErrorStream() { return InputStream.nullInputStream(); }
            @Override public int waitFor() throws InterruptedException { Thread.sleep(Long.MAX_VALUE); return 0; }
            @Override public boolean waitFor(long t, TimeUnit u) throws InterruptedException { u.sleep(t); return false; }
            @Override public int exitValue() { throw new IllegalThreadStateException(); }
            @Override public void destroy() {}
            @Override public Process destroyForcibly() { return this; }
            @Override public boolean isAlive() { return true; }
            @Override public Stream<ProcessHandle> descendants() { return Stream.empty(); }
        };
        assertTimeoutPreemptively(WorkerProcess.KILL_WAIT.plusSeconds(5), w::kill);
        assertTrue(w.alive(), "끝나지 않은 프로세스는 살아 있는 것으로 남는다");
    }
}
