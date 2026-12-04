package client

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"witbox.local/net/internal/testbackend"
)

const tok = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// setup: a dummy server (plain or TLS) and the gated loopback proxy in front of it. The "tailnet" is a plain
// dialer that sends every connection to the dummy server, whatever name the proxy asks for.
func setup(t *testing.T, useTLS bool, targetHost string) (front *httptest.Server, back *httptest.Server) {
	t.Helper()
	back = httptest.NewUnstartedServer(testbackend.Handler())
	var conf *tls.Config
	scheme := "http"
	if useTLS {
		back.StartTLS()
		pool := x509.NewCertPool()
		pool.AddCert(back.Certificate())
		conf, scheme = &tls.Config{RootCAs: pool}, "https"
	} else {
		back.Start()
	}
	t.Cleanup(back.Close)
	target, err := ParseTarget(scheme + "://" + targetHost)
	if err != nil {
		t.Fatal(err)
	}
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, back.Listener.Addr().String())
	}
	front = httptest.NewServer(newHandler(tok, target, dial, conf))
	t.Cleanup(front.Close)
	return front, back
}

type echo struct {
	Host    string
	Headers http.Header
}

func get(t *testing.T, c *http.Client, url string, hdr map[string]string) (*http.Response, echo) {
	t.Helper()
	req, _ := http.NewRequest("GET", url, nil)
	for k, v := range hdr {
		req.Header[k] = []string{v}
	}
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var e echo
	json.NewDecoder(res.Body).Decode(&e)
	return res, e
}

func TestTokenGate(t *testing.T) {
	front, _ := setup(t, false, "witbox.example.ts.net")
	plain := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for name, hdr := range map[string]map[string]string{
		"nothing":          nil,
		"wrong header":     {HeaderName: "nope"},
		"wrong cookie":     {"Cookie": CookieName + "=" + tok[:63] + "0"},
		"empty header":     {HeaderName: ""},
		"prefix of token":  {HeaderName: tok[:32]},
		"token as a query": nil,
	} {
		u := front.URL + "/headers"
		if name == "token as a query" {
			u += "?t=" + tok
		}
		if res, _ := get(t, plain, u, hdr); res.StatusCode != 403 {
			t.Errorf("%s: status %d, want 403", name, res.StatusCode)
		}
	}
	if res, _ := get(t, plain, front.URL+EnterPath+"?t=wrong", nil); res.StatusCode != 403 || res.Header.Get("Set-Cookie") != "" {
		t.Errorf("enter with a wrong token: %d %q", res.StatusCode, res.Header.Get("Set-Cookie"))
	}
	// the header works for native clients
	if res, e := get(t, plain, front.URL+"/headers", map[string]string{HeaderName: tok}); res.StatusCode != 200 || e.Host != "witbox.example.ts.net" {
		t.Errorf("header token: %d host %q", res.StatusCode, e.Host)
	}
	// the bootstrap URL sets an HttpOnly, SameSite=Strict cookie and redirects to a local path only
	res, _ := get(t, plain, front.URL+EnterPath+"?t="+tok+"&next=//evil.example/x", nil)
	sc := res.Header.Get("Set-Cookie")
	if res.StatusCode != 303 || res.Header.Get("Location") != "/" || !strings.Contains(sc, "HttpOnly") || !strings.Contains(sc, "SameSite=Strict") || strings.Contains(sc, "Secure") {
		t.Errorf("enter: %d location %q cookie %q", res.StatusCode, res.Header.Get("Location"), sc)
	}
	res, _ = get(t, plain, front.URL+EnterPath+"?t="+tok+"&next=/%23/bot/7", nil)
	if res.Header.Get("Location") != "/#/bot/7" {
		t.Errorf("deep link: location %q", res.Header.Get("Location"))
	}
	// a browser: enter once, then the cookie opens everything
	jar, _ := cookiejar.New(nil)
	browser := &http.Client{Jar: jar}
	if res, _ := get(t, browser, front.URL+EnterPath+"?t="+tok+"&next=/headers", nil); res.StatusCode != 200 {
		t.Fatalf("after enter: %d", res.StatusCode)
	}
	if res, _ := get(t, browser, front.URL+"/headers", nil); res.StatusCode != 200 {
		t.Errorf("cookie: %d", res.StatusCode)
	}
	// a page of another site that resolves its own name to 127.0.0.1 (DNS rebinding) is refused even with the token
	req, _ := http.NewRequest("GET", front.URL+"/headers", nil)
	req.Host = "evil.example:8080"
	req.Header.Set(HeaderName, tok)
	if res, err := plain.Do(req); err != nil || res.StatusCode != 403 {
		t.Errorf("foreign Host: %v %v", res, err)
	}
	// the proxy's own namespace is never forwarded
	if res, _ := get(t, plain, front.URL+"/__wb/ping", map[string]string{HeaderName: tok}); res.StatusCode != 204 {
		t.Errorf("ping: %d", res.StatusCode)
	}
	if res, _ := get(t, plain, front.URL+"/__wb/other", map[string]string{HeaderName: tok}); res.StatusCode != 404 {
		t.Errorf("reserved path: %d", res.StatusCode)
	}
}

