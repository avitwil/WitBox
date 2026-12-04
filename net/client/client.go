// Package client is the client role of witbox-net: it joins the owner's tailnet as its own node (embedded tsnet,
// userspace only, no system Tailscale) and serves a token-gated reverse proxy on loopback that forwards to the
// WitBox server on the tailnet. The desktop app runs it as a sidecar process (`witbox-net client`); an Android
// binding can call the same API in-process. See ../README.md.
package client

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"time"

	"tailscale.com/envknob"
	"tailscale.com/tsnet"
)

// Options configures Start. Dir and Target are required.
type Options struct {
	Dir        string // state directory: node keys (created, forced to mode 700) and the remembered loopback port
	Hostname   string // name of this node on the tailnet (default "witbox-app")
	ControlURL string // alternative control server (Headscale, tests); "" = Tailscale
	AuthKey    string // optional; without it Status.AuthURL carries an interactive login link
	Target     string // the WitBox server: https://witbox.<tailnet>.ts.net (http:// only for tests / HTTP fallback)
	Listen     string // loopback address, default "127.0.0.1:0"; port 0 = the port used last time if free, else any
	Token      string // access token for the loopback port; "" = a fresh random one (read it back with Token)
	// OnStatus, if set, is called (from one goroutine, in order) whenever the status changes.
	OnStatus func(Status)
	Logf     func(format string, args ...any) // default log.Printf
	// IdlePoll, if > 0, is how often the status is refreshed once the node is running and the server reachable
	// (default: every second, as in every other state). A phone sets it to spare the battery.
	IdlePoll time.Duration
	// FastProbe is the reachability check for an app that is started on demand and runs on a battery: short
	// attempts in quick succession at first (3 s each, the next one at once, instead of 8 s and a 2 s pause —
	// right after a start the first connection usually dies waiting for the path to come up), and after five
	// failures in a row a pause that doubles up to a minute (a server that is off must not keep the radio busy).
	FastProbe bool
}

// Status is what the app shows; the sidecar writes it to its status file. Unknown future fields must be ignored.
type Status struct {
	Mode         string   `json:"mode"`  // always "client"
	State        string   `json:"state"` // starting | needs-login | running | error | stopped
	AuthURL      string   `json:"authUrl"`
	Addr         string   `json:"addr"`      // loopback host:port of the proxy, e.g. 127.0.0.1:41873
	Target       string   `json:"target"`    // scheme://host[:port] of the server
	Reachable    bool     `json:"reachable"` // the last TCP connection to the target over the tailnet worked
	TargetError  string   `json:"targetError"`
	Hostname     string   `json:"hostname"`
	DNSName      string   `json:"dnsName"`
	TailnetIPs   []string `json:"tailnetIPs"`
	BackendState string   `json:"backendState"` // raw tsnet state, e.g. NeedsMachineAuth (waiting for device approval)
	KeyExpiry    string   `json:"keyExpiry"`
	OwnerLogin   string   `json:"ownerLogin"`
	Error        string   `json:"error"`
	PID          int      `json:"pid"`
}

func (s Status) equal(o Status) bool {
	return reflect.DeepEqual(s, o)
}

// Client is a running node + loopback proxy.
type Client struct {
	opts    Options
	target  *url.URL
	token   string
	ln      net.Listener
	srv     *http.Server
	ts      *tsnet.Server
	cancel  context.CancelFunc
	done    chan struct{}
	updates chan Status

	mu        sync.Mutex
	st        Status
	published bool
	reachable bool
	targetErr string
}

// ParseTarget validates the server address: http(s), a host, no credentials, no path beyond "/".
func ParseTarget(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil || strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("target must look like https://witbox.example.ts.net (got %q)", raw)
	}
	return &url.URL{Scheme: u.Scheme, Host: u.Host}, nil
}

func hostPort(u *url.URL) string {
	if u.Port() != "" {
		return u.Host
	}
	if u.Scheme == "https" {
		return net.JoinHostPort(u.Hostname(), "443")
	}
	return net.JoinHostPort(u.Hostname(), "80")
}

