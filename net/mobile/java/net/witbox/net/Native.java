package net.witbox.net;

/**
 * libwitboxnet.so (net/mobile/lib): Tailscale's tsnet plus the token-gated loopback proxy, in this process.
 * Strings come back as UTF-8 bytes (null = empty / no error). Use NetNode, not this class.
 */
final class Native {
    private Native() {}

    static native byte[] start(String dir, String hostname, String controlUrl, String target);

    static native void stop();

    static native byte[] logout();

    static native byte[] status();

    /** Blocks until the status is newer than {@code since} (its "seq") or the timeout passed. */
    static native byte[] waitStatus(long since, int timeoutMs);

    static native byte[] enterUrl(String next);

    static native byte[] token();

    static native byte[] setNetwork(String json);

    /** The Android network (Network.getNetworkHandle()) the node's sockets go out on; 0 = the default network. */
    static native void bindNetwork(long handle);

    // the watch installer (net/adbw): each answers JSON, {"ok":true,...} or {"error":"..."}
    static native byte[] adbPair(String dir, String addr, String code, String name);

    static native byte[] adbShell(String dir, String addr, String cmd);

    static native byte[] adbInstall(String dir, String addr, String file);

    static native byte[] adbProgress();

    static native byte[] adbFindPort(String dir, String host);
}
