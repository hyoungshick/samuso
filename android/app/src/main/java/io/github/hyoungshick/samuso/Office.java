package io.github.hyoungshick.samuso;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.CookieManager;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** 연결된 AI 사무소의 주소, 서버에 알리기, 대화 링크 열기 */
final class Office {
    private Office() {}

    static String host(Context c) {
        return c.getSharedPreferences("office", 0).getString("host", "");
    }

    static void setHost(Context c, String host) {
        c.getSharedPreferences("office", 0).edit().putString("host", host).apply();
    }

    static String base(String host) {
        return (BuildConfig.DEBUG && host.startsWith("127.0.0.1:") ? "http://" : "https://") + host;
    }

    /** 적은 글이나 붙여 넣은 주소에서 서버 이름만 뽑는다. 알아볼 수 없으면 빈 글 */
    static String cleanHost(String text) {
        String s = text.trim().replaceFirst("(?i)^https?://", "").replaceFirst("[/#?].*$", "").toLowerCase();
        return s.matches("[a-z0-9-]+(\\.[a-z0-9-]+)+(:\\d+)?") ? s : "";
    }

    /** 화면이 꺼져 있을 때 서버에 알린다. 접속 열쇠는 화면이 쓰는 것을 그대로 쓴다. */
    static void post(Context c, String path, String json) {
        String base = base(host(c)), cookie = host(c).isEmpty() ? null : CookieManager.getInstance().getCookie(base);
        if (cookie == null) return;
        new Thread(() -> {
            try {
                HttpURLConnection h = (HttpURLConnection) new URL(base + path).openConnection();
                h.setConnectTimeout(8000);
                h.setReadTimeout(8000);
                h.setRequestMethod("POST");
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type", "application/json");
                h.setRequestProperty("Cookie", cookie);
                h.setRequestProperty("Origin", base);
                h.getOutputStream().write(json.getBytes(StandardCharsets.UTF_8));
                h.getResponseCode();
                h.disconnect();
            } catch (Exception e) {
                android.util.Log.w("samuso", "서버에 알리지 못함", e);
            }
        }).start();
    }

    /** 대화 링크를 그 서비스의 앱으로, 앱이 없으면 기본 브라우저로 연다. */
    static void openLink(Context c, Uri url) {
        if (!"https".equals(url.getScheme()) || url.getHost() == null) return;
        String app = switch (url.getHost()) {
            case "claude.ai" -> "com.anthropic.claude";
            case "chatgpt.com" -> "com.openai.chatgpt";
            case "gemini.google.com" -> "com.google.android.apps.bard";
            default -> null;
        };
        Intent i = new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (app != null) {
            try {
                c.startActivity(new Intent(i).setPackage(app));
                return;
            } catch (ActivityNotFoundException | SecurityException e) { /* 앱이 없거나 링크를 받지 않음 */ }
        }
        try {
            c.startActivity(i);
        } catch (ActivityNotFoundException e) {
            android.widget.Toast.makeText(c, "링크를 열 앱이 없습니다", android.widget.Toast.LENGTH_SHORT).show();
        }
    }
}
