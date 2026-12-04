// witbox-net: joins the owner's tailnet by itself (embedded tsnet, no system Tailscale needed) and reverse-proxies
// tailnet HTTPS to the WitBox server's private unix socket, adding the caller's verified Tailscale identity.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/tsnet"
)

// Status is the contract with the Node server and the setup wizard (see README.md). Written atomically on change.
type Status struct {
	State        string   `json:"state"` // needs-login | starting | running | error | stopped
	AuthURL      string   `json:"authUrl"`
	Hostname     string   `json:"hostname"`
	DNSName      string   `json:"dnsName"`
	TailnetIPs   []string `json:"tailnetIPs"`
	HTTPSReady   bool     `json:"httpsReady"`
	CertDomains  []string `json:"certDomains"`
	Error        string   `json:"error"`
	BackendState string   `json:"backendState"` // raw tsnet state, e.g. NeedsMachineAuth (waiting for device approval)
	MagicDNS     bool     `json:"magicDNS"`
	HTTPFallback bool     `json:"httpFallback"`
	KeyExpiry    string   `json:"keyExpiry"`  // RFC 3339, "" when the key does not expire
	OwnerLogin   string   `json:"ownerLogin"` // login of the user this node belongs to; "" for a tagged node
	PID          int      `json:"pid"`
}

type statusFile struct {
	path string
	last Status
}

func (f *statusFile) set(s Status) {
	s.PID = os.Getpid()
	if s.TailnetIPs == nil {
		s.TailnetIPs = []string{}
	}
	if s.CertDomains == nil {
		s.CertDomains = []string{}
	}
	if f.path == "" || reflect.DeepEqual(s, f.last) {
		return
	}
	b, _ := json.MarshalIndent(s, "", "  ")
	tmp := f.path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		log.Printf("status file: %v", err)
		return
	}
	if err := os.Rename(tmp, f.path); err != nil {
		log.Printf("status file: %v", err)
		return
	}
	f.last = s
	log.Printf("status: state=%s https=%v dns=%s authUrl=%v err=%q", s.State, s.HTTPSReady, s.DNSName, s.AuthURL != "", s.Error)
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "client" {
		clientMain(os.Args[2:])
		return
	}
	dir := flag.String("dir", env("WITBOX_NET_DIR", ""), "state directory (node keys; created with mode 700)")
	hostname := flag.String("hostname", env("WITBOX_NET_HOSTNAME", "witbox"), "name of this node on the tailnet")
	socket := flag.String("socket", env("WITBOX_NET_SOCKET", ""), "unix socket of the WitBox server")
	controlURL := flag.String("control-url", env("WITBOX_NET_CONTROL_URL", ""), "alternative control server (Headscale, tests)")
	authKey := flag.String("authkey", env("WITBOX_NET_AUTHKEY", ""), "optional auth key; without it the status file carries a login link")
	statusPath := flag.String("status-file", env("WITBOX_NET_STATUS_FILE", ""), "where to write the JSON status")
	fallback := flag.Bool("http-fallback", env("WITBOX_NET_HTTP_FALLBACK", "") == "1", "serve plain HTTP on the tailnet while it has no HTTPS certificates")
	flag.Parse()
	if *dir == "" || *socket == "" {
		log.Fatal("witbox-net: --dir and --socket are required")
	}
	envknob.SetNoLogsNoSupport() // self-hosted: never upload node logs to log.tailscale.com

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	sf := &statusFile{path: *statusPath}
	base := Status{State: "starting", Hostname: *hostname, HTTPFallback: *fallback}
	sf.set(base)
	err := run(ctx, sf, base, *dir, *socket, *controlURL, *authKey)
	if err != nil {
		base.State, base.Error = "error", err.Error()
		sf.set(base)
		log.Fatalf("witbox-net: %v", err)
	}
	base.State = "stopped"
	sf.set(base)
}

