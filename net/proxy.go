package main

import (
	"context"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"
	"time"
	"unicode/utf8"

	"tailscale.com/client/tailscale/apitype"
)

// whoIser resolves a tailnet peer address to its identity (implemented by tsnet's LocalClient).
type whoIser interface {
	WhoIs(ctx context.Context, remoteAddr string) (*apitype.WhoIsResponse, error)
}

type whoKey struct{}

// stripIdentity deletes every client-supplied Tailscale-* header, including the "Tailscale_User_Login" spelling
// that CGI-style backends would fold into the same variable. Nothing a client sends in that namespace survives.
func stripIdentity(h http.Header) {
	for k := range h {
		if strings.HasPrefix(strings.ToLower(strings.ReplaceAll(k, "_", "-")), "tailscale-") {
			delete(h, k)
		}
	}
}

// headerValue mirrors `tailscale serve`: ASCII as is, other UTF-8 as RFC 2047 Q-encoding, invalid UTF-8 dropped.
func headerValue(v string) string {
	if !utf8.ValidString(v) {
		return ""
	}
	return mime.QEncoding.Encode("utf-8", v)
}

// newProxy returns the handler that forwards everything (HTTP, WebSocket upgrades, streams) to the unix socket,
// replacing the Tailscale-* identity headers with what WhoIs says about the peer that opened the connection.
func newProxy(socket string, who whoIser) http.Handler {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	rp := &httputil.ReverseProxy{
		FlushInterval: -1, // flush every write: SSE, chunked streams and progress output are never buffered
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, "unix", socket)
			},
			MaxIdleConns: 64, MaxIdleConnsPerHost: 64, IdleConnTimeout: 90 * time.Second,
			DisableCompression: true, // pass bodies through untouched
			// no ResponseHeaderTimeout: long-running requests (bot replies, big uploads) are legitimate
		},
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme, r.Out.URL.Host = "http", "witbox"
			r.Out.Host = r.In.Host // the server's same-origin check compares Origin with Host
			r.SetXForwarded()      // X-Forwarded-For/-Host/-Proto (inbound copies were already removed)
			stripIdentity(r.Out.Header)
			w, _ := r.In.Context().Value(whoKey{}).(*apitype.WhoIsResponse)
			if w == nil || w.Node == nil || w.UserProfile == nil || w.Node.IsTagged() {
				return // tagged node / no user: no login header, the server refuses the request
			}
			r.Out.Header.Set("Tailscale-User-Login", headerValue(w.UserProfile.LoginName))
			r.Out.Header.Set("Tailscale-User-Name", headerValue(w.UserProfile.DisplayName))
			r.Out.Header.Set("Tailscale-User-Profile-Pic", w.UserProfile.ProfilePicURL)
			// every tailnet address of the device (IPv4 and IPv6): a device the owner disconnects is refused on all of them
			addrs := make([]string, 0, len(w.Node.Addresses))
			for _, a := range w.Node.Addresses {
				addrs = append(addrs, a.Addr().String())
			}
			r.Out.Header.Set("Tailscale-Node-Addrs", strings.Join(addrs, ","))
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		id, err := who.WhoIs(ctx, r.RemoteAddr)
		cancel()
		if err != nil { // not a tailnet peer we can identify: fail closed, never reach the backend
			http.Error(w, "witbox-net: unknown tailnet peer", http.StatusForbidden)
			return
		}
		rp.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), whoKey{}, id)))
	})
}
