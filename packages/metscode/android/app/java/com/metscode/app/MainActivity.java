package com.metscode.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * Metscode for Android: the app is a WebView over the bundled page in assets/, with a small bridge
 * for what a page can't do itself: model requests without browser CORS limits, private storage
 * for keys and settings, saved answers, and the agent's workspace folder and shell.
 */
public class MainActivity extends Activity {
    static final String TAG = "metscode";
    WebView web;
    Net net;
    Workspace workspace;
    SharedPreferences prefs;
    File answers;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#0d1117"));
        w.setNavigationBarColor(Color.parseColor("#0d1117"));
        prefs = getSharedPreferences("metscode", MODE_PRIVATE);
        net = new Net();
        workspace = new Workspace(new File(getFilesDir(), "workspace"), "/system/bin/sh");
        answers = new File(getCacheDir(), "answers");
        answers.mkdirs();

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0d1117"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return openOutside(req.getUrl().toString());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return openOutside(url);
            }
        });
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    /** Links leave the app for the browser; only the bundled page loads inside it. */
    boolean openOutside(String url) {
        if (url.startsWith("file:///android_asset/")) return false;
        if (url.startsWith("https://") || url.startsWith("http://")) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception e) {
                Log.w(TAG, "no browser for " + url);
            }
        }
        return true;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.metsBack ? String(window.metsBack()) : 'false'", new ValueCallback<String>() {
            public void onReceiveValue(String handled) {
                if (!"\"true\"".equals(handled)) MainActivity.super.onBackPressed();
            }
        });
    }

    @Override
    protected void onDestroy() {
        net.shutdown();
        web.destroy();
        super.onDestroy();
    }

    void js(final String code) {
        web.post(new Runnable() {
            public void run() {
                web.evaluateJavascript(code, null);
            }
        });
    }

    static String b64(String s) {
        try {
            return Base64.encodeToString(s.getBytes("UTF-8"), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    static String q(String s) {
        return JSONObject.quote(s == null ? "" : s);
    }

    static String ok(String value) {
        return "{\"ok\":true,\"value\":" + q(value) + "}";
    }

    static String err(Exception e) {
        return "{\"ok\":false,\"error\":" + q(e.getMessage()) + "}";
    }

    final class Bridge {
        @JavascriptInterface
        public String info() {
            try {
                JSONObject o = new JSONObject();
                o.put("version", getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
                o.put("sdk", Build.VERSION.SDK_INT);
                o.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "");
                o.put("device", Build.MANUFACTURER + " " + Build.MODEL);
                o.put("workspace", workspace.root().getAbsolutePath());
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String storeGet(String key) {
            return prefs.getString(key, null);
        }

        @JavascriptInterface
        public void storeSet(String key, String value) {
            prefs.edit().putString(key, value).apply();
        }

        @JavascriptInterface
        public String cacheGet(String key) {
            if (!key.matches("[0-9a-z]{1,64}")) return null;
            File f = new File(answers, key);
            if (!f.isFile()) return null;
            try {
                return new String(Workspace.readAll(new FileInputStream(f), 2000000), "UTF-8");
            } catch (Exception e) {
                return null;
            }
        }

        @JavascriptInterface
        public void cacheSet(String key, String value) {
            if (!key.matches("[0-9a-z]{1,64}")) return;
            try {
                FileOutputStream out = new FileOutputStream(new File(answers, key));
                out.write(value.getBytes("UTF-8"));
                out.close();
            } catch (Exception e) {
                Log.w(TAG, "cache write failed", e);
            }
        }

        @JavascriptInterface
        public int cacheClear() {
            int n = 0;
            File[] all = answers.listFiles();
            if (all != null) for (File f : all) if (f.delete()) n++;
            return n;
        }

        @JavascriptInterface
        public void http(final String id, String method, String url, String headersJson, String body) {
            Map<String, String> headers = new HashMap<String, String>();
            try {
                JSONObject h = new JSONObject(headersJson);
                Iterator<String> it = h.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    headers.put(k, h.getString(k));
                }
            } catch (Exception ignored) {
            }
            net.start(id, method, url, headers, body, new Net.Listener() {
                public void onHead(String id, int status, Map<String, String> h) {
                    js("window.__net(" + q(id) + ",'head'," + status + "," + q(new JSONObject(h).toString()) + ")");
                }

                public void onChunk(String id, String text) {
                    js("window.__net(" + q(id) + ",'chunk',0," + q(b64(text)) + ")");
                }

                public void onDone(String id) {
                    js("window.__net(" + q(id) + ",'done',0,'')");
                }

                public void onError(String id, String message) {
                    js("window.__net(" + q(id) + ",'error',0," + q(message) + ")");
                }
            });
        }

        @JavascriptInterface
        public void httpCancel(String id) {
            net.cancel(id);
        }

        @JavascriptInterface
        public String fsList(String path) {
            try {
                return ok(workspace.list(path));
            } catch (Exception e) {
                return err(e);
            }
        }

        @JavascriptInterface
        public String fsRead(String path) {
            try {
                return ok(workspace.read(path));
            } catch (Exception e) {
                return err(e);
            }
        }

        @JavascriptInterface
        public String fsWrite(String path, String content) {
            try {
                workspace.write(path, content);
                return ok("");
            } catch (Exception e) {
                return err(e);
            }
        }

        @JavascriptInterface
        public String fsDelete(String path) {
            try {
                return ok(String.valueOf(workspace.delete(path)));
            } catch (Exception e) {
                return err(e);
            }
        }

        @JavascriptInterface
        public void run(final String id, final String command) {
            new Thread(new Runnable() {
                public void run() {
                    try {
                        Workspace.Result r = workspace.run(command, 120000);
                        js("window.__run(" + q(id) + "," + r.code + "," + q(b64(r.out)) + ")");
                    } catch (Exception e) {
                        js("window.__run(" + q(id) + ",-1," + q(b64(String.valueOf(e.getMessage()))) + ")");
                    }
                }
            }).start();
        }

        @JavascriptInterface
        public void openUrl(String url) {
            if (url.startsWith("https://") || url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) openOutside(url);
        }

        @JavascriptInterface
        public void share(String text) {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("text/plain");
            i.putExtra(Intent.EXTRA_TEXT, text);
            startActivity(Intent.createChooser(i, "Share"));
        }
    }
}
