package net.witbox.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Home-screen widget: talk to a bot (see Widgets). */
public class TalkWidget extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        Widgets.updateAll(c, false); // at once, from what is cached
        final PendingResult pr = goAsync();
        Widgets.refresh(c, () -> {
            try {
                pr.finish();
            } catch (Throwable ignored) {
            }
        });
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) {
        Widgets.updateAll(c, true);
    }

    @Override
    public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        int id = i.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0);
        if ((Widgets.ACTION_SELECT.equals(a) || Widgets.ACTION_PAGE.equals(a)) && !Widgets.fromUs(c, i)) return;   // another app's
        if (Widgets.ACTION_SELECT.equals(a)) {
            Widgets.sp(c).edit().putString("talk_bot", String.valueOf(i.getStringExtra(Widgets.EXTRA_BOT))).apply();
            Widgets.updateAll(c, false);
            return;
        }
        if (Widgets.ACTION_PAGE.equals(a)) {
            int page = 0;
            try {
                page = Integer.parseInt(String.valueOf(i.getStringExtra(Widgets.EXTRA_BOT)));
            } catch (Throwable ignored) {
            }
            Widgets.sp(c).edit().putInt("page_" + id, page).apply();
            Widgets.updateAll(c, false);
            return;
        }
        super.onReceive(c, i);
    }
}
