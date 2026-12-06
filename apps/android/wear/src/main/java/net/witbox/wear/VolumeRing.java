package net.witbox.wear;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.View;

/** The arc around the volume screen: how loud the answers are read, out of the loudest. */
final class VolumeRing extends View {
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF box = new RectF();
    private final float width;
    private final int track, fill;
    private float part;

    VolumeRing(Context c, float widthPx, int track, int fill) {
        super(c);
        this.width = widthPx;
        this.track = track;
        this.fill = fill;
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeWidth(widthPx);
    }

    void set(float part) {
        this.part = Math.max(0f, Math.min(1f, part));
        invalidate();
    }

    @Override
    protected void onDraw(Canvas c) {
        float d = Math.min(getWidth(), getHeight()) - width * 2.4f;
        float l = (getWidth() - d) / 2f, t = (getHeight() - d) / 2f;
        box.set(l, t, l + d, t + d);
        p.setColor(track);
        c.drawArc(box, 135, 270, false, p);
        if (part > 0f) {
            p.setColor(fill);
            c.drawArc(box, 135, 270 * part, false, p);
        }
    }
}
