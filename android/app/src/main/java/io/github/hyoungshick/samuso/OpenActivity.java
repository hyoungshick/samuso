package io.github.hyoungshick.samuso;

import android.app.Activity;
import android.os.Bundle;

public final class OpenActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        int id = getIntent().getIntExtra("id", 0);
        if (id > 0) Office.post(getApplicationContext(), "/api/sessions/" + id, "{\"unread\":0}");
        if (getIntent().getData() != null) Office.openLink(this, getIntent().getData());
        finish();
    }
}
