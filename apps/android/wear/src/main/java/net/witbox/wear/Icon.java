package net.witbox.wear;

import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.Drawable;

/** The few icons of the watch app, drawn in a 24x24 box. */
final class Icon extends Drawable {
    static final int MIC = 0, STOP = 1, SPEAKER = 2, SPEAKER_OFF = 3, LIST = 4;

    private final int type, color;
    private final boolean mirror;
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);

    Icon(int type, int color, boolean mirror) {
        this.type = type;
        this.color = color;
        this.mirror = mirror;
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeJoin(Paint.Join.ROUND);
    }

    private void fill() {
        p.setStyle(Paint.Style.FILL);
    }

    private void stroke(float w) {
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(w);
    }

    @Override
    public void draw(Canvas c) {
        Rect b = getBounds();
        float s = Math.min(b.width(), b.height()) / 24f;
        c.save();
        c.translate(b.left + (b.width() - 24 * s) / 2, b.top + (b.height() - 24 * s) / 2);
        c.scale(s, s);
        if (mirror) c.scale(-1, 1, 12, 12);
        p.setColor(color);
        switch (type) {
            case MIC:
                fill();
                c.drawRoundRect(new RectF(8.6f, 2.5f, 15.4f, 14.5f), 3.4f, 3.4f, p);
                stroke(1.9f);
                c.drawArc(new RectF(5.4f, 4.6f, 18.6f, 17.8f), 0, 180, false, p);
                c.drawLine(12, 17.8f, 12, 21.2f, p);
                c.drawLine(8.8f, 21.2f, 15.2f, 21.2f, p);
                break;
            case STOP:
                fill();
                c.drawRoundRect(new RectF(6.5f, 6.5f, 17.5f, 17.5f), 2.2f, 2.2f, p);
                break;
            case SPEAKER:
            case SPEAKER_OFF: {
                fill();
                Path sp = new Path();
                sp.moveTo(3.5f, 9.5f);
                sp.lineTo(7.5f, 9.5f);
                sp.lineTo(12.5f, 5.2f);
                sp.lineTo(12.5f, 18.8f);
                sp.lineTo(7.5f, 14.5f);
                sp.lineTo(3.5f, 14.5f);
                sp.close();
                c.drawPath(sp, p);
                stroke(1.8f);
                if (type == SPEAKER) {
                    c.drawArc(new RectF(9.5f, 8.5f, 16.5f, 15.5f), -50, 100, false, p);
                    c.drawArc(new RectF(6.5f, 5.5f, 20.5f, 18.5f), -50, 100, false, p);
                } else {
                    c.drawLine(15.6f, 9.4f, 20.8f, 14.6f, p);
                    c.drawLine(20.8f, 9.4f, 15.6f, 14.6f, p);
                }
                break;
            }
            default:
                for (int i = 0; i < 3; i++) {
                    float y = 6.5f + i * 5.5f;
                    fill();
                    c.drawCircle(5.2f, y, 1.7f, p);
                    stroke(2f);
                    c.drawLine(10f, y, 20f, y, p);
                }
        }
        c.restore();
    }

    @Override
    public void setAlpha(int alpha) {
        p.setAlpha(alpha);
    }

    @Override
    public void setColorFilter(ColorFilter cf) {
        p.setColorFilter(cf);
    }

    @Override
    public int getOpacity() {
        return PixelFormat.TRANSLUCENT;
    }
}
