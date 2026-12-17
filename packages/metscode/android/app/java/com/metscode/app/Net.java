package com.metscode.app;

import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Streaming HTTP for the app's model calls. Plain java.net so it runs (and is tested) on any JVM.
 * The WebView can't call most model APIs directly (browser CORS rules), so requests go through here.
 * Only https is allowed, plus http to this phone itself (127.0.0.1 / localhost) for Ollama or
 * `metscode web` running in Termux.
 */
public final class Net {
    public interface Listener {
        void onHead(String id, int status, Map<String, String> headers);
        void onChunk(String id, String text);
        void onDone(String id);
        void onError(String id, String message);
    }

    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> open = new ConcurrentHashMap<String, HttpURLConnection>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<String, Boolean>();
    private final Map<String, Listener> live = new ConcurrentHashMap<String, Listener>();

    /** Each request ends exactly once: done, error, or Stopped. */
    private boolean end(String id) {
        return live.remove(id) != null;
    }

    public static boolean allowed(String url) {
        try {
            URL u = new URL(url);
            String p = u.getProtocol();
            if ("https".equals(p)) return true;
            if (!"http".equals(p)) return false;
            String h = u.getHost();
            return "127.0.0.1".equals(h) || "localhost".equals(h);
        } catch (Exception e) {
            return false;
        }
    }

    public void start(final String id, final String method, final String url, final Map<String, String> headers, final String body, final Listener l) {
        if (!allowed(url)) {
            l.onError(id, "Only https addresses (or http on this phone) are allowed");
            return;
        }
        live.put(id, l);
        pool.execute(new Runnable() {
            public void run() {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    open.put(id, c);
                    c.setRequestMethod(method);
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(180000);
                    c.setInstanceFollowRedirects(true);
                    if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
                    if (body != null && body.length() > 0) {
                        c.setDoOutput(true);
                        byte[] bytes = body.getBytes("UTF-8");
                        c.setFixedLengthStreamingMode(bytes.length);
                        OutputStream out = c.getOutputStream();
                        out.write(bytes);
                        out.close();
                    }
                    int status = c.getResponseCode();
                    Map<String, String> h = new HashMap<String, String>();
                    for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                        if (e.getKey() == null || e.getValue() == null || e.getValue().isEmpty()) continue;
                        h.put(e.getKey().toLowerCase(java.util.Locale.ROOT), e.getValue().get(0));
                    }
                    if (cancelled.containsKey(id)) return;
                    l.onHead(id, status, h);
                    InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                    if (in != null) {
                        Reader r = new InputStreamReader(in, "UTF-8");
                        char[] buf = new char[8192];
                        int n;
                        while ((n = r.read(buf)) > 0) {
                            if (cancelled.containsKey(id)) break;
                            l.onChunk(id, new String(buf, 0, n));
                        }
                        r.close();
                    }
                    if (end(id)) l.onDone(id);
                } catch (Exception e) {
                    if (end(id)) l.onError(id, e.getClass().getSimpleName() + ": " + e.getMessage());
                } finally {
                    open.remove(id);
                    cancelled.remove(id);
                    live.remove(id);
                    if (c != null) c.disconnect();
                }
            }
        });
    }

    /**
     * Stop a request now. The caller hears "Stopped" at once; closing the connection happens in the
     * background, because on a desktop JVM closing a half-read stream can wait for the server.
     */
    public void cancel(String id) {
        cancelled.put(id, Boolean.TRUE);
        Listener l = live.get(id);
        if (l != null && end(id)) l.onError(id, "Stopped");
        final HttpURLConnection c = open.get(id);
        if (c != null) pool.execute(new Runnable() {
            public void run() {
                c.disconnect();
            }
        });
    }

    public void shutdown() {
        pool.shutdownNow();
    }
}
