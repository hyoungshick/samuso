package io.github.hyoungshick.samuso;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONException;
import org.json.JSONObject;

/** 시험용 앱에만 있다: 알림 모양과 눌렀을 때를 확인한다. */
public final class TryPush extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        try { Push.show(c, new JSONObject(i.getStringExtra("j"))); } catch (JSONException e) { throw new IllegalStateException(e); }
    }
}
