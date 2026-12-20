// Test stand-in (tests/android-guards.test.mjs): android.jar only has stubs that throw, and WatchInstaller makes one at load.
package android.os;
public class Handler { public Handler(Looper l) {} public final boolean post(Runnable r) { return false; } }
