package net.witbox.app;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;

import androidx.core.graphics.PathParser;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Draws a bot's face the way the web app does (web/ui.js avatar()): a coloured shape with two
 * slanted eyes, and optionally the small status dot. The shape arrives from the server as an SVG
 * path in a 100x100 box (GET /api/mobile/summary), so a new shape needs no app update.
 */
final class Faces {
    static final int DOT_IDLE = 0xFF4CC38A, DOT_BUSY = 0xFFD97757, DOT_WAIT = 0xFFE5B454;

    private Faces() {}

    static int color(String hex, int fallback) {
        try {
            return Color.parseColor(hex);
        } catch (Throwable t) {
            return fallback;
        }
    }

    /** The dot colour for a bot status ("" = idle), or 0 (no dot) when the status is unknown. */
    static int dotFor(String status) {
        if (status == null) return 0;
        if (status.isEmpty()) return DOT_IDLE;
        return "waiting".equals(status) ? DOT_WAIT : DOT_BUSY;
    }

    /**
     * @param bot  a bot object of the summary: color, path, eye, gaze[2]
     * @param size bitmap width and height in pixels
     * @param dot  0 for none, else the ARGB colour of the status dot
     * @param ring colour drawn around the dot so it reads on the surface behind (the background)
     */
    static Bitmap draw(JSONObject bot, int size, int dot, int ring) {
        return draw(bot, size, dot, ring, false);
    }

    /** @param dotLeft the status dot sits at the bottom left (right-to-left layouts) instead of the bottom right */
    static Bitmap draw(JSONObject bot, int size, int dot, int ring, boolean dotLeft) {
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        float s = size / 100f;
        c.save();
        c.scale(s, s);

        Path body = null;
        try {
            body = PathParser.createPathFromPathData(bot.optString("path"));
        } catch (Throwable ignored) {
        }
        // A solid body, as in the web app: lit from the upper left (a light tint there, the bot's colour, a
        // darker shade at the lower right), a soft highlight, a shade along the bottom, and a shadow on the
        // ground under it. The face is drawn a little smaller, from the top, to leave room for that shadow.
        int base = color(bot.optString("color"), 0xFFD97757);
        p.setShader(new RadialGradient(50, 97, 34, new int[] {0x80000000, 0x00000000}, null, Shader.TileMode.CLAMP));
        c.save();
        c.scale(1f, 0.19f, 50, 97);
        c.drawCircle(50, 97, 34, p);
        c.restore();
        c.scale(0.94f, 0.94f, 50, 0);
        p.setShader(new RadialGradient(36, 28, 76, new int[] {tone(base, 0.38f), base, tone(base, -0.42f)}, new float[] {0f, 0.45f, 1f}, Shader.TileMode.CLAMP));
        drawBody(c, body, p);
        p.setShader(new LinearGradient(0, 6, 0, 94, new int[] {0x00000000, 0x00000000, 0x4D000000}, new float[] {0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        drawBody(c, body, p);
        p.setShader(new RadialGradient(35, 25, 32, new int[] {0x8CFFFFFF, 0x00FFFFFF}, null, Shader.TileMode.CLAMP));
        drawBody(c, body, p);
        p.setShader(null);

        JSONArray g = bot.optJSONArray("gaze");
        float gx = g == null ? 0 : (float) g.optDouble(0, 0), gy = g == null ? 0 : (float) g.optDouble(1, 0);
        p.setColor(color(bot.optString("eye"), 0xFF17171A));
        c.translate(gx, gy);
        eye(c, p, 35, 36.5f, 8, 19, 39, 46);
        eye(c, p, 55, 34, 10, 24, 60, 46);
        c.restore();

        if (dot != 0) {
            float r = size * 0.13f, cx = dotLeft ? r + size * 0.03f : size - r - size * 0.03f, cy = size - r - size * 0.02f;
            p.setColor(ring);
            c.drawCircle(cx, cy, r + size * 0.05f, p);
            p.setColor(dot);
            c.drawCircle(cx, cy, r, p);
        }
        return bmp;
    }

    private static void drawBody(Canvas c, Path body, Paint p) {
        if (body != null) c.drawPath(body, p);
        else c.drawCircle(50, 50, 44, p);
    }

    /** The colour moved toward white (t > 0) or toward black (t < 0). */
    private static int tone(int col, float t) {
        int to = t > 0 ? 255 : 0;
        float k = Math.abs(t);
        int r = Math.round(Color.red(col) + (to - Color.red(col)) * k), g = Math.round(Color.green(col) + (to - Color.green(col)) * k), b = Math.round(Color.blue(col) + (to - Color.blue(col)) * k);
        return Color.argb(255, r, g, b);
    }

    private static void eye(Canvas c, Paint p, float x, float y, float w, float h, float px, float py) {
        c.save();
        Matrix m = new Matrix();
        m.setRotate(-20, px, py);
        c.concat(m);
        c.drawRoundRect(new RectF(x, y, x + w, y + h), w / 2, w / 2, p);
        c.restore();
    }
}
