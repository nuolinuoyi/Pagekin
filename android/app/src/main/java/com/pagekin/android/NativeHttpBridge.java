package com.pagekin.android;

import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 通过原生 HTTP 栈代理跨域请求，绕过 WebView 的 CORS 限制并支持流式读取 */
public class NativeHttpBridge {

    private static final int CONNECT_TIMEOUT_MS = 30000;
    private static final int READ_TIMEOUT_MS = 600000;

    private final WebView mWebView;
    private final ExecutorService mExecutor = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> mConnections = new ConcurrentHashMap<>();

    public NativeHttpBridge(WebView webView) {
        mWebView = webView;
    }

    @JavascriptInterface
    public void request(final String id, final String url, final String method, final String headersJson,
                        final String body, final boolean stream) {
        mExecutor.execute(() -> execute(id, url, method, headersJson, body, stream));
    }

    @JavascriptInterface
    public void abort(String id) {
        HttpURLConnection connection = mConnections.remove(id);
        if (connection != null) {
            connection.disconnect();
        }
    }

    private void execute(String id, String url, String method, String headersJson, String body, boolean stream) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            mConnections.put(id, connection);
            connection.setRequestMethod(method.isEmpty() ? "GET" : method);
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            applyHeaders(connection, headersJson);
            if (body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(method)) {
                connection.setDoOutput(true);
                byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(payload);
                    out.flush();
                }
            }
            int status = connection.getResponseCode();
            emitHeaders(id, status, connection);
            InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (input == null) {
                input = connection.getInputStream();
            }
            if (stream) {
                streamBody(id, input);
            } else {
                byte[] data = readAll(input);
                emitChunk(id, data);
            }
            emitEnd(id);
        } catch (IOException error) {
            emitError(id, error.getMessage() == null ? error.toString() : error.getMessage());
        } catch (JSONException error) {
            emitError(id, "请求头解析失败: " + error.getMessage());
        } finally {
            mConnections.remove(id);
            if (connection != null) connection.disconnect();
        }
    }

    private void applyHeaders(HttpURLConnection connection, String headersJson) throws JSONException {
        if (headersJson == null || headersJson.isEmpty()) return;
        JSONObject headers = new JSONObject(headersJson);
        Iterator<String> keys = headers.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            connection.setRequestProperty(key, headers.optString(key));
        }
    }

    private void streamBody(String id, InputStream input) throws IOException {
        BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8));
        char[] buffer = new char[4096];
        int read;
        while ((read = reader.read(buffer)) != -1) {
            byte[] chunk = new String(buffer, 0, read).getBytes(StandardCharsets.UTF_8);
            emitChunk(id, chunk);
        }
    }

    private byte[] readAll(InputStream input) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private void emitHeaders(String id, int status, HttpURLConnection connection) throws JSONException {
        JSONObject payload = new JSONObject();
        payload.put("id", id);
        payload.put("type", "headers");
        payload.put("status", status);
        JSONObject headers = new JSONObject();
        for (Map.Entry<String, List<String>> entry : connection.getHeaderFields().entrySet()) {
            if (entry.getKey() == null || entry.getValue() == null) continue;
            headers.put(entry.getKey(), String.join(", ", entry.getValue()));
        }
        payload.put("headers", headers);
        emit(payload);
    }

    private void emitChunk(String id, byte[] data) {
        if (data.length == 0) return;
        try {
            JSONObject payload = new JSONObject();
            payload.put("id", id);
            payload.put("type", "chunk");
            payload.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
            emit(payload);
        } catch (JSONException error) {
            emitError(id, error.getMessage() == null ? error.toString() : error.getMessage());
        }
    }

    private void emitEnd(String id) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("id", id);
            payload.put("type", "end");
            emit(payload);
        } catch (JSONException error) {
            emitError(id, error.getMessage() == null ? error.toString() : error.getMessage());
        }
    }

    private void emitError(String id, String message) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("id", id);
            payload.put("type", "error");
            payload.put("message", message);
            emit(payload);
        } catch (JSONException error) {
            // 事件构造失败时不再向上层传播
        }
    }

    private void emit(JSONObject payload) {
        final String encoded = Base64.encodeToString(payload.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        mWebView.post(() -> mWebView.evaluateJavascript(
                "window.__pagekinHttp && window.__pagekinHttp.onEvent('" + encoded + "')", null));
    }
}