// listen binds the loopback port. With port 0 the port of the previous run is tried first, so the web view keeps
// its origin (and with it localStorage and cookies) from one launch to the next.
func listen(addr, dir string) (net.Listener, error) {
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return nil, fmt.Errorf("listen address %q is not a loopback address", addr)
	}
	memo := filepath.Join(dir, "loopback-port")
	if port == "0" {
		if b, err := os.ReadFile(memo); err == nil {
			if p, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && p > 1023 && p < 65536 {
				if ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(p))); err == nil {
					return ln, nil
				}
			}
		}
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(host, port))
	if err == nil && port == "0" {
		os.WriteFile(memo, []byte(strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)+"\n"), 0o600)
	}
	return ln, err
}

// Start joins the tailnet and serves the proxy. It returns as soon as the loopback port is bound; progress
// (login link, running, target reachable) arrives through Status / OnStatus / Updates.
func Start(o Options) (*Client, error) {
	target, err := ParseTarget(o.Target)
	if err != nil {
		return nil, err
	}
	if o.Dir == "" {
		return nil, errors.New("Dir is required")
	}
	if o.Hostname == "" {
		o.Hostname = "witbox-app"
	}
	if o.Logf == nil {
		o.Logf = log.Printf
	}
	if o.Token == "" {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return nil, err
		}
		o.Token = hex.EncodeToString(b)
	}
	if len(o.Token) < 32 {
		return nil, errors.New("Token must be at least 32 characters")
	}
	dir := filepath.Clean(o.Dir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return nil, err
	}
	ln, err := listen(o.Listen, dir)
	if err != nil {
		return nil, err
	}
	envknob.SetNoLogsNoSupport() // self-hosted: never upload node logs to log.tailscale.com
	ts := &tsnet.Server{Dir: dir, Hostname: o.Hostname, ControlURL: o.ControlURL, AuthKey: o.AuthKey, UserLogf: o.Logf}
	if err := ts.Start(); err != nil {
		ln.Close()
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{opts: o, target: target, token: o.Token, ln: ln, ts: ts, cancel: cancel, done: make(chan struct{}), updates: make(chan Status, 1)}
	c.st = Status{Mode: "client", State: "starting", Addr: ln.Addr().String(), Target: target.String(), Hostname: o.Hostname, TailnetIPs: []string{}, PID: os.Getpid()}
	// No read/write timeouts: uploads, downloads, streams and WebSockets may run for hours.
	c.srv = &http.Server{Handler: newHandler(c.token, target, ts.Dial, nil), ReadHeaderTimeout: 30 * time.Second, IdleTimeout: 2 * time.Minute}
	go c.srv.Serve(ln)
	c.publish(c.st)
	go c.watch(ctx)
	go c.probe(ctx)
	return c, nil
}

// Addr is the loopback host:port of the proxy.
func (c *Client) Addr() string { return c.ln.Addr().String() }

// Token is the secret a caller must present (cookie via EnterPath, or HeaderName). Never log it.
func (c *Client) Token() string { return c.token }

// EnterURL is what a web view loads first: it stores the token as a cookie and redirects to next ("" = "/").
func (c *Client) EnterURL(next string) string {
	q := url.Values{"t": {c.token}}
	if next != "" {
		q.Set("next", next)
	}
	return "http://" + c.Addr() + EnterPath + "?" + q.Encode()
}

// Status returns the current status.
func (c *Client) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.st
}

// Updates delivers the latest status after every change (intermediate values may be skipped).
func (c *Client) Updates() <-chan Status { return c.updates }

// NetworkChanged tells the node that the device's network changed (new default interface, addresses, back
// online), so it rebinds and looks for a path again at once. Needed where tsnet cannot see that by itself:
// Android denies apps the netlink socket, so the app reports what ConnectivityManager says.
func (c *Client) NetworkChanged() {
	if m, ok := c.ts.Sys().NetMon.GetOK(); ok {
		m.InjectEvent()
	}
}

