package net.witbox.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Home-screen widget: the dashboard (see Widgets). */
public class DashWidget extends AppWidgetProvider {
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
}
