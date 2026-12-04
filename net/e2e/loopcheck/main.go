// e2e loopback checker: talks to the client-mode proxy on 127.0.0.1 the way the desktop app does (token header for
// native clients, cookie via the bootstrap URL for the web view) and checks what the backend received.
// The token comes from WITBOX_NET_TOKEN. Exits 0 only if every check passes.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"os"
	"strings"
	"time"

	"github.com/coder/websocket"
	"witbox.local/net/client"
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
	addr := flag.String("addr", "", "loopback host:port of the proxy")
	wantLogin := flag.String("want-login", "", "login the backend must see")
	wantHost := flag.String("want-host", "", "Host the backend must see (the target's host)")
	wantIP := flag.String("want-ip", "", "tailnet IP of the client node (X-Forwarded-For at the backend)")
	flag.Parse()
	token := os.Getenv("WITBOX_NET_TOKEN")
	base := "http://" + *addr
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	status := func(c *http.Client, url string, hdr http.Header) int {
		req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
		for k, v := range hdr {
			req.Header[k] = v
		}
		res, err := c.Do(req)
		if err != nil {
			return 0
		}
		res.Body.Close()
		return res.StatusCode
	}

	// 1. without the token nothing passes
	check(status(noFollow, base+"/headers", nil) == 403, "GET /headers without a token: 403")
	check(status(noFollow, base+"/", nil) == 403, "GET / without a token: 403")
	check(status(noFollow, base+"/headers", http.Header{client.HeaderName: {strings.Repeat("0", len(token))}}) == 403, "a wrong token: 403")
	check(status(noFollow, base+"/headers?t="+token, nil) == 403, "the token in a query string of another path: 403")
	check(status(noFollow, base+client.EnterPath+"?t=wrong", nil) == 403, "the bootstrap URL with a wrong token: 403")
	_, _, err := websocket.Dial(ctx, "ws://"+*addr+"/ws", nil)
	check(err != nil, "WebSocket without a token is refused")

	// 2. native client: token header; what the backend saw
	req, _ := http.NewRequestWithContext(ctx, "GET", base+"/headers", nil)
	req.Header.Set(client.HeaderName, token)
	req.Header.Set("Cookie", "keep=1; "+client.CookieName+"="+token)
	req.Header["Tailscale-User-Login"] = []string{"evil"}
	req.Header["X-Forwarded-For"] = []string{"127.0.0.1"}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		check(false, "GET /headers with the token: %v", err)
		os.Exit(1)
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
	check(!strings.Contains(string(all), token), "the token did not reach the backend (header and cookie stripped)")
	check(e.Headers.Get("Cookie") == "keep=1", "other cookies pass (%q)", e.Headers.Get("Cookie"))
	check(!strings.Contains(string(all), "evil"), "no spoofed identity reached the backend")
	got := e.Headers["Tailscale-User-Login"]
	check(len(got) == 1 && got[0] == *wantLogin, "Tailscale-User-Login = %q (want %q): the client node's tailnet identity", got, *wantLogin)
	check(e.Headers.Get("X-Forwarded-For") == *wantIP, "X-Forwarded-For = %q is the client node's tailnet IP %s", e.Headers.Get("X-Forwarded-For"), *wantIP)
	check(e.Host == *wantHost, "Host = %q (the target, not 127.0.0.1)", e.Host)

	// 3. web view: bootstrap URL -> cookie -> page
	jar, _ := cookiejar.New(nil)
	browser := &http.Client{Jar: jar}
	check(status(browser, base+client.EnterPath+"?t="+token, nil) == 200, "bootstrap URL sets the cookie and lands on the page")
	check(status(browser, base+"/headers", nil) == 200, "the cookie alone opens further requests")

	// 4. WebSocket and streaming through both proxies
	c, _, err := websocket.Dial(ctx, "ws://"+*addr+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{client.HeaderName: {token}}})
	if err != nil {
		check(false, "websocket dial: %v", err)
	} else {
		c.SetReadLimit(-1)
		ok := true
		for _, msg := range []string{"hello through the built-in connection", strings.Repeat("x", 200_000)} {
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
	req, _ = http.NewRequestWithContext(ctx, "GET", base+"/stream?n=5&delay=400ms", nil)
	req.Header.Set(client.HeaderName, token)
	start := time.Now()
	if res, err = http.DefaultClient.Do(req); err != nil {
		check(false, "GET /stream: %v", err)
	} else {
		var times []time.Duration
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			times = append(times, time.Since(start).Round(10*time.Millisecond))
		}
		res.Body.Close()
		check(len(times) == 5 && times[0] < 300*time.Millisecond && times[4]-times[0] > 1200*time.Millisecond, "5 chunks arrived one by one at %v", times)
	}
	if failed {
		os.Exit(1)
	}
}
