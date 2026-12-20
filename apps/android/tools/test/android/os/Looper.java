// Test stand-in (tests/android-guards.test.mjs): android.jar only has stubs that throw, and WatchInstaller makes one at load.
package android.os;
public final class Looper { public static Looper getMainLooper() { return null; } }
