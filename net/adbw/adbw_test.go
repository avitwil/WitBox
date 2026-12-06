package adbw

import (
	"bytes"
	"testing"
)

// Both sides of the exchange, with the same password, must reach the same key; with different ones, different keys.
func TestSpake2BothSides(t *testing.T) {
	pw := []byte("123456 and sixty-four bytes of exported key material would follow here")
	a, err := newSpake2(spakeAlice, pairClientName, pairServerName, pw, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := newSpake2(spakeBob, pairServerName, pairClientName, pw, nil)
	if err != nil {
		t.Fatal(err)
	}
	ka, err := a.finish(b.msg[:])
	if err != nil {
		t.Fatal(err)
	}
	kb, err := b.finish(a.msg[:])
	if err != nil {
		t.Fatal(err)
	}
	if ka != kb {
		t.Fatal("the two sides derived different keys")
	}
	c, _ := newSpake2(spakeBob, pairServerName, pairClientName, []byte("654321"), nil)
	kc, _ := c.finish(a.msg[:])
	ka2, _ := a.finish(c.msg[:])
	if kc == ka2 {
		t.Fatal("a wrong password gave the same key")
	}
}

func TestMessageRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	if err := writeMsg(&buf, cmdWRTE, 3, 9, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	m, err := readMsg(&buf)
	if err != nil || m.cmd != cmdWRTE || m.arg0 != 3 || m.arg1 != 9 || string(m.data) != "hello" {
		t.Fatalf("got %+v, %v", m, err)
	}
}

func TestPairCipher(t *testing.T) {
	a, _ := pairCipher(bytes.Repeat([]byte{7}, 64))
	b, _ := pairCipher(bytes.Repeat([]byte{7}, 64))
	for i := 0; i < 3; i++ {
		p, err := b.open(a.seal([]byte("peer info")))
		if err != nil || string(p) != "peer info" {
			t.Fatalf("message %d: %q, %v", i, p, err)
		}
	}
}
