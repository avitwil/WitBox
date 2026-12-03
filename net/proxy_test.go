package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
	"witbox.local/net/internal/testbackend"
)

type fakeWho struct {
	resp *apitype.WhoIsResponse
	err  error
}

func (f fakeWho) WhoIs(context.Context, string) (*apitype.WhoIsResponse, error) { return f.resp, f.err }

func user(login, name, pic string) *apitype.WhoIsResponse {
	return &apitype.WhoIsResponse{Node: &tailcfg.Node{}, UserProfile: &tailcfg.UserProfile{LoginName: login, DisplayName: name, ProfilePicURL: pic}}
}

// setup starts the dummy backend on a unix socket and the proxy in front of it (plain HTTP or TLS).
func setup(t *testing.T, who whoIser, tls bool) *httptest.Server {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "server.sock")
	ln, err := testbackend.ListenUnix(sock)
	if err != nil {
		t.Fatal(err)
	}
	backend := &http.Server{Handler: testbackend.Handler()}
	go backend.Serve(ln)
	t.Cleanup(func() { backend.Close() })
	front := httptest.NewUnstartedServer(newProxy(sock, who))
	if tls {
		front.StartTLS()
	} else {
		front.Start()
	}
	t.Cleanup(front.Close)
	return front
}

type echo struct {
	Host    string
	Headers http.Header
}

func getHeaders(t *testing.T, front *httptest.Server, set map[string]string) echo {
	t.Helper()
	req, _ := http.NewRequest("GET", front.URL+"/headers", nil)
	req.Host = "witbox.example.ts.net"
	for k, v := range set {
		req.Header[k] = []string{v} // raw key: no canonicalisation, so odd spellings reach the proxy as sent
	}
	res, err := front.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	var e echo
	if err := json.NewDecoder(res.Body).Decode(&e); err != nil {
		t.Fatal(err)
	}
	return e
}

func TestIdentityInjectedAndSpoofStripped(t *testing.T) {
	front := setup(t, fakeWho{resp: user("alice@example.com", "Alice", "https://pic/a.png")}, false)
	e := getHeaders(t, front, map[string]string{
		"Tailscale-User-Login":       "evil@example.com",
		"tailscale-user-name":        "Evil",
		"Tailscale_User_Login":       "evil2@example.com",
		"Tailscale-Funnel-Request":   "?1",
		"Tailscale-App-Capabilities": "{}",
		"X-Forwarded-For":            "1.2.3.4",
		"X-Other":                    "kept",
	})
	if got := e.Headers["Tailscale-User-Login"]; len(got) != 1 || got[0] != "alice@example.com" {
		t.Errorf("login = %q", got)
	}
	if got := e.Headers.Get("Tailscale-User-Name"); got != "Alice" {
		t.Errorf("name = %q", got)
	}
	if got := e.Headers.Get("Tailscale-User-Profile-Pic"); got != "https://pic/a.png" {
		t.Errorf("pic = %q", got)
	}
	for k, v := range e.Headers {
		if strings.Contains(strings.Join(v, ","), "evil") || strings.Contains(strings.ToLower(k), "funnel") || strings.Contains(strings.ToLower(k), "capabilities") || strings.Contains(k, "_") {
			t.Errorf("spoofed header reached the backend: %s=%q", k, v)
		}
	}
	if got := e.Headers.Get("X-Forwarded-For"); got != "127.0.0.1" { // the real peer, not the client's claim
		t.Errorf("x-forwarded-for = %q", got)
	}
	if e.Headers.Get("X-Forwarded-Proto") != "http" || e.Headers.Get("X-Forwarded-Host") != "witbox.example.ts.net" || e.Host != "witbox.example.ts.net" {
		t.Errorf("forwarding headers: host=%q %v", e.Host, e.Headers)
	}
	if e.Headers.Get("X-Other") != "kept" {
		t.Error("unrelated header was dropped")
	}
}

func TestNonASCIINameIsEncoded(t *testing.T) {
	front := setup(t, fakeWho{resp: user("dana@example.com", "דנה", "")}, false)
	if got := getHeaders(t, front, nil).Headers.Get("Tailscale-User-Name"); got != "=?utf-8?q?=D7=93=D7=A0=D7=94?=" {
		t.Errorf("name = %q", got)
	}
}

func TestTaggedNodeGetsNoLogin(t *testing.T) {
	who := user("tagged-devices", "Tagged Devices", "")
	who.Node.Tags = []string{"tag:server"}
	front := setup(t, fakeWho{resp: who}, false)
	e := getHeaders(t, front, map[string]string{"Tailscale-User-Login": "evil@example.com"})
	for k := range e.Headers {
		if strings.HasPrefix(k, "Tailscale-") {
			t.Errorf("tagged node got %s", k)
		}
	}
	if e.Headers.Get("X-Forwarded-For") == "" {
		t.Error("X-Forwarded-For must always be set (the server treats requests without it as local)")
	}
}

