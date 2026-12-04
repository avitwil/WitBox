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
}
