package com.pagekin.android;

import android.os.Bundle;
import android.webkit.ValueCallback;

import com.getcapacitor.BridgeActivity;

/** Pagekin Android 主入口：承载 WebView 渲染层、原生 HTTP 桥与返回键处理 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(
                    new NativeHttpBridge(getBridge().getWebView()), "PagekinHttp");
            getBridge().getWebView().addJavascriptInterface(
                    new NativeFsBridge(this), "PagekinFs");
        }
    }

    @Override
    public void onBackPressed() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            super.onBackPressed();
            return;
        }
        getBridge().getWebView().evaluateJavascript(
            "window.__pagekinHandleBack ? window.__pagekinHandleBack() : false",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String handled) {
                    if (!"true".equals(handled)) {
                        MainActivity.super.onBackPressed();
                    }
                }
            });
    }
}