// Logout signs this node out of the tailnet (its key stops being valid at the control server). The next Start
// with the same Dir asks for a new login.
func (c *Client) Logout(ctx context.Context) error {
	lc, err := c.ts.LocalClient()
	if err != nil {
		return err
	}
	return lc.Logout(ctx)
}

// Close stops the proxy and the node. State stays in Dir, so the next Start needs no new login.
func (c *Client) Close() {
	c.cancel()
	<-c.done
}

func (c *Client) publish(s Status) {
	c.mu.Lock()
	changed := !s.equal(c.st) || !c.published
	c.st, c.published = s, true
	c.mu.Unlock()
	if !changed {
		return
	}
	if c.opts.OnStatus != nil {
		c.opts.OnStatus(s)
	}
	select {
	case <-c.updates:
	default:
	}
	c.updates <- s
}

func (c *Client) watch(ctx context.Context) {
	defer close(c.done)
	base := c.Status()
	lc, err := c.ts.LocalClient()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	slow := false
	for {
		s := base
		if err != nil {
			s.State, s.Error = "error", err.Error()
		} else if st, e := lc.StatusWithoutPeers(ctx); e != nil && ctx.Err() == nil {
			s.State, s.Error = "error", e.Error()
		} else if e == nil {
			s.BackendState, s.AuthURL = st.BackendState, st.AuthURL
			for _, ip := range st.TailscaleIPs {
				s.TailnetIPs = append(s.TailnetIPs, ip.String())
			}
			if st.Self != nil {
				s.DNSName = strings.TrimSuffix(st.Self.DNSName, ".")
				if st.Self.KeyExpiry != nil {
					s.KeyExpiry = st.Self.KeyExpiry.UTC().Format(time.RFC3339)
				}
				if up, ok := st.User[st.Self.UserID]; ok && !st.Self.IsTagged() {
					s.OwnerLogin = up.LoginName
				}
			}
			switch st.BackendState {
			case "Running":
				s.State, s.AuthURL = "running", ""
			case "NeedsLogin":
				s.State = "needs-login"
			}
		}
		c.mu.Lock()
		if s.State == "running" {
			s.Reachable, s.TargetError = c.reachable, c.targetErr
		}
		c.mu.Unlock()
		if ctx.Err() == nil {
			c.publish(s)
		}
		if idle := c.opts.IdlePoll > 0 && s.State == "running" && s.Reachable; idle != slow {
			if slow = idle; slow {
				tick.Reset(c.opts.IdlePoll)
			} else {
				tick.Reset(time.Second)
			}
		}
		select {
		case <-ctx.Done():
			shut, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			c.srv.Shutdown(shut)
			cancel()
			c.srv.Close() // long-lived streams and WebSockets do not end by themselves
			c.ts.Close()
			base.State = "stopped"
			c.publish(base)
			return
		case <-tick.C:
		}
	}
}

// probe keeps Reachable honest: a TCP connection to the server through the tailnet, every 2 s until it works
// and every 30 s afterwards. "running" alone only says that this node is on the tailnet.
func (c *Client) probe(ctx context.Context) {
	fails := 0 // failed attempts in a row
	for ctx.Err() == nil {
		wait, limit := 2*time.Second, 8*time.Second
		if c.opts.FastProbe && fails < 5 {
			wait, limit = 300*time.Millisecond, 3*time.Second
		} else if c.opts.FastProbe {
			wait = min(time.Minute, 2*time.Second<<min(fails-5, 5))
		}
		if c.Status().State == "running" {
			d, cancel := context.WithTimeout(ctx, limit)
			conn, err := c.ts.Dial(d, "tcp", hostPort(c.target))
			cancel()
			c.mu.Lock()
			if err == nil {
				conn.Close()
				c.reachable, c.targetErr = true, ""
				wait, fails = 30*time.Second, 0
			} else if ctx.Err() == nil {
				c.reachable, c.targetErr = false, err.Error()
				fails++
			}
			c.mu.Unlock()
		} else {
			wait = 500 * time.Millisecond
		}
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}
