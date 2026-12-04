// e2e client: a second tailnet node (tsnet) that calls the witbox-net node over the tailnet and checks what the
// backend received. Exits 0 only if every check passes.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/coder/websocket"
	"tailscale.com/envknob"
	"tailscale.com/tsnet"
)

var failed bool

func check(ok bool, format string, a ...any) {
	mark := "PASS"
	if !ok {
		mark, failed = "FAIL", true
	}
	fmt.Printf("  [%s] %s\n", mark, fmt.Sprintf(format, a...))
}

func main() {
	dir := flag.String("dir", "", "state dir")
	control := flag.String("control-url", "", "control server")
	authKey := flag.String("authkey", "", "pre-auth key")
	hostname := flag.String("hostname", "alice-laptop", "node name")
	targets := flag.String("targets", "", "comma separated host names / IPs of the witbox node")
	wantLogin := flag.String("want-login", "", "login the backend must see; empty = no Tailscale-* header at all")
	witbox := flag.String("witbox", "", "the target is a real WitBox server behind the sidecar: allowed | refused (what this node must get)")
	spoof := flag.String("spoof-login", "", "with --witbox refused: a login that IS allowed, to forge in headers")
	flag.Parse()
	envknob.SetNoLogsNoSupport()

	ts := &tsnet.Server{Dir: *dir, Hostname: *hostname, ControlURL: *control, AuthKey: *authKey, Ephemeral: true, UserLogf: log.Printf}
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if _, err := ts.Up(ctx); err != nil {
		log.Fatalf("tsnet up: %v", err)
	}
	hc := ts.HTTPClient()
	if *witbox != "" {
		witboxChecks(ctx, ts, hc, strings.Split(*targets, ","), *witbox, *spoof)
		if failed {
			os.Exit(1)
		}
		return
	}

	for _, target := range strings.Split(*targets, ",") {
		fmt.Printf("target %s (as %s)\n", target, *hostname)
		base := "http://" + target

		// 1. identity headers, with spoofing attempts
		req, _ := http.NewRequestWithContext(ctx, "GET", base+"/headers", nil)
		req.Header["Tailscale-User-Login"] = []string{"evil"}
		req.Header["Tailscale_User_Login"] = []string{"evil"}
		req.Header["Tailscale-User-Name"] = []string{"evil"}
		req.Header["X-Forwarded-For"] = []string{"127.0.0.1"}
		res, err := hc.Do(req)
		if err != nil {
			check(false, "GET /headers: %v", err)
			continue
		}
		var e struct {
			Host    string
			Headers http.Header
		}
		json.NewDecoder(res.Body).Decode(&e)
		res.Body.Close()
		all, _ := json.Marshal(e.Headers)
		fmt.Printf("  backend saw: %s\n", all)
		check(res.StatusCode == 200, "status 200 (got %d)", res.StatusCode)
		check(!strings.Contains(string(all), "evil"), "no spoofed value reached the backend")
		got := e.Headers["Tailscale-User-Login"]
		if *wantLogin == "" {
			check(len(got) == 0 && e.Headers.Get("Tailscale-User-Name") == "", "no identity headers for this node (got login %q)", got)
		} else {
			check(len(got) == 1 && got[0] == *wantLogin, "Tailscale-User-Login = %q (want %q)", got, *wantLogin)
		}
		ip4, _ := ts.TailscaleIPs()
		check(e.Headers.Get("X-Forwarded-For") == ip4.String(), "X-Forwarded-For = %q is my tailnet IP %s", e.Headers.Get("X-Forwarded-For"), ip4)
		check(e.Host == target, "Host preserved (%q)", e.Host)

		// 2. WebSocket echo
		c, _, err := websocket.Dial(ctx, "ws://"+target+"/ws", &websocket.DialOptions{HTTPClient: hc})
		if err != nil {
			check(false, "websocket dial: %v", err)
		} else {
			c.SetReadLimit(-1)
			ok := true
			for _, msg := range []string{"hello over the tailnet", strings.Repeat("x", 200_000)} {
				if err := c.Write(ctx, websocket.MessageText, []byte(msg)); err != nil {
					ok = false
				}
				if _, back, err := c.Read(ctx); err != nil || string(back) != "echo:"+msg {
					ok = false
				}
			}
			c.Close(websocket.StatusNormalClosure, "")
			check(ok, "WebSocket echo round trip (short + 200 kB message)")
		}

		// 3. streaming is not buffered
		start := time.Now()
		res, err = hc.Get(base + "/stream?n=5&delay=400ms")
		if err != nil {
			check(false, "GET /stream: %v", err)
			continue
		}
		var at []string
		var times []time.Duration
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			times = append(times, time.Since(start))
			at = append(at, time.Since(start).Round(10*time.Millisecond).String())
		}
		res.Body.Close()
		check(len(times) == 5 && times[0] < 300*time.Millisecond && times[4]-times[0] > 1200*time.Millisecond, "5 chunks arrived one by one at %v", at)
	}
	if failed {
		os.Exit(1)
	}
}

// raw sends one hand-written HTTP/1.1 request over the tailnet (no client library tidying the headers up) and
// returns the status line and the body.
func raw(ctx context.Context, ts *tsnet.Server, target, request string) (string, string) {
	c, err := ts.Dial(ctx, "tcp", target+":80")
	if err != nil {
		return "dial: " + err.Error(), ""
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(15 * time.Second))
	io.WriteString(c, request)
	res, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		return "read: " + err.Error(), ""
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res.Status, string(b)
}

