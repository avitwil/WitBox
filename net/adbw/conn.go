// Package adbw is a small adb client for Android's Wireless debugging, for one job: the WitBox phone app installs
// the WitBox watch app on the owner's Wear OS watch, the way `adb pair`, `adb connect` and `adb install` do from a
// computer. It pairs with the six-digit code (pair.go, spake2.go, key.go: adapted from Pinky's wadb package,
// Apache-2.0), then speaks adb's transport protocol (AOSP packages/modules/adb, protocol.txt) over TLS: CNXN,
// STLS, a TLS 1.3 handshake in which the paired key proves who this is, then one stream at a time (OPEN, WRTE,
// OKAY, CLSE). One stream at a time is all an install needs, and keeps this file short.
package adbw

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"
)

const (
	cmdCNXN = 0x4e584e43
	cmdSTLS = 0x534c5453
	cmdAUTH = 0x48545541
	cmdOPEN = 0x4e45504f
	cmdOKAY = 0x59414b4f
	cmdWRTE = 0x45545257
	cmdCLSE = 0x45534c43

	adbVersion  = 0x01000001 // the protocol version that skips checksums
	stlsVersion = 0x01000000
	maxPayload  = 256 << 10 // the largest message this side takes
	// no delayed_ack: every WRTE waits for its OKAY, which is the flow control used here
	hostBanner = "host::features=shell_v2,cmd,stat_v2,ls_v2,fixed_push_mkdir,abb_exec"
)

// ErrUnauthorized is a connection the device refused: this key is not paired (any more).
var ErrUnauthorized = errors.New("adbw: the device does not know this key: pair again")

// Conn is one adb connection. Not safe for concurrent use: one stream at a time.
type Conn struct {
	raw    net.Conn
	tc     net.Conn
	r      *bufio.Reader
	max    int
	nextID uint32
	Banner string
}

type message struct {
	cmd, arg0, arg1 uint32
	data            []byte
}

// Dial connects to the adbd at addr (Wireless debugging's address and port) with key, which must have been paired.
func Dial(ctx context.Context, addr string, key *Key) (*Conn, error) {
	var d net.Dialer
	raw, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("adbw: %w", err)
	}
	ok := false
	defer func() {
		if !ok {
			raw.Close()
		}
	}()
	_ = raw.SetDeadline(time.Now().Add(30 * time.Second))
	if err := writeMsg(raw, cmdCNXN, adbVersion, maxPayload, []byte(hostBanner+"\x00")); err != nil {
		return nil, fmt.Errorf("adbw: connect: %w", err)
	}
	m, err := readMsg(raw)
	if err != nil {
		return nil, fmt.Errorf("adbw: connect: %w", err)
	}
	switch m.cmd {
	case cmdSTLS:
	case cmdAUTH:
		return nil, errors.New("adbw: this port asks for adb's older authentication: it is not Wireless debugging's port")
	default:
		return nil, fmt.Errorf("adbw: connect: unexpected %s", cmdName(m.cmd))
	}
	if err := writeMsg(raw, cmdSTLS, stlsVersion, 0, nil); err != nil {
		return nil, fmt.Errorf("adbw: connect: %w", err)
	}
	tc := tls.Client(raw, &tls.Config{
		MinVersion: tls.VersionTLS13,
		// adbd's certificate is self-signed; what is checked is the other way round: adbd lets in only a paired key
		InsecureSkipVerify: true,
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return &key.cert, nil
		},
	})
	if err := tc.HandshakeContext(ctx); err != nil {
		return nil, fmt.Errorf("adbw: TLS: %w", err)
	}
	r := bufio.NewReaderSize(tc, 64<<10)
	// with TLS 1.3 adbd checks the key after the handshake: an unknown key sees the connection close instead of CNXN
	m, err = readMsg(r)
	if err != nil {
		if errors.Is(err, io.EOF) || isReset(err) || strings.Contains(err.Error(), "certificate") {
			return nil, ErrUnauthorized
		}
		return nil, fmt.Errorf("adbw: connect: %w", err)
	}
	if m.cmd != cmdCNXN {
		return nil, fmt.Errorf("adbw: connect: unexpected %s", cmdName(m.cmd))
	}
	_ = raw.SetDeadline(time.Time{})
	c := &Conn{raw: raw, tc: tc, r: r, max: min(int(m.arg1), maxPayload), Banner: strings.TrimRight(string(m.data), "\x00")}
	if c.max <= 0 {
		c.max = 4096
	}
	ok = true
	return c, nil
}

