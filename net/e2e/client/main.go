// e2e client: a second tailnet node (tsnet) that calls the witbox-net node over the tailnet and checks what the
// backend received. Exits 0 only if every check passes.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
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
