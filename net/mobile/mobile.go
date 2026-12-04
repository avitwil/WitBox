// Package mobile is the in-process binding of the built-in connection for the Android apps: one node per
// process, the same client.Client the desktop sidecar runs, behind an API small enough for a thin JNI layer
// (lib/, built by build.sh into libwitboxnet.so). See ../README.md ("Android").
//
// What is different on a phone:
//   - Android denies apps the netlink socket (net.Interfaces fails on Android 11+), so tsnet's network monitor
//     cannot list interfaces or see changes. The app passes them down instead (SetNetwork, from
//     ConnectivityManager / java.net.NetworkInterface) and this package serves them to tsnet through
//     netmon.RegisterInterfaceGetter — the hook Tailscale's own Android app uses (see netmon_android.go).
//   - The access token is made once per process and survives Stop/Start, so a page loaded in the web view keeps
//     working when the node is restarted (the cookie stays valid).
package mobile

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/netip"
	"os"
	"sync"
	"time"

	"witbox.local/net/client"
)

var (
	mu     sync.Mutex // cur, token
	stMu   sync.Mutex // last, seq, change
	cur    *client.Client
	token  string
	last   = stopped("")
	seq    uint64                // bumped on every status change
	change = make(chan struct{}) // closed and replaced on every status change
	// Logf is where the node's few log lines go (logcat on Android). Never receives the token.
	Logf = log.Printf
)

func stopped(target string) client.Status {
	return client.Status{Mode: "client", State: "stopped", Target: target, TailnetIPs: []string{}, PID: os.Getpid()}
}

// setStatus is the client's OnStatus; client.Start already calls it, so it has a lock of its own (stMu, not mu).
func setStatus(s client.Status) {
	stMu.Lock()
	last = s
	seq++
	close(change)
	change = make(chan struct{})
	stMu.Unlock()
}

// Start brings the node up and binds the loopback proxy; it returns as soon as the port is bound, the rest
// arrives through Status. dir: app-private state directory (node keys). controlURL: "" = Tailscale.
// Calling it while a node is running is an error (Stop first).
func Start(dir, hostname, controlURL, target string) error {
	mu.Lock()
	defer mu.Unlock()
	if cur != nil {
		return errors.New("already started")
	}
	if token == "" {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return err
		}
		token = hex.EncodeToString(b)
	}
	// tsnet and its dependencies look at these for caches and temp files; an app has no HOME.
	os.Setenv("HOME", dir)
	os.Setenv("TMPDIR", dir)
	c, err := client.Start(client.Options{Dir: dir, Hostname: hostname, ControlURL: controlURL, Target: target, Token: token,
		OnStatus: setStatus, Logf: Logf, IdlePoll: 10 * time.Second, FastProbe: true})
	if err != nil {
		return err
	}
	cur = c
	return nil
}

// Stop takes the node down (keys stay in dir: the next Start needs no login). Safe to call when not started.
func Stop() {
	mu.Lock()
	c := cur
	cur = nil
	mu.Unlock()
	if c != nil {
		c.Close() // publishes "stopped"
	}
}

// Logout signs the node out at the control server and stops it; the app then deletes dir.
func Logout() error {
	mu.Lock()
	c := cur
	mu.Unlock()
	if c == nil {
		return errors.New("not started")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	err := c.Logout(ctx)
	cancel()
	Stop()
	return err
}

// Status is the current status as JSON, with the fields of the sidecar's status file (state, authUrl, addr,
// reachable, targetError, backendState, …) plus "seq", a counter for WaitStatus.
func Status() string {
	stMu.Lock()
	defer stMu.Unlock()
	return statusJSON()
}

func statusJSON() string {
	b, _ := json.Marshal(struct {
		client.Status
		Seq uint64 `json:"seq"`
	}{last, seq})
	return string(b)
}

// WaitStatus blocks until the status is newer than seq (0 = return at once) or timeoutMs passed, and returns
// it. The app's watcher thread sits in this call, so nothing polls.
func WaitStatus(since uint64, timeoutMs int) string {
	stMu.Lock()
	if seq != since || timeoutMs <= 0 {
		defer stMu.Unlock()
		return statusJSON()
	}
	ch := change
	stMu.Unlock()
	select {
	case <-ch:
	case <-time.After(time.Duration(timeoutMs) * time.Millisecond):
	}
	return Status()
}

// EnterURL is what the web view loads first (sets the token cookie, redirects to next); "" when not started.
func EnterURL(next string) string {
	mu.Lock()
	defer mu.Unlock()
	if cur == nil {
		return ""
	}
	return cur.EnterURL(next)
}

// Token is the access token for native requests (header client.HeaderName); "" before the first Start.
func Token() string {
	mu.Lock()
	defer mu.Unlock()
	return token
}

// Network is what the app knows about the device's network (Android: ConnectivityManager + NetworkInterface).
type Network struct {
	Ifaces []struct {
		Name      string   `json:"name"`
		Index     int      `json:"index"`
		MTU       int      `json:"mtu"`
		Up        bool     `json:"up"`
		Broadcast bool     `json:"broadcast"`
		Loopback  bool     `json:"loopback"`
		P2P       bool     `json:"p2p"`
		Multicast bool     `json:"multicast"`
		Addrs     []string `json:"addrs"` // "192.168.1.7/24", "fe80::1/64"
	} `json:"ifaces"`
	Default string   `json:"default"` // name of the interface of the default network, "" = offline
	Gateway string   `json:"gateway"` // its IPv4 gateway, "" when unknown
	DNS     []string `json:"dns"`     // its resolvers (kept for diagnostics; lookups go through the system resolver)
}

// iface is one interface in the shape netmon wants (see netmon_android.go).
type iface struct {
	net.Interface
	addrs []net.Addr
}

var (
	netMu    sync.Mutex
	netSnap  []iface
	netKnown bool
)

// SetNetwork replaces the interface list, default route and gateway with what the app reports, and wakes the
// node's network monitor. Call it once before Start and on every connectivity change.
func SetNetwork(jsonText string) error {
	var n Network
	if err := json.Unmarshal([]byte(jsonText), &n); err != nil {
		return err
	}
	var list []iface
	for _, i := range n.Ifaces {
		it := iface{Interface: net.Interface{Index: i.Index, MTU: i.MTU, Name: i.Name}}
		for on, f := range map[net.Flags]bool{net.FlagUp: i.Up, net.FlagRunning: i.Up, net.FlagBroadcast: i.Broadcast, net.FlagLoopback: i.Loopback, net.FlagPointToPoint: i.P2P, net.FlagMulticast: i.Multicast} {
			if f {
				it.Flags |= on
			}
		}
		for _, a := range i.Addrs {
			if p, err := netip.ParsePrefix(a); err == nil {
				it.addrs = append(it.addrs, &net.IPNet{IP: p.Addr().AsSlice(), Mask: net.CIDRMask(p.Bits(), p.Addr().BitLen())})
			}
		}
		list = append(list, it)
	}
	netMu.Lock()
	netSnap, netKnown = list, true
	netMu.Unlock()
	applyDefaultRoute(n.Default, n.Gateway)
	mu.Lock()
	c := cur
	mu.Unlock()
	if c != nil {
		c.NetworkChanged()
	}
	return nil
}

func snapshot() ([]iface, bool) {
	netMu.Lock()
	defer netMu.Unlock()
	return netSnap, netKnown
}