func TestUnknownPeerIsRefused(t *testing.T) {
	front := setup(t, fakeWho{err: errors.New("no match")}, false)
	res, err := front.Client().Get(front.URL + "/headers")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Errorf("status = %d, want 403", res.StatusCode)
	}
}

func TestTLSFrontSetsProto(t *testing.T) {
	front := setup(t, fakeWho{resp: user("alice@example.com", "Alice", "")}, true)
	if got := getHeaders(t, front, nil).Headers.Get("X-Forwarded-Proto"); got != "https" {
		t.Errorf("x-forwarded-proto = %q", got)
	}
}

func TestWebSocketRoundTrip(t *testing.T) {
	for _, tls := range []bool{false, true} {
		front := setup(t, fakeWho{resp: user("alice@example.com", "Alice", "")}, tls)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		c, _, err := websocket.Dial(ctx, strings.Replace(front.URL, "http", "ws", 1)+"/ws", &websocket.DialOptions{HTTPClient: front.Client()})
		if err != nil {
			t.Fatal(err)
		}
		c.SetReadLimit(-1)
		for _, msg := range []string{"hello", strings.Repeat("x", 100_000)} {
			if err := c.Write(ctx, websocket.MessageText, []byte(msg)); err != nil {
				t.Fatal(err)
			}
			_, got, err := c.Read(ctx)
			if err != nil || string(got) != "echo:"+msg {
				t.Fatalf("tls=%v: echo failed: %v (%d bytes)", tls, err, len(got))
			}
		}
		c.Close(websocket.StatusNormalClosure, "")
	}
}

func TestStreamIsNotBuffered(t *testing.T) {
	front := setup(t, fakeWho{resp: user("alice@example.com", "Alice", "")}, false)
	start := time.Now()
	res, err := front.Client().Get(front.URL + "/stream?n=4&delay=300ms")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var at []time.Duration
	sc := bufio.NewScanner(res.Body)
	for sc.Scan() {
		at = append(at, time.Since(start))
	}
	if len(at) != 4 {
		t.Fatalf("got %d chunks", len(at))
	}
	if at[0] > 200*time.Millisecond || at[3]-at[0] < 700*time.Millisecond {
		t.Errorf("chunks were buffered, arrival times: %v", at)
	}
}

func TestPlainPort(t *testing.T) {
	proxy := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("proxied")) })
	get := func(fallback, ready bool) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h := plainHandler(proxy, fallback, func() bool { return ready }, func() string { return "witbox.tail1234.ts.net" })
		h.ServeHTTP(rec, httptest.NewRequest("GET", "http://witbox/chat?x=1", nil))
		return rec
	}
	if r := get(false, false); r.Code != http.StatusServiceUnavailable || strings.Contains(r.Body.String(), "proxied") {
		t.Errorf("no HTTPS, no fallback: %d %q", r.Code, r.Body)
	}
	if r := get(true, false); r.Code != 200 || r.Body.String() != "proxied" {
		t.Errorf("fallback: %d %q", r.Code, r.Body)
	}
	for _, fallback := range []bool{false, true} { // once HTTPS works, plain HTTP only redirects
		if r := get(fallback, true); r.Code != http.StatusPermanentRedirect || r.Header().Get("Location") != "https://witbox.tail1234.ts.net/chat?x=1" {
			t.Errorf("https ready: %d %q", r.Code, r.Header().Get("Location"))
		}
	}
}

func TestStatusFileAtomicAndStable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "status.json")
	sf := &statusFile{path: path}
	sf.set(Status{State: "needs-login", AuthURL: "https://login.example/a/1", Hostname: "witbox"})
	var got map[string]any
	b := mustRead(t, path)
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"state", "authUrl", "hostname", "dnsName", "tailnetIPs", "httpsReady", "certDomains", "error"} {
		if _, ok := got[k]; !ok {
			t.Errorf("status file lacks %q", k)
		}
	}
	if got["state"] != "needs-login" || got["authUrl"] != "https://login.example/a/1" || got["httpsReady"] != false {
		t.Errorf("unexpected status: %s", b)
	}
	if _, ok := got["tailnetIPs"].([]any); !ok {
		t.Errorf("tailnetIPs must be an array, never null: %s", b)
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
		t.Errorf("status file mode = %v", fi.Mode().Perm())
	}
	return b
}
