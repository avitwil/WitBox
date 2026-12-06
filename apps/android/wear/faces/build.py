#!/usr/bin/env python3
"""Builds WitBox's watch faces: one small package per style and colour, written in the Watch Face Format (no code).

The watch app carries them (assets/faces) and installs the chosen one by itself on Wear OS 6 (Watch Face Push, see
FacePush.java). Each face shows the WitBox mark, the time and the date in the middle and the owner's elements around
them; the elements are complications fed by the watch app (Comp.java), so what they say is chosen in WitBox.

Every package gets a validation token from Google's validator (a Java tool, fetched once and checked by its hash);
the tokens go to assets/faces/faces.json. The faces are signed with their own key (not the app's): the file next to
the app's keystore named witbox-faces.jks, made here on the first run; without keystore.properties a throwaway key.

  python3 build.py            builds all into ../src/main/assets/faces
  python3 build.py orbit      only the packages of one style (for trying things out)
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ANDROID = HERE.parent.parent
OUT = HERE.parent / 'src/main/assets/faces'
WORK = HERE / 'build'
SDK = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or Path.home() / 'Android/Sdk')
BT = sorted((SDK / 'build-tools').iterdir())[-1]
PLATFORM = sorted((SDK / 'platforms').iterdir())[-1] / 'android.jar'
APP = 'net.witbox.app'
PROVIDER = APP + '/net.witbox.wear.Comp$S%d'
VALIDATOR = ('https://dl.google.com/dl/android/maven2/com/google/android/wearable/watchface/validator/'
             'validator-push-cli/1.1.0-alpha01/validator-push-cli-1.1.0-alpha01.jar',
             '04dc20a0994df3eaebf025e107f7589c147b2ce8a2c628745e01a5c0a63fe4dd')

BG, TEXT, DIM, SURFACE = '#ff0b0b0c', '#ffececec', '#ff9a9a9f', '#ff1a1a1c'
COLORS = {'coral': '#ffd97757', 'blue': '#ff4c8df6', 'green': '#ff4cc38a', 'purple': '#ffa78bfa', 'yellow': '#ffe5b454', 'white': '#ffececec'}
NAMES = {'orbit': ('WitBox Orbit', 'WitBox מסלול'), 'minimal': ('WitBox Minimal', 'WitBox נקי'),
         'corners': ('WitBox Corners', 'WitBox פינות'), 'bold': ('WitBox Bold', 'WitBox מודגש')}
OPEN = '<Launch target="%s/net.witbox.wear.MainActivity"/>' % APP


def font(size, color, body, weight='NORMAL'):
    return '<Font family="SYNC_TO_DEVICE" size="%d" color="%s" weight="%s">%s</Font>' % (size, color, weight, body)


def chip(n, x, y, w, h, accent, kind='SHORT_TEXT', surface=True, big=30, small=18):
    """One element: its value over its label on a small surface like the app's cards. Fed by the watch app's n-th
    data source; the owner may point the slot at anything else on the watch."""
    r = min(h // 2, 26)
    back = ('<PartDraw x="0" y="0" width="%d" height="%d"><Variant mode="AMBIENT" target="alpha" value="0"/>'
            '<RoundRectangle x="0" y="0" width="%d" height="%d" cornerRadiusX="%d" cornerRadiusY="%d"><Fill color="%s"/></RoundRectangle></PartDraw>'
            % (w, h, w, h, r, r, SURFACE)) if surface else ''
    vh = int(h * 0.56)

    def body(t):
        return ('<Complication type="%s">%s'
                '<PartText x="4" y="%d" width="%d" height="%d"><Text align="CENTER" ellipsis="TRUE">%s</Text></PartText>'
                '<PartText x="4" y="%d" width="%d" height="%d"><Text align="CENTER" ellipsis="TRUE">%s</Text></PartText>'
                '</Complication>') % (
            t, back, int(h * 0.08), w - 8, vh, font(big, TEXT, '<Template>%s<Parameter expression="[COMPLICATION.TEXT]"/></Template>', 'BOLD'),
            int(h * 0.58), w - 8, h - int(h * 0.62), font(small, accent, '<Template>%s<Parameter expression="[COMPLICATION.TITLE]"/></Template>'))
    types = [kind] + [t for t in ('SHORT_TEXT', 'LONG_TEXT') if t != kind]
    return ('<ComplicationSlot slotId="%d" x="%d" y="%d" width="%d" height="%d" supportedTypes="%s EMPTY">'
            '<DefaultProviderPolicy defaultSystemProvider="EMPTY" defaultSystemProviderType="EMPTY" primaryProvider="%s" primaryProviderType="%s"/>'
            '<BoundingRoundBox x="0" y="0" width="%d" height="%d" outlinePadding="2"/>%s</ComplicationSlot>'
            ) % (n, x, y, w, h, ' '.join(types), PROVIDER % n, kind, w, h, ''.join(body(t) for t in types))


def logo(x, y, s):
    return '<PartImage x="%d" y="%d" width="%d" height="%d">%s<Image resource="logo"/></PartImage>' % (x, y, s, s, OPEN)


def clock(x, y, w, h, size, color, fmt='hh:mm', weight='BOLD'):
    return ('<DigitalClock x="%d" y="%d" width="%d" height="%d">'
            '<TimeText format="%s" hourFormat="SYNC_TO_DEVICE" align="CENTER" x="0" y="0" width="%d" height="%d">%s</TimeText></DigitalClock>'
            ) % (x, y, w, h, fmt, w, h, '<Font family="SYNC_TO_DEVICE" size="%d" color="%s" weight="%s"/>' % (size, color, weight))


def date(x, y, w, h, size, color):
    return ('<PartText x="%d" y="%d" width="%d" height="%d"><Text align="CENTER">%s</Text></PartText>') % (
        x, y, w, h, font(size, color, '<Template>%s %d %s<Parameter expression="[DAY_OF_WEEK_S]"/><Parameter expression="[DAY]"/><Parameter expression="[MONTH_S]"/></Template>'))


def ring(color, width=3, inset=6):
    d = 450 - 2 * inset
    return ('<PartDraw x="%d" y="%d" width="%d" height="%d"><Variant mode="AMBIENT" target="alpha" value="90"/>'
            '<Ellipse x="0" y="0" width="%d" height="%d"><Stroke color="%s" thickness="%d"/></Ellipse></PartDraw>') % (inset, inset, d, d, d, d, color, width)


def scene(style, a):
    """The mark, the time and the date in the middle; the elements around them."""
    if style == 'orbit':       # above, both sides, below: the same picture as the dashboard tile
        return (logo(187, 112, 76) + clock(118, 186, 214, 84, 74, TEXT) + date(110, 268, 230, 34, 24, a)
                + chip(1, 125, 28, 200, 76, a, 'LONG_TEXT') + chip(2, 8, 180, 108, 96, a, small=15) + chip(3, 334, 180, 108, 96, a, small=15) + chip(4, 125, 346, 200, 76, a, 'LONG_TEXT'))
    if style == 'minimal':     # a large clock, two quiet lines of text under it
        return (logo(180, 52, 90) + clock(45, 148, 360, 116, 108, TEXT) + date(75, 262, 300, 38, 28, a)
                + chip(1, 70, 318, 150, 70, a, surface=False, big=28, small=17) + chip(2, 230, 318, 150, 70, a, surface=False, big=28, small=17))
    if style == 'corners':     # a ring in the accent colour and four round elements between it and the clock
        return (ring(a) + logo(187, 96, 76) + clock(110, 172, 230, 84, 76, TEXT) + date(110, 256, 230, 34, 24, a)
                + chip(1, 54, 70, 112, 86, a, small=15) + chip(2, 284, 70, 112, 86, a, small=15) + chip(3, 54, 296, 112, 86, a, small=15) + chip(4, 284, 296, 112, 86, a, small=15))
    if style == 'bold':        # the hours over the minutes, the hours in the accent colour
        return (logo(193, 30, 64) + clock(125, 92, 200, 124, 124, a, 'hh') + clock(125, 204, 200, 124, 124, TEXT, 'mm') + date(110, 334, 230, 34, 24, DIM)
                + chip(1, 10, 176, 110, 96, a, small=15) + chip(2, 330, 176, 110, 96, a, small=15) + chip(3, 145, 374, 160, 56, a, big=24, small=15))
    raise SystemExit('unknown style ' + style)


def run(*a, **k):
    r = subprocess.run([str(x) for x in a], capture_output=True, text=True, **k)
    if r.returncode:
        raise SystemExit('FAILED: %s\n%s%s' % (' '.join(str(x) for x in a[:3]), r.stdout, r.stderr))
    return r.stdout + r.stderr


def validator():
    jar = Path.home() / '.cache/witbox-wff' / VALIDATOR[0].rsplit('/', 1)[1]
    if not jar.exists():
        jar.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(VALIDATOR[0], jar)
    if hashlib.sha256(jar.read_bytes()).hexdigest() != VALIDATOR[1]:
        jar.unlink()
        raise SystemExit('the watch face validator did not match its expected hash')
    return jar


def key():
    """(keystore, password, alias): the faces' own key next to the app's, or a throwaway one."""
    props = {}
    f = ANDROID / 'keystore.properties'
    if f.exists():
        for line in f.read_text().splitlines():
            if '=' in line and not line.startswith('#'):
                k, v = line.split('=', 1)
                props[k.strip()] = v.strip()
    if props.get('storeFile'):
        ks, pw = (ANDROID / props['storeFile']).resolve().parent / 'witbox-faces.jks', props['storePassword']
    else:
        ks, pw = WORK / 'throwaway-faces.jks', 'android'
    if not ks.exists():
        ks.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(['keytool', '-genkeypair', '-keystore', str(ks), '-storepass:env', 'WB_KS', '-keypass:env', 'WB_KS', '-alias', 'faces', '-keyalg', 'RSA',
                        '-keysize', '2048', '-validity', '10000', '-dname', 'CN=WitBox watch faces'], check=True, env={**os.environ, 'WB_KS': pw}, capture_output=True)
    return ks, pw, 'faces'


def main():
    only = sys.argv[1:]
    version = (ANDROID / '../../VERSION').resolve().read_text().strip()
    a, b, c = (int(x) for x in version.split('.'))
    code = a * 10000 + b * 100 + c
    shutil.rmtree(WORK / 'apk', ignore_errors=True)
    OUT.mkdir(parents=True, exist_ok=True)
    jar, (ks, pw, alias) = validator(), key()
    src = Image.open(HERE.parent / 'src/main/res/drawable-nodpi/ic_launcher_foreground.png').convert('RGBA')
    mark = src.crop((84, 84, 348, 348)).resize((144, 144), Image.LANCZOS)
    index = {}
    if only and (OUT / 'faces.json').exists():
        index = json.loads((OUT / 'faces.json').read_text())['faces']
    for style in NAMES:
        if only and style not in only:
            continue
        for color, accent in COLORS.items():
            fid, pkg = '%s-%s' % (style, color), '%s.watchfacepush.%s.%s' % (APP, style, color)
            d = WORK / 'apk' / fid
            for sub in ('res/raw', 'res/xml', 'res/values', 'res/values-iw', 'res/drawable-nodpi'):
                (d / sub).mkdir(parents=True)
            (d / 'res/raw/watchface.xml').write_text('<?xml version="1.0" encoding="utf-8"?>\n<WatchFace width="450" height="450">'
                                                     '<Metadata key="CLOCK_TYPE" value="DIGITAL"/><Metadata key="PREVIEW_TIME" value="10:08:32"/>'
                                                     '<Scene backgroundColor="%s">%s</Scene></WatchFace>\n' % (BG, scene(style, accent)))
            (d / 'res/xml/watch_face_info.xml').write_text('<?xml version="1.0" encoding="utf-8"?>\n<WatchFaceInfo><Preview value="@drawable/preview"/>'
                                                           '<Category value="CATEGORY_EMPTY"/><MultipleInstancesAllowed value="false"/><Editable value="true"/></WatchFaceInfo>\n')
            for sub, i in (('values', 0), ('values-iw', 1)):
                (d / 'res' / sub / 'strings.xml').write_text('<resources><string name="app_name">%s</string></resources>\n' % NAMES[style][i])
            mark.save(d / 'res/drawable-nodpi/logo.png')
            pv = ANDROID.parent.parent / 'assets/faces' / (fid + '.png')     # a picture of the face itself, also shown in Settings
            (Image.open(pv).convert('RGB').resize((300, 300), Image.LANCZOS) if pv.exists() else mark.convert('RGB')).save(d / 'res/drawable-nodpi/preview.png')
            (d / 'AndroidManifest.xml').write_text(
                '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="%s">'
                '<uses-feature android:name="android.hardware.type.watch"/>'
                '<application android:label="@string/app_name" android:hasCode="false">'
                '<meta-data android:name="com.google.android.wearable.standalone" android:value="true"/>'
                '<property android:name="com.google.wear.watchface.format.version" android:value="1"/>'
                '</application></manifest>\n' % pkg)
            run(BT / 'aapt2', 'compile', '--dir', d / 'res', '-o', d / 'res.zip')
            run(BT / 'aapt2', 'link', '-o', d / 'u.apk', '-I', PLATFORM, '--manifest', d / 'AndroidManifest.xml', '--min-sdk-version', '33',
                '--target-sdk-version', '33', '--version-code', code, '--version-name', version, d / 'res.zip')
            run(BT / 'zipalign', '-f', '4', d / 'u.apk', d / 'a.apk')
            apk = OUT / (fid + '.apk')
            run(BT / 'apksigner', 'sign', '--ks', ks, '--ks-pass', 'env:WB_KS', '--ks-key-alias', alias, '--out', apk, d / 'a.apk', env={**os.environ, 'WB_KS': pw})
            Path(str(apk) + '.idsig').unlink(missing_ok=True)
            out = run('java', '-jar', jar, '--apk_path', apk.resolve(), '--package_name', APP)
            token = next((line.split(':', 1)[1].strip() for line in out.splitlines() if 'token' in line.lower() and ':' in line), '')
            if not token:
                raise SystemExit('no validation token for %s:\n%s' % (fid, out))
            index[fid] = {'package': pkg, 'token': token, 'style': style, 'color': color}
            print(fid, apk.stat().st_size, 'bytes')
    (OUT / 'faces.json').write_text(json.dumps({'version': code, 'faces': index}, indent=1) + '\n')


if __name__ == '__main__':
    main()