func TestWhatTheServerSees(t *testing.T) {
	front, _ := setup(t, false, "witbox.example.ts.net")
	local := front.URL
	_, e := get(t, http.DefaultClient, front.URL+"/headers", map[string]string{
		HeaderName:             tok,
		"Cookie":               "theme=dark; " + CookieName + "=" + tok + "; lang=he",
		"Tailscale-User-Login": "evil@example.com",
		"Tailscale_User_Name":  "evil",
		"X-Forwarded-For":      "1.2.3.4",
		"Origin":               local,
		"Referer":              local + "/#/bot/1",
	})
	all, _ := json.Marshal(e.Headers)
	if strings.Contains(string(all), tok) {
		t.Errorf("the token reached the server: %s", all)
	}
	if strings.Contains(strings.ToLower(string(all)), "tailscale") || strings.Contains(string(all), "evil") {
		t.Errorf("client-supplied identity reached the server: %s", all)
	}
	if e.Headers.Get("X-Forwarded-For") != "" {
		t.Errorf("X-Forwarded-For forwarded: %s", all)
	}
	if e.Headers.Get("Cookie") != "theme=dark; lang=he" {
		t.Errorf("other cookies must pass, got %q", e.Headers.Get("Cookie"))
	}
	if e.Host != "witbox.example.ts.net" || e.Headers.Get("Origin") != "http://witbox.example.ts.net" || e.Headers.Get("Referer") != "http://witbox.example.ts.net/#/bot/1" {
		t.Errorf("host %q origin %q referer %q", e.Host, e.Headers.Get("Origin"), e.Headers.Get("Referer"))
	}
	// the page reached through the bootstrap redirect must not leak the token in its Referer
	_, e = get(t, http.DefaultClient, front.URL+"/headers", map[string]string{HeaderName: tok, "Referer": local + EnterPath + "?t=" + tok})
	if all, _ := json.Marshal(e.Headers); strings.Contains(string(all), tok) || e.Headers.Get("Referer") != "" {
		t.Errorf("bootstrap Referer forwarded: %s", all)
	}
	// a foreign Origin is passed as is, so the server's own cross-site check still sees it
	_, e = get(t, http.DefaultClient, front.URL+"/headers", map[string]string{HeaderName: tok, "Origin": "http://evil.example"})
	if e.Headers.Get("Origin") != "http://evil.example" {
		t.Errorf("foreign origin rewritten to %q", e.Headers.Get("Origin"))
	}
}

func TestTLSTargetIsVerified(t *testing.T) {
	// httptest certificates are valid for "example.com": that name passes, any other name must fail closed
	front, _ := setup(t, true, "example.com")
	res, e := get(t, http.DefaultClient, front.URL+"/headers", map[string]string{HeaderName: tok})
	if res.StatusCode != 200 || e.Host != "example.com" {
		t.Fatalf("valid certificate: %d host %q", res.StatusCode, e.Host)
	}
	bad, _ := setup(t, true, "witbox.other.ts.net")
	res, _ = get(t, http.DefaultClient, bad.URL+"/headers", map[string]string{HeaderName: tok})
	if res.StatusCode != 502 {
		t.Fatalf("certificate for another name: status %d, want 502", res.StatusCode)
	}
}

func TestWebSocketAndStream(t *testing.T) {
	for _, useTLS := range []bool{false, true} {
		front, _ := setup(t, useTLS, "example.com")
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		ws := "ws" + strings.TrimPrefix(front.URL, "http") + "/ws"
		if _, _, err := websocket.Dial(ctx, ws, nil); err == nil {
			t.Error("WebSocket without the token was accepted")
		}
		c, _, err := websocket.Dial(ctx, ws, &websocket.DialOptions{HTTPHeader: http.Header{HeaderName: {tok}}})
		if err != nil {
			t.Fatal(err)
		}
		c.SetReadLimit(-1)
		for _, msg := range []string{"hello", strings.Repeat("x", 200_000)} {
			if err := c.Write(ctx, websocket.MessageText, []byte(msg)); err != nil {
				t.Fatal(err)
			}
			if _, back, err := c.Read(ctx); err != nil || string(back) != "echo:"+msg {
				t.Fatalf("echo failed: %v", err)
			}
		}
		c.Close(websocket.StatusNormalClosure, "")

		req, _ := http.NewRequestWithContext(ctx, "GET", front.URL+"/stream?n=4&delay=300ms", nil)
		req.Header.Set(HeaderName, tok)
		start := time.Now()
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var at []time.Duration
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			at = append(at, time.Since(start))
		}
		res.Body.Close()
		if len(at) != 4 || at[0] > 250*time.Millisecond || at[3]-at[0] < 700*time.Millisecond {
			t.Errorf("stream was buffered: chunks at %v", at)
		}
		cancel()
	}
}

