package io.github.hyoungshick.samuso;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;

/** AI 사무소 화면. 화면 자체는 서버에서 받아 오므로 앱을 다시 깔지 않아도 새로워진다. */
public final class MainActivity extends Activity {
    @SuppressLint("StaticFieldLeak")
    private static MainActivity shown; // 지금 떠 있는 화면. 없으면 null
    private FrameLayout root;
    private WebView web;
    private boolean failed;
    private String vapid;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bg));
        root.setOnApplyWindowInsetsListener((v, in) -> { // 상태 표시줄, 아래 단추, 자판에 가리지 않게
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
        setContentView(root);
        if (Office.host(this).isEmpty()) showConnect(""); else load("/");
        if (state == null) onLink(getIntent());
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); onLink(i); }
    @Override protected void onStart() { super.onStart(); shown = this; }
    @Override protected void onStop() { if (shown == this) shown = null; super.onStop(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); if (failed) load("/"); }
    @Override protected void onPause() { CookieManager.getInstance().flush(); if (web != null) web.onPause(); super.onPause(); }
    @Override protected void onDestroy() { if (web != null) web.destroy(); super.onDestroy(); }

    // ---- 연결 ----
    /** samuso://connect?host=..&code=..  다른 앱이나 웹페이지도 부를 수 있으므로 주소를 보여 주고 묻는다. */
    private void onLink(Intent i) {
        Uri u = i.getData();
        if (u == null || !"samuso".equals(u.getScheme())) return;
        String host = Office.cleanHost(String.valueOf(u.getQueryParameter("host"))), code = String.valueOf(u.getQueryParameter("code"));
        if (host.isEmpty() || !code.matches("[0-9]{6}")) return;
        new AlertDialog.Builder(this).setTitle("이 AI 사무소에 연결할까요?").setMessage(host)
                .setPositiveButton("연결", (d, w) -> connect(host, code)).setNegativeButton("취소", null).show();
    }

    private void connect(String host, String code) {
        Office.setHost(this, host);
        load("/start#" + Uri.encode(code));
    }

    private void showConnect(String error) {
        closeWeb();
        int gap = dp(12);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(28), gap, dp(28), gap);
        box.addView(text("AI 사무소", 24));
        box.addView(text("이미 연결된 PC의 AI 사무소에서 \u201C설정 > 기기 > 기기 추가\u201D 를 누르고, 휴대폰 카메라로 QR을 찍으면 바로 연결됩니다. 아래에 주소와 번호를 직접 적어도 됩니다.", 15));
        EditText host = field("주소 (예: ai-samuso.이름.workers.dev)", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI), code = field("번호 6자리", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        host.setText(Office.host(this));
        box.addView(host);
        box.addView(code);
        TextView msg = text(error, 14);
        msg.setTextColor(0xFFD33333);
        Button go = new Button(this);
        go.setText("연결");
        go.setOnClickListener(v -> {
            String h = Office.cleanHost(host.getText().toString());
            if (h.isEmpty()) msg.setText("주소를 확인해 주세요"); else connect(h, code.getText().toString().trim());
        });
        box.addView(go, new LinearLayout.LayoutParams(-1, dp(52)));
        box.addView(msg);
        root.addView(box, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
    }

    private void showRetry() {
        closeWeb();
        failed = true;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(28), 0, dp(28), 0);
        box.addView(text("연결하지 못했습니다", 20));
        box.addView(text("인터넷 연결을 확인해 주세요.\n" + Office.host(this), 15));
        Button again = new Button(this), other = new Button(this);
        again.setText("다시 시도");
        again.setOnClickListener(v -> load("/"));
        other.setText("주소 바꾸기");
        other.setOnClickListener(v -> { failed = false; showConnect(""); });
        box.addView(again);
        box.addView(other);
        root.addView(box, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private TextView text(String s, int size) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        t.setLineSpacing(0, 1.25f);
        t.setPadding(dp(4), dp(6), dp(4), dp(6));
        return t;
    }

    private EditText field(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setInputType(type);
        e.setSingleLine();
        e.setTextSize(16);
        return e;
    }

    // ---- 화면 ----
    private void closeWeb() {
        root.removeAllViews();
        if (web != null) { web.destroy(); web = null; }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void load(String path) {
        closeWeb();
        failed = false;
        String base = Office.base(Office.host(this));
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.bg));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString() + " SamusoApp/" + BuildConfig.VERSION_NAME);
        web.addJavascriptInterface(new Bridge(), "SamusoApp");
        web.setWebChromeClient(new android.webkit.WebChromeClient());
        web.setDownloadListener((url, agent, disposition, mime, length) -> Office.openLink(this, Uri.parse(url)));
        web.setWebViewClient(new WebViewClient() {
            // 이 앱 안에서는 내 AI 사무소만 연다. 나머지는 모두 바깥 앱으로 보낸다.
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (r.getUrl().toString().startsWith(base + "/")) return false;
                Office.openLink(MainActivity.this, r.getUrl());
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
                if (!url.startsWith(base + "/")) v.stopLoading();
            }
            // 메모리가 모자라면 안드로이드가 화면을 그리는 부품을 끝낸다. 앱까지 꺼지지 않게 하고 다시 연다.
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                if (v == web) { closeWeb(); if (shown == MainActivity.this) showRetry(); else failed = true; }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame() && v == web) v.post(() -> { if (v == web) showRetry(); });
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.loadUrl(base + path);
    }

    // ---- 알림 ----
    /** 화면의 "알림 켜기" 단추가 부른다. */
    private final class Bridge {
        @JavascriptInterface
        public void enablePush(String key) {
            runOnUiThread(() -> {
                vapid = key;
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
                else Push.enable(MainActivity.this, vapid);
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) Push.enable(this, vapid);
        else tell("{\"error\":\"휴대폰 설정 > 앱 > AI 사무소 > 알림에서 허용한 뒤 다시 눌러 주세요\"}");
    }

    private void tell(String json) {
        if (web != null) web.evaluateJavascript("window.onSamusoPush && onSamusoPush(" + JSONObject.quote(json) + ")", null);
    }

    /** 알림 주소나 오류를 보이는 화면에 넘긴다. 보이는 화면이 없으면 false */
    static boolean pushResult(JSONObject result) {
        MainActivity a = shown;
        if (a == null || a.web == null) return false;
        a.runOnUiThread(() -> a.tell(result.toString()));
        return true;
    }
}
