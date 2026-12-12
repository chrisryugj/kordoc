package app.gomdori.kordoc;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** 63차 리뷰: 스스로 죽은 워커의 자식 */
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
}