func TestResponseRewrites(t *testing.T) {
	target, _ := ParseTarget("https://witbox.example.ts.net")
	back := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Set-Cookie", "sid=1; Path=/; Secure; HttpOnly; Domain=witbox.example.ts.net; SameSite=None")
		w.Header().Set("Strict-Transport-Security", "max-age=1")
		w.Header().Set("Location", "https://witbox.example.ts.net/setup?x=1")
		w.WriteHeader(302)
	}))
	defer back.Close()
	plainTarget := &url.URL{Scheme: "http", Host: target.Host}
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, back.Listener.Addr().String())
	}
	front := httptest.NewServer(newHandler(tok, plainTarget, dial, nil))
	defer front.Close()
	c := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, _ := get(t, c, front.URL+"/x", map[string]string{HeaderName: tok})
	if sc := res.Header.Get("Set-Cookie"); sc != "sid=1; Path=/; HttpOnly" {
		t.Errorf("cookie not localised: %q", sc)
	}
	if res.Header.Get("Strict-Transport-Security") != "" {
		t.Error("HSTS header passed to the loopback origin")
	}
	// Location on another origin (here: https while the target is http) is left alone
	if res.Header.Get("Location") != "https://witbox.example.ts.net/setup?x=1" {
		t.Errorf("foreign location changed: %q", res.Header.Get("Location"))
	}
	back2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", "http://witbox.example.ts.net/setup?x=1")
		w.WriteHeader(302)
	}))
	defer back2.Close()
	front2 := httptest.NewServer(newHandler(tok, plainTarget, func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, back2.Listener.Addr().String())
	}, nil))
	defer front2.Close()
	res, _ = get(t, c, front2.URL+"/x", map[string]string{HeaderName: tok})
	if res.Header.Get("Location") != front2.URL+"/setup?x=1" {
		t.Errorf("location on the server origin must become local: %q", res.Header.Get("Location"))
	}
}

func TestParseTargetAndHelpers(t *testing.T) {
	for _, ok := range []string{"https://witbox.tail1.ts.net", "https://witbox.tail1.ts.net/", "http://100.64.0.1:8080"} {
		if _, err := ParseTarget(ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "witbox.ts.net", "ftp://x", "https://u:p@x", "https://x/path", "https://x/?q=1", "https://"} {
		if _, err := ParseTarget(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	u, _ := ParseTarget("https://witbox.tail1.ts.net")
	if hostPort(u) != "witbox.tail1.ts.net:443" {
		t.Error(hostPort(u))
	}
	for next, want := range map[string]string{"": "/", "/a?b#c": "/a?b#c", "//evil": "/", "/\\evil": "/", "https://evil": "/", "/a\r\nX: y": "/"} {
		if got := safeNext(next); got != want {
			t.Errorf("safeNext(%q) = %q", next, got)
		}
	}
	for host, want := range map[string]bool{"127.0.0.1:5000": true, "localhost:1": true, "[::1]:9": true, "LOCALHOST": true, "evil.example": false, "127.0.0.1.evil.example:80": false, "10.0.0.1:80": false} {
		if loopbackHost(host) != want {
			t.Errorf("loopbackHost(%q) != %v", host, want)
		}
	}
}

func TestListenRemembersThePort(t *testing.T) {
	dir := t.TempDir()
	a, err := listen("", dir)
	if err != nil {
		t.Fatal(err)
	}
	port := a.Addr().(*net.TCPAddr).Port
	a.Close()
	b, err := listen("127.0.0.1:0", dir)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	if b.Addr().(*net.TCPAddr).Port != port {
		t.Errorf("port changed from %d to %d", port, b.Addr().(*net.TCPAddr).Port)
	}
	c, err := listen("127.0.0.1:0", dir) // taken: any free port
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
	if _, err := listen("0.0.0.0:0", dir); err == nil {
		t.Error("a non-loopback listen address was accepted")
	}
}
