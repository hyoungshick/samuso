package io.github.hyoungshick.samuso;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;
import org.unifiedpush.android.connector.FailedReason;
import org.unifiedpush.android.connector.PushService;
import org.unifiedpush.android.connector.UnifiedPush;
import org.unifiedpush.android.connector.data.PushEndpoint;
import org.unifiedpush.android.connector.data.PushMessage;

/** 서버가 보낸 알림을 받는다. 앱을 닫아 두어도 동작한다. */
public final class Push extends PushService {
    static final String CHANNEL = "done", INSTANCE = "default";

    /** 이 휴대폰의 구글 플레이 서비스로 알림 주소를 받는다. 결과는 onNewEndpoint 로 온다. */
    static void enable(Context c, String vapid) {
        channel(c);
        if (!UnifiedPush.getDistributors(c).contains(c.getPackageName())) {
            MainActivity.pushResult(error("이 휴대폰에는 구글 플레이 서비스가 없어 알림을 받을 수 없습니다"));
            return;
        }
        UnifiedPush.saveDistributor(c, c.getPackageName());
        UnifiedPush.register(c, INSTANCE, null, vapid);
    }

    static void channel(Context c) {
        c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, "대화가 끝났을 때", NotificationManager.IMPORTANCE_HIGH));
    }

    private static JSONObject error(String text) {
        try { return new JSONObject().put("error", text); } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    @Override
    public void onNewEndpoint(PushEndpoint e, String instance) {
        try {
            JSONObject s = new JSONObject().put("endpoint", e.getUrl()).put("p256dh", e.getPubKeySet().getPubKey()).put("auth", e.getPubKeySet().getAuth());
            // 화면이 열려 있으면 화면이 저장하고 결과를 보여 준다. 닫혀 있을 때 주소가 바뀌면 직접 알린다.
            if (!MainActivity.pushResult(s)) Office.post(getApplicationContext(), "/api/push", new JSONObject().put("sub", s).toString());
        } catch (JSONException | NullPointerException x) {
            MainActivity.pushResult(error("알림 주소를 읽지 못했습니다"));
        }
    }

    @Override
    public void onRegistrationFailed(FailedReason reason, String instance) {
        MainActivity.pushResult(error(reason == FailedReason.NETWORK ? "인터넷 연결을 확인하고 다시 눌러 주세요" : "알림을 켜지 못했습니다 (" + reason + ")"));
    }

    @Override
    public void onUnregistered(String instance) { }

    @Override
    public void onMessage(PushMessage m, String instance) {
        if (!m.getDecrypted()) return;
        try {
            show(this, new JSONObject(new String(m.getContent(), StandardCharsets.UTF_8)));
        } catch (JSONException e) {
            android.util.Log.w("samuso", "알 수 없는 알림", e);
        }
    }

    static void show(Context c, JSONObject j) {
        int id = j.optInt("id");
        String url = j.optString("url");
        Intent open = url.startsWith("https://") ? new Intent(c, OpenActivity.class).setData(Uri.parse(url)).putExtra("id", id) : new Intent(c, MainActivity.class);
        channel(c);
        c.getSystemService(NotificationManager.class).notify("sd", id, new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.note).setColor(0xFF2440B8)
                .setContentTitle(j.optString("title")).setContentText(j.optString("body"))
                .setStyle(new Notification.BigTextStyle().bigText(j.optString("body")))
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .build());
    }
}
