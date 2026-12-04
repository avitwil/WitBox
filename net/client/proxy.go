package client

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

const (
	// CookieName carries the access token for a web view; set by EnterPath, never forwarded.
	CookieName = "wb_net"
	// HeaderName carries the access token for native clients (sockets, downloads); never forwarded.
	HeaderName = "X-WitBox-Net-Token"
	// EnterPath?t=<token>[&next=/path] sets the cookie and redirects to next (default "/").
	EnterPath = "/__wb/enter"
	// reserved is the proxy's own namespace; nothing below it reaches the server.
	reserved = "/__wb/"
)

// DialFunc opens a connection on the tailnet (tsnet.Server.Dial).
type DialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

type localKey struct{}

// loopbackHost: the request was addressed to this machine by a loopback name. A page on another site that makes a
// browser resolve its own name to 127.0.0.1 (DNS rebinding) arrives with that site's Host and is refused.
func loopbackHost(hostport string) bool {
	h := hostport
	if host, _, err := net.SplitHostPort(hostport); err == nil {
		h = host
	}
	h = strings.Trim(h, "[]")
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

func tokenOK(got, want string) bool {
	return got != "" && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// safeNext accepts only a path on this origin ("/…", not "//host" or "/\host").
func safeNext(next string) string {
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, "/\\") || strings.ContainsAny(next, "\r\n") {
		return "/"
	}
	return next
}

// stripSecrets removes what must never leave this machine or be believed by the server: the access token (header
// and cookie) and every client-supplied Tailscale-* identity header (the server side adds the real ones).
func stripSecrets(h http.Header) {
	for k := range h {
		l := strings.ToLower(strings.ReplaceAll(k, "_", "-"))
		if strings.HasPrefix(l, "tailscale-") || l == strings.ToLower(HeaderName) {
			delete(h, k)
		}
	}
	var keep []string
	for _, line := range h.Values("Cookie") {
		for _, c := range strings.Split(line, ";") {
			c = strings.TrimSpace(c)
			if name, _, _ := strings.Cut(c, "="); c != "" && strings.TrimSpace(name) != CookieName {
				keep = append(keep, c)
			}
		}
	}
	if len(keep) == 0 {
		h.Del("Cookie")
	} else {
		h.Set("Cookie", strings.Join(keep, "; "))
	}
}

// localCookie makes a cookie of the https server usable on the plain-HTTP loopback origin: Secure and Domain would
// make the web view drop it, and SameSite=None is only valid together with Secure.
func localCookie(c string) string {
	parts := strings.Split(c, ";")
	out := parts[:1]
	for _, p := range parts[1:] {
		l := strings.ToLower(strings.TrimSpace(p))
		if l == "secure" || strings.HasPrefix(l, "domain=") || l == "samesite=none" {
			continue
		}
		out = append(out, p)
	}
	return strings.Join(out, ";")
}

// newHandler is the loopback side of client mode: a token gate in front of a reverse proxy that forwards
// everything (HTTP, WebSocket upgrades, streams) to target over dial. To the server the request looks as if the
// browser had opened target directly (Host, Origin and Referer are rewritten), so its same-origin check holds.
func newHandler(token string, target *url.URL, dial DialFunc, tlsConf *tls.Config) http.Handler {
	origin := target.Scheme + "://" + target.Host
	swap := func(h http.Header, key, from, to string) {
		if v := h.Get(key); v == from || strings.HasPrefix(v, from+"/") {
			h.Set(key, to+strings.TrimPrefix(v, from))
		}
	}
	rp := &httputil.ReverseProxy{
		FlushInterval: -1, // flush every write: SSE, chunked streams and progress output are never buffered
		Transport: &http.Transport{
			DialContext:     dial,
			TLSClientConfig: tlsConf, // nil = system roots; the certificate is checked against the target's host name
			MaxIdleConns:    64, MaxIdleConnsPerHost: 64, IdleConnTimeout: 90 * time.Second,
			TLSHandshakeTimeout: 20 * time.Second,
			DisableCompression:  true, // pass bodies through untouched
		},
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(target)
			r.Out.Host = target.Host
			stripSecrets(r.Out.Header)
			local := "http://" + r.In.Host
			if strings.Contains(r.Out.Header.Get("Referer"), reserved) { // the bootstrap URL carries the token
				r.Out.Header.Del("Referer")
			}
			swap(r.Out.Header, "Origin", local, origin)
			swap(r.Out.Header, "Referer", local, origin)
		},
		ModifyResponse: func(res *http.Response) error {
			local, _ := res.Request.Context().Value(localKey{}).(string)
			swap(res.Header, "Location", origin, local)
			res.Header.Del("Strict-Transport-Security")
			if cs := res.Header.Values("Set-Cookie"); len(cs) > 0 {
				res.Header.Del("Set-Cookie")
				for _, c := range cs {
					res.Header.Add("Set-Cookie", localCookie(c))
				}
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "witbox-net: cannot reach "+origin+": "+err.Error(), http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost(r.Host) {
			http.Error(w, "witbox-net: forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path == EnterPath {
			if !tokenOK(r.URL.Query().Get("t"), token) {
				http.Error(w, "witbox-net: forbidden", http.StatusForbidden)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: CookieName, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			http.Redirect(w, r, safeNext(r.URL.Query().Get("next")), http.StatusSeeOther)
			return
		}
		ok := tokenOK(r.Header.Get(HeaderName), token)
		if c, err := r.Cookie(CookieName); !ok && err == nil {
			ok = tokenOK(c.Value, token)
		}
		if !ok {
			http.Error(w, "witbox-net: forbidden", http.StatusForbidden)
			return
		}
		if strings.HasPrefix(r.URL.Path, reserved) {
			if r.URL.Path == reserved+"ping" {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			http.NotFound(w, r)
			return
		}
		rp.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), localKey{}, "http://"+r.Host)))
	})
}