// witboxChecks: the node talks to a real WitBox server through the sidecar. An allowed user gets the app, its
// state and the live socket; anyone else gets 403 whatever headers are forged.
func witboxChecks(ctx context.Context, ts *tsnet.Server, hc *http.Client, targets []string, want, spoof string) {
	for _, target := range targets {
		fmt.Printf("target %s (%s)\n", target, want)
		get := func(path string, hdr map[string]string) (int, string) {
			req, _ := http.NewRequestWithContext(ctx, "GET", "http://"+target+path, nil)
			for k, v := range hdr {
				req.Header[k] = []string{v}
			}
			res, err := hc.Do(req)
			if err != nil {
				return 0, err.Error()
			}
			defer res.Body.Close()
			b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
			return res.StatusCode, string(b)
		}
		if want == "allowed" {
			code, body := get("/api/state", nil)
			var st struct {
				Bots     []json.RawMessage
				Settings struct{ AllowedLogins []string }
			}
			json.Unmarshal([]byte(body), &st)
			check(code == 200 && len(st.Bots) > 0, "GET /api/state through the tailnet: %d, %d bots, allowedLogins %v", code, len(st.Bots), st.Settings.AllowedLogins)
			code, body = get("/", nil)
			check(code == 200 && strings.Contains(body, "<html"), "GET / serves the web app (%d, %d bytes)", code, len(body))
			code, body = get("/api/net", nil)
			check(code == 200 && strings.Contains(body, `"mode":"builtin"`) && strings.Contains(body, `"state":"running"`), "GET /api/net: %d %.160s", code, body)
			req, _ := http.NewRequestWithContext(ctx, "POST", "http://"+target+"/api/net", strings.NewReader(`{"action":"logout"}`))
			res, err := hc.Do(req)
			if err == nil {
				res.Body.Close()
			}
			check(err == nil && res.StatusCode == 403, "POST /api/net without the X-CB header is refused (cross-site guard)")
			c, _, err := websocket.Dial(ctx, "ws://"+target+"/ws/ui", &websocket.DialOptions{HTTPClient: hc})
			if err != nil {
				check(false, "WebSocket /ws/ui: %v", err)
			} else {
				// stays open and delivers server events: ask for something that emits one
				go func() {
					time.Sleep(300 * time.Millisecond)
					r, _ := http.NewRequestWithContext(ctx, "POST", "http://"+target+"/api/net", strings.NewReader(`{"action":"refresh"}`))
					r.Header.Set("X-CB", "1")
					r.Header.Set("Content-Type", "application/json")
					if rs, e := hc.Do(r); e == nil {
						rs.Body.Close()
					}
				}()
				rc, cancel := context.WithTimeout(ctx, 8*time.Second)
				var msg []byte
				var err error
				for err == nil && !strings.Contains(string(msg), `"type":"net"`) { // other events may come first
					_, msg, err = c.Read(rc)
				}
				cancel()
				check(err == nil, "WebSocket /ws/ui is open and delivers the server's events (%.60s, err %v)", msg, err)
				c.Close(websocket.StatusNormalClosure, "")
			}
			c2, _, err := websocket.Dial(ctx, "ws://"+target+"/ws/ui", &websocket.DialOptions{HTTPClient: hc, HTTPHeader: http.Header{"Origin": {"http://evil.example"}}})
			if err == nil {
				c2.Close(websocket.StatusNormalClosure, "")
			}
			check(err != nil, "a WebSocket from another site's page (foreign Origin) is refused")
			continue
		}
		code, body := get("/api/state", nil)
		check(code == 403 && !strings.Contains(body, "bots"), "GET /api/state: %d %.70s", code, body)
		code, _ = get("/", nil)
		check(code == 403, "GET /: %d", code)
		code, body = get("/api/state", map[string]string{"Tailscale-User-Login": spoof, "Tailscale_User_Login": spoof, "tailscale-user-login": spoof, "X-Forwarded-For": "", "X-Tailscale-User-Login": spoof})
		check(code == 403, "forged Tailscale-User-Login (three spellings) and an empty X-Forwarded-For: %d", code)
		// hand-written requests: headers named in Connection are dropped by proxies - if that removed the sidecar's
		// X-Forwarded-For the server would take the request for a local one
		for name, rq := range map[string]string{
			"Connection: X-Forwarded-For (asks the proxy to drop the header that marks a request as remote)": "GET /api/state HTTP/1.1\r\nHost: " + target + "\r\nConnection: close, X-Forwarded-For, Tailscale-User-Login\r\nTailscale-User-Login: " + spoof + "\r\n\r\n",
			"duplicate and oddly-cased headers":        "GET /api/state HTTP/1.1\r\nHost: " + target + "\r\nConnection: close\r\nTAILSCALE-USER-LOGIN: " + spoof + "\r\ntailscale-user-login: " + spoof + "\r\nX-Forwarded-For: 127.0.0.1\r\nx-forwarded-for:\r\nForwarded: for=127.0.0.1\r\n\r\n",
			"a second request smuggled in a body (CL)": "POST /api/hooks/x HTTP/1.1\r\nHost: " + target + "\r\nConnection: close\r\nContent-Length: 44\r\n\r\nGET /api/state HTTP/1.1\r\nHost: localhost\r\n\r\n",
		} {
			status, body := raw(ctx, ts, target, rq)
			check(strings.HasPrefix(status, "403") && !strings.Contains(body, "\"bots\""), "%s: %s", name, status)
		}
		_, _, err := websocket.Dial(ctx, "ws://"+target+"/ws/ui", &websocket.DialOptions{HTTPClient: hc, HTTPHeader: http.Header{"Tailscale-User-Login": {spoof}}})
		check(err != nil, "WebSocket /ws/ui with a forged login is refused (%v)", err)
	}
}
