// The Android app's guards that run without a phone: the pure checks are run on
// this machine's JVM against the compiled debug classes (apps/android/tools/test/), the rest is read from the sources.
// Needs a debug build first, and JDK 17+ and the Android SDK (platform 35); skipped without them:
//   (cd apps/android && ./gradlew -PwitboxAbis=x86_64 assembleStandardDebug) && node tests/android-guards.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..'), AND = path.join(ROOT, 'apps/android');
let pass = 0, fail = 0; const failed = [];
function test(name, fn) { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; failed.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message || e).slice(0, 600)); } }
const ok = (v, what) => { if (!v) throw new Error(what); };
const src = (f) => fs.readFileSync(path.join(AND, f), 'utf8');

const SDK = process.env.ANDROID_HOME || path.join(os.homedir(), 'Android/Sdk'), AJ = path.join(SDK, 'platforms/android-35/android.jar');
const JDK = [process.env.JAVA_HOME, '/usr/lib/jvm/java-21-openjdk-amd64', '/usr/lib/jvm/java-17-openjdk-amd64'].find((j) => j && fs.existsSync(path.join(j, 'bin/javac')));
const CLASSES = path.join(AND, 'app/build/intermediates/javac/standardDebug/compileStandardDebugJavaWithJavac/classes');
if (JDK && fs.existsSync(AJ) && fs.existsSync(path.join(CLASSES, 'net/witbox/app/MainActivity.class'))) {
  test('only the app\'s own page is the app\'s page; a watch address is a literal local one (GuardsCheck)', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wbag-')), T = path.join(AND, 'tools/test');
    try {
      execFileSync(path.join(JDK, 'bin/javac'), ['-cp', `${CLASSES}:${AJ}`, '-d', out, path.join(T, 'android/os/Looper.java'), path.join(T, 'android/os/Handler.java'), path.join(T, 'net/witbox/app/GuardsCheck.java')], { stdio: 'pipe' });
      ok(execFileSync(path.join(JDK, 'bin/java'), ['-cp', `${out}:${CLASSES}:${AJ}`, 'net.witbox.app.GuardsCheck'], { stdio: 'pipe' }).toString().trim() === 'ok', 'no ok');
    } catch (e) { throw new Error(String(e.stderr || e.message)); } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });
} else console.log('  skip GuardsCheck (needs a debug build, a JDK and the Android SDK)');

test('the bridge answers only the app\'s own page, and the key is enforced from _hello', () => {
  const m = src('app/src/main/java/net/witbox/app/MainActivity.java');
  ok(/if \(!isShell\(pathOn\(webView\.getUrl\(\), Net\.origin\(this\)\)\)\) \{[^}]*return;/.test(m), 'handleMessage does not check the top page\'s path');
  ok(m.indexOf('isShell(pathOn(webView.getUrl()') < m.indexOf('"_hello".equals(cmd)'), 'the path check comes after _hello');
  ok(/window\.cbNative\.key\([^\n]*\n\s*bridgeKeyInUse = true;/.test(m), 'the key is not enforced from _hello');
  ok(/return isShell\(path\) \? path : null;/.test(m) && /return isShell\(p\) \? p : null;/.test(m), 'an intent can open any page on the server');
});

test('debug builds are never signed with the release key', () => {
  for (const f of ['app/build.gradle', 'wear/build.gradle']) {
    const debug = /\n {8}debug \{([\s\S]*?)\n {8}\}/.exec(src(f));
    ok(debug && /signingConfig signingConfigs\.debug\s*$/.test(debug[1].trim()) && !/signingConfigs\.release/.test(debug[1]), f + ': debug { … } may use the release key');
  }
});

test('the widgets take the app\'s own actions only with the installation\'s value', () => {
  ok(/\(Widgets\.ACTION_SELECT\.equals\(a\) \|\| Widgets\.ACTION_PAGE\.equals\(a\)\) && !Widgets\.fromUs\(c, i\)\) return;/.test(src('app/src/main/java/net/witbox/app/TalkWidget.java')), 'TalkWidget');
  ok(/ACTION_PINNED\.equals\(i\.getAction\(\)\)\) \{[^\n]*\n\s*if \(!Widgets\.fromUs\(c, i\)\) return;/.test(src('app/src/main/java/net/witbox/app/BoardWidget.java')), 'BoardWidget');
  const w = src('app/src/main/java/net/witbox/app/Widgets.java');
  ok(/putExtra\(EXTRA_TOKEN, token\(c\)\)/.test(w) && /MessageDigest\.isEqual/.test(w), 'the taps carry no value, or it is not compared');
  ok(/ACTION_PINNED\)[\s\S]{0,300}putExtra\(Widgets\.EXTRA_TOKEN, Widgets\.token\(this\)\)/.test(src('app/src/main/java/net/witbox/app/MainActivity.java')), 'the pin callback carries no value');
});

test('only a watch the owner knows gets the server\'s address and update steps', () => {
  const b = src('app/src/main/java/net/witbox/app/WearBridge.java');
  ok(/Net\.setWatchDirect\(c, on\);\s*Object\[\] w = watch\(c, true\);/.test(b), 'connectWatch');
  ok((b.match(/Object\[\] w = watch\(c, true\)/g) || []).length === 4, 'answer / updateWatch / pushUpdate do not all ask for a known watch');
  ok(/PATH_UPDATE_STATE\.equals\(path\) && updating\.get\(\) && Watches\.known\(/.test(b), 'update steps are taken from any watch');
  ok(/if \(knownOnly && !Watches\.known\(c, n\.getId\(\)\)\) continue;/.test(b) && /if \(knownOnly\) return null;/.test(b), 'watch(c, true) falls back to another watch');
});

console.log(`\n${pass} passed, ${fail} failed${fail ? ': ' + failed.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
