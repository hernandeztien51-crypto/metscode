import com.metscode.app.Net;
import com.metscode.app.Workspace;
import com.sun.net.httpserver.HttpServer;

import java.io.File;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Plain-JVM tests for the app's Java parts that don't need Android: Net and Workspace. */
public class JavaTests {
    static int pass = 0;

    static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError("FAIL: " + what);
        pass++;
        System.out.println("ok  " + what);
    }

    public static void main(String[] a) throws Exception {
        // ---- Net: streams a slow SSE answer in pieces, keeps UTF-8 whole, reads error bodies, cancels
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/stream", ex -> {
            ex.getResponseHeaders().add("x-ratelimit-remaining-requests", "7");
            ex.sendResponseHeaders(200, 0);
            OutputStream o = ex.getResponseBody();
            byte[] all = "data: héllo 👋\n\ndata: [DONE]\n\n".getBytes("UTF-8");
            for (int i = 0; i < all.length; i++) {
                o.write(all[i]);
                o.flush();
                if (i % 7 == 0) try { Thread.sleep(5); } catch (InterruptedException e) {}
            }
            o.close();
        });
        srv.createContext("/busy", ex -> {
            byte[] b = "{\"error\":{\"message\":\"rate limited\"}}".getBytes("UTF-8");
            ex.getResponseHeaders().add("retry-after", "30");
            ex.sendResponseHeaders(429, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        srv.createContext("/hang", ex -> {
            ex.sendResponseHeaders(200, 0);
            ex.getResponseBody().write("data: x\n\n".getBytes());
            ex.getResponseBody().flush();
            try { Thread.sleep(10000); } catch (InterruptedException e) {}
            ex.close();
        });
        srv.createContext("/echo", ex -> {
            byte[] body = ex.getRequestBody().readAllBytes();
            String out = ex.getRequestMethod() + " " + ex.getRequestHeaders().getFirst("Authorization") + " " + new String(body, "UTF-8");
            byte[] b = out.getBytes("UTF-8");
            ex.sendResponseHeaders(200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        srv.start();
        String base = "http://127.0.0.1:" + srv.getAddress().getPort();
        Net net = new Net();

        Rec r = call(net, "GET", base + "/stream", null, null);
        check(r.status == 200 && r.body.equals("data: héllo 👋\n\ndata: [DONE]\n\n"), "streams an answer and keeps multi-byte UTF-8 whole across reads");
        check(r.chunks > 1, "the answer arrives in pieces as it is sent (" + r.chunks + " pieces)");
        check("7".equals(r.headers.get("x-ratelimit-remaining-requests")), "rate-limit headers reach the pool, with lower-case names");

        r = call(net, "GET", base + "/busy", null, null);
        check(r.status == 429 && r.body.contains("rate limited") && "30".equals(r.headers.get("retry-after")), "a 429's body and retry-after are read, not thrown away");

        Map<String, String> h = new HashMap<>();
        h.put("Authorization", "Bearer k");
        r = call(net, "POST", base + "/echo", h, "{\"q\":\"ü\"}");
        check(r.body.equals("POST Bearer k {\"q\":\"ü\"}"), "POST sends headers and a UTF-8 body");

        final CountDownLatch gone = new CountDownLatch(1);
        final String[] err = {null};
        long t0 = System.nanoTime();
        net.start("h", "GET", base + "/hang", null, null, new Net.Listener() {
            public void onHead(String id, int s, Map<String, String> hh) {}
            public void onChunk(String id, String text) { net.cancel("h"); }
            public void onDone(String id) { gone.countDown(); }
            public void onError(String id, String m) { err[0] = m; gone.countDown(); }
        });
        check(gone.await(5, TimeUnit.SECONDS) && "Stopped".equals(err[0]), "Stop cancels a hanging answer at once (" + (System.nanoTime() - t0) / 1000000 + " ms)");

        r = call(net, "GET", "http://example.com/x", null, null);
        check(r.error != null && r.error.startsWith("Only https"), "plain http to another computer is refused");
        check(Net.allowed("https://api.groq.com/openai/v1") && Net.allowed("http://localhost:11434/v1") && !Net.allowed("file:///etc/passwd") && !Net.allowed("http://10.0.0.2/"), "only https, or http to this phone itself");
        net.shutdown();
        srv.stop(0);

        // ---- Workspace: everything stays inside the folder
        File root = Files.createTempDirectory("ws").toFile();
        File outside = new File(root.getParentFile(), "outside-" + System.nanoTime() + ".txt");
        Files.write(outside.toPath(), "secret".getBytes());
        Workspace ws = new Workspace(root, "/bin/sh");
        ws.write("src/app.js", "console.log(1)\n");
        check(ws.read("src/app.js").equals("console.log(1)\n"), "write then read a file in a new folder");
        check(ws.list(".").contains("src/app.js"), "list shows nested files");
        check(refused(() -> ws.read("../" + outside.getName())), "../ can't leave the workspace");
        check(readsNothing(ws, outside.getAbsolutePath()), "an absolute path is taken inside the workspace, never the real file");
        check(refused(() -> ws.write("../evil.txt", "x")), "writing outside is refused");
        Files.createSymbolicLink(new File(root, "link").toPath(), outside.toPath());
        check(refused(() -> ws.read("link")), "a symlink that points outside is refused");
        check(refused(() -> ws.delete(".")), "the workspace itself can't be deleted");
        Workspace.Result res = ws.run("echo hi && ls src && pwd", 5000);
        check(res.code == 0 && res.out.contains("hi") && res.out.contains("app.js") && res.out.trim().endsWith(root.getCanonicalPath().substring(root.getCanonicalPath().lastIndexOf('/'))), "commands run inside the workspace");
        res = ws.run("exit 3", 5000);
        check(res.code == 3, "exit codes come back");
        long t1 = System.nanoTime();
        res = ws.run("sleep 30", 500);
        check(res.code == 124 && (System.nanoTime() - t1) < 5_000_000_000L, "a command that runs too long is stopped");
        res = ws.run("yes | head -c 1000000", 10000);
        check(res.out.length() <= Workspace.MAX_OUTPUT, "huge output is capped at " + Workspace.MAX_OUTPUT + " bytes");
        check(ws.delete("src") && !new File(root, "src").exists(), "delete removes a folder");
        check(new String(Files.readAllBytes(outside.toPath())).equals("secret"), "the file outside was never touched");
        outside.delete();
        System.out.println(pass + " checks passed");
    }

    interface Io { void run() throws Exception; }

    static boolean readsNothing(Workspace ws, String p) {
        try {
            return !ws.read(p).contains("secret");
        } catch (Exception e) {
            return true;
        }
    }

    static boolean refused(Io f) {
        try {
            f.run();
            return false;
        } catch (Exception e) {
            return e.getMessage() != null && e.getMessage().contains("outside the workspace") || e.getMessage().contains("Won't delete");
        }
    }

    static final class Rec {
        int status;
        Map<String, String> headers = Collections.emptyMap();
        String body = "";
        int chunks;
        String error;
    }

    static Rec call(Net net, String method, String url, Map<String, String> headers, String body) throws Exception {
        final Rec r = new Rec();
        final StringBuilder sb = new StringBuilder();
        final CountDownLatch done = new CountDownLatch(1);
        net.start("t" + System.nanoTime(), method, url, headers, body, new Net.Listener() {
            public void onHead(String id, int s, Map<String, String> h) { r.status = s; r.headers = h; }
            public void onChunk(String id, String text) { sb.append(text); r.chunks++; }
            public void onDone(String id) { done.countDown(); }
            public void onError(String id, String m) { r.error = m; done.countDown(); }
        });
        done.await(10, TimeUnit.SECONDS);
        r.body = sb.toString();
        return r;
    }
}