func run(ctx context.Context, sf *statusFile, base Status, dir, socket, controlURL, authKey string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	ts := &tsnet.Server{Dir: filepath.Clean(dir), Hostname: base.Hostname, ControlURL: controlURL, AuthKey: authKey, UserLogf: log.Printf}
	if err := ts.Start(); err != nil {
		return err
	}
	defer ts.Close()
	lc, err := ts.LocalClient()
	if err != nil {
		return err
	}

	var httpsReady atomic.Bool
	var dnsName, certErr atomic.Value // string
	dnsName.Store("")
	certErr.Store("")
	proxy := newProxy(socket, lc)
	plain := plainHandler(proxy, base.HTTPFallback, httpsReady.Load, func() string { return dnsName.Load().(string) })
	// No read/write timeouts: uploads, downloads, streams and WebSockets may run for hours. Slow-header and idle
	// connections are still bounded, and only authenticated tailnet peers can connect at all.
	newServer := func(h http.Handler) *http.Server {
		return &http.Server{Handler: h, ReadHeaderTimeout: 30 * time.Second, IdleTimeout: 2 * time.Minute, BaseContext: func(net.Listener) context.Context { return ctx }}
	}
	srv80, srv443 := newServer(plain), newServer(proxy)
	ln80, err := ts.Listen("tcp", ":80")
	if err != nil {
		return err
	}
	go srv80.Serve(ln80)

	tlsUp := false
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		s := base
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil && ctx.Err() == nil {
			s.State, s.Error = "error", err.Error()
		} else if err == nil {
			s.BackendState, s.AuthURL, s.CertDomains = st.BackendState, st.AuthURL, st.CertDomains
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
			if st.CurrentTailnet != nil {
				s.MagicDNS = st.CurrentTailnet.MagicDNSEnabled
			}
			switch st.BackendState {
			case "Running":
				s.State, s.AuthURL = "running", ""
			case "NeedsLogin":
				s.State = "needs-login"
			}
			dnsName.Store(s.DNSName)
			if s.State == "running" && s.MagicDNS && len(s.CertDomains) > 0 && !tlsUp {
				ln, err := ts.ListenTLS("tcp", ":443")
				if err != nil {
					s.Error = err.Error()
				} else {
					tlsUp = true
					go srv443.Serve(ln)
					go warmCert(ctx, lc, s.CertDomains[0], &httpsReady, &certErr)
				}
			}
			s.HTTPSReady = httpsReady.Load()
			if e := certErr.Load().(string); e != "" && s.Error == "" {
				s.Error = e
			}
		}
		sf.set(s)
		select {
		case <-ctx.Done():
			shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			srv80.Shutdown(shut)
			srv443.Shutdown(shut)
			return nil
		case <-tick.C:
		}
	}
}

// plainHandler serves tailnet port 80: a redirect once HTTPS works, the proxy itself in --http-fallback mode,
// and otherwise a hint about what is still missing.
func plainHandler(proxy http.Handler, fallback bool, httpsReady func() bool, dnsName func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case httpsReady():
			http.Redirect(w, r, "https://"+dnsName()+r.URL.RequestURI(), http.StatusPermanentRedirect)
		case fallback:
			proxy.ServeHTTP(w, r)
		default:
			http.Error(w, "WitBox: HTTPS is not enabled for this tailnet yet (Tailscale admin console > DNS: enable MagicDNS and HTTPS certificates).", http.StatusServiceUnavailable)
		}
	})
}

// warmCert obtains the Let's Encrypt certificate up front (tsnet would otherwise fetch it during the first TLS
// handshake), so httpsReady means "a browser can connect right now". Retries until it works.
func warmCert(ctx context.Context, lc *local.Client, domain string, ready *atomic.Bool, certErr *atomic.Value) {
	for ctx.Err() == nil {
		c, cancel := context.WithTimeout(ctx, 3*time.Minute)
		_, _, err := lc.CertPair(c, domain)
		cancel()
		if err == nil {
			certErr.Store("")
			ready.Store(true)
			return
		}
		if !errors.Is(err, context.Canceled) {
			certErr.Store("certificate for " + domain + ": " + err.Error())
		}
		select {
		case <-ctx.Done():
		case <-time.After(30 * time.Second):
		}
	}
}