// Close ends the connection.
func (c *Conn) Close() error { return c.tc.Close() }

// stream is the one open stream of a connection.
type stream struct {
	c             *Conn
	local, remote uint32
	in            []byte // what the device sent while this side was writing
	closed        bool
}

func (c *Conn) deadline(ctx context.Context, idle time.Duration) {
	t := time.Now().Add(idle)
	if dl, ok := ctx.Deadline(); ok && dl.Before(t) {
		t = dl
	}
	_ = c.raw.SetDeadline(t)
}

func (c *Conn) open(ctx context.Context, service string) (*stream, error) {
	c.nextID++
	s := &stream{c: c, local: c.nextID}
	c.deadline(ctx, 30*time.Second)
	if err := writeMsg(c.tc, cmdOPEN, s.local, 0, append([]byte(service), 0)); err != nil {
		return nil, fmt.Errorf("adbw: %w", err)
	}
	for {
		m, err := readMsg(c.r)
		if err != nil {
			return nil, fmt.Errorf("adbw: connection lost: %w", err)
		}
		if m.arg1 != s.local {
			continue // something left from an earlier stream
		}
		switch m.cmd {
		case cmdOKAY:
			s.remote = m.arg0
			return s, nil
		case cmdCLSE:
			return nil, fmt.Errorf("adbw: the device refused %q", firstWord(service))
		}
	}
}

// take handles one message from the device while a stream is open; true when it was the OKAY this side waits for.
func (s *stream) take(m message) (okay bool, err error) {
	if m.arg1 != s.local {
		return false, nil
	}
	switch m.cmd {
	case cmdOKAY:
		return true, nil
	case cmdWRTE:
		s.in = append(s.in, m.data...)
		if len(s.in) > 4<<20 {
			return false, errors.New("adbw: the device sent too much output")
		}
		return false, writeMsg(s.c.tc, cmdOKAY, s.local, s.remote, nil)
	case cmdCLSE:
		s.closed = true
	}
	return false, nil
}

// write sends p, in messages the device takes, each acknowledged before the next.
func (s *stream) write(ctx context.Context, p []byte) error {
	for len(p) > 0 {
		if s.closed {
			return io.ErrClosedPipe
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		n := min(len(p), s.c.max)
		s.c.deadline(ctx, 60*time.Second)
		if err := writeMsg(s.c.tc, cmdWRTE, s.local, s.remote, p[:n]); err != nil {
			return fmt.Errorf("adbw: %w", err)
		}
		p = p[n:]
		for {
			m, err := readMsg(s.c.r)
			if err != nil {
				return fmt.Errorf("adbw: connection lost: %w", err)
			}
			okay, err := s.take(m)
			if err != nil {
				return err
			}
			if okay {
				break
			}
			if s.closed {
				return io.ErrClosedPipe
			}
		}
	}
	return nil
}

// readAll returns everything the device sends until it closes the stream.
func (s *stream) readAll(ctx context.Context, idle time.Duration) ([]byte, error) {
	for !s.closed {
		if err := ctx.Err(); err != nil {
			return s.in, err
		}
		s.c.deadline(ctx, idle)
		m, err := readMsg(s.c.r)
		if err != nil {
			return s.in, fmt.Errorf("adbw: connection lost: %w", err)
		}
		if _, err := s.take(m); err != nil {
			return s.in, err
		}
	}
	return s.in, nil
}

func (s *stream) close() {
	if !s.closed {
		_ = writeMsg(s.c.tc, cmdCLSE, s.local, s.remote, nil)
		s.closed = true
	}
}

// Shell runs a command line on the device and returns what it printed.
func (c *Conn) Shell(ctx context.Context, cmd string) (string, error) {
	s, err := c.open(ctx, "shell:"+cmd)
	if err != nil {
		return "", err
	}
	defer s.close()
	out, err := s.readAll(ctx, 60*time.Second)
	return string(out), err
}

// Install installs the package read from r (size bytes), replacing an installed one, as `adb install -r` does:
// the file is streamed to the package manager, nothing is left on the device. progress, when not nil, is told how
// many bytes went. The package manager's answer ("Success", or its failure line) is returned.
func (c *Conn) Install(ctx context.Context, r io.Reader, size int64, progress func(sent int64)) (string, error) {
	if size <= 0 {
		return "", errors.New("adbw: empty package")
	}
	s, err := c.open(ctx, fmt.Sprintf("exec:cmd package install -r -S %d", size))
	if err != nil {
		return "", err
	}
	defer s.close()
	buf := make([]byte, 64<<10)
	var sent int64
	for sent < size {
		n, rerr := io.ReadFull(r, buf[:min(int64(len(buf)), size-sent)])
		if n > 0 {
			if err := s.write(ctx, buf[:n]); err != nil {
				if errors.Is(err, io.ErrClosedPipe) { // the package manager gave up early: its message says why
					break
				}
				return "", err
			}
			sent += int64(n)
			if progress != nil {
				progress(sent)
			}
		}
		if rerr != nil {
			if sent < size {
				return "", fmt.Errorf("adbw: reading the package: %w", rerr)
			}
			break
		}
	}
	out, err := s.readAll(ctx, 5*time.Minute) // verifying and installing takes a while on a watch
	res := strings.TrimSpace(string(out))
	if err != nil && res == "" {
		return "", err
	}
	if !strings.HasPrefix(res, "Success") {
		if res == "" {
			res = "no answer from the package manager"
		}
		return res, fmt.Errorf("adbw: install failed: %s", res)
	}
	return res, nil
}

func firstWord(s string) string {
	if i := strings.IndexAny(s, " :"); i >= 0 {
		return s[:i+1]
	}
	return s
}

func writeMsg(w io.Writer, cmd, arg0, arg1 uint32, data []byte) error {
	buf := make([]byte, 24, 24+len(data))
	binary.LittleEndian.PutUint32(buf[0:], cmd)
	binary.LittleEndian.PutUint32(buf[4:], arg0)
	binary.LittleEndian.PutUint32(buf[8:], arg1)
	binary.LittleEndian.PutUint32(buf[12:], uint32(len(data)))
	var sum uint32
	for _, b := range data {
		sum += uint32(b)
	}
	binary.LittleEndian.PutUint32(buf[16:], sum)
	binary.LittleEndian.PutUint32(buf[20:], cmd^0xffffffff)
	_, err := w.Write(append(buf, data...))
	return err
}

func readMsg(r io.Reader) (message, error) {
	var hdr [24]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return message{}, err
	}
	m := message{cmd: binary.LittleEndian.Uint32(hdr[0:]), arg0: binary.LittleEndian.Uint32(hdr[4:]), arg1: binary.LittleEndian.Uint32(hdr[8:])}
	n := binary.LittleEndian.Uint32(hdr[12:])
	if binary.LittleEndian.Uint32(hdr[20:]) != m.cmd^0xffffffff {
		return message{}, errors.New("bad message magic")
	}
	if n > 1<<20 {
		return message{}, fmt.Errorf("message too large (%d bytes)", n)
	}
	if n > 0 {
		m.data = make([]byte, n)
		if _, err := io.ReadFull(r, m.data); err != nil {
			return message{}, err
		}
	}
	return m, nil
}

func cmdName(c uint32) string {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], c)
	for _, x := range b {
		if x < 'A' || x > 'Z' {
			return fmt.Sprintf("0x%08x", c)
		}
	}
	return string(b[:])
}
