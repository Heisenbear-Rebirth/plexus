package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coder/websocket"
)

func TestChangingTheOwnPassword(t *testing.T) {
	f := start(t, "alice", "bob")
	mine, other, bob := f.token("alice"), f.token("alice"), f.token("bob")
	computer, phone := f.dial("/api/host?id="+hostA, mine), (*websocket.Conn)(nil)
	phone = f.dial("/api/client?id="+hostA, other)
	f.read(computer) // open

	change := func(token, current, next string, signOut bool) (int, map[string]any) {
		status, body, _ := f.call("POST", "/api/password", token, "198.51.100.9", map[string]any{"current": current, "next": next, "signOutOthers": signOut})
		return status, body
	}
	if status, _ := change("", goodPassword, "k7mq2xvt", true); status != 401 {
		t.Fatal("it needs a login", status)
	}
	if status, _ := change(mine, "not the password", "k7mq2xvt", true); status != 403 {
		t.Fatal("it needs the current password", status)
	}
	for _, weak := range []string{"seven77", "", goodPassword} {
		if status, _ := change(mine, goodPassword, weak, true); status != 400 {
			t.Fatal(weak, status)
		}
	}
	before, _ := os.ReadFile(filepath.Join(f.directory, "users.json"))

	hosts := func(token string) int {
		status, _, _ := f.call("GET", "/api/hosts", token, "198.51.100.9", nil)
		return status
	}
	if status, body := change(mine, goodPassword, "k7mq2xvt", false); status != 200 {
		t.Fatal(status, body)
	}
	if hosts(mine) != 200 || hosts(other) != 200 {
		t.Fatal("everyone stays signed in unless asked otherwise")
	}
	if f.try("198.51.100.8", "alice", goodPassword) != 401 || f.try("198.51.100.8", "alice", "k7mq2xvt") != 200 {
		t.Fatal("only the new password works")
	}
	if status, _ := change(mine, "k7mq2xvt", "Wx3!pq9Z", true); status != 200 {
		t.Fatal(status)
	}
	if hosts(mine) != 200 || hosts(other) != 401 || hosts(bob) != 200 {
		t.Fatal("only this device stays", hosts(mine), hosts(other), hosts(bob))
	}
	if code := f.closeCode(phone); code != closeLoginEnded {
		t.Fatal("the other device's connection ends", code)
	}
	if f.relay.hub.canJoin("alice", hostA) != nil {
		t.Fatal("this device's connection goes on")
	}
	after, _ := os.ReadFile(filepath.Join(f.directory, "users.json"))
	for _, secret := range []string{goodPassword, "k7mq2xvt", "Wx3!pq9Z"} {
		if bytes.Contains(before, []byte(secret)) || bytes.Contains(after, []byte(secret)) {
			t.Fatal("no password is stored")
		}
	}
}

func TestGuessingTheCurrentPasswordCountsAsLoginFailures(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	guess := func(from string) int {
		status, _, _ := f.call("POST", "/api/password", token, from, map[string]any{"current": "wrong wrong", "next": "k7mq2xvt"})
		return status
	}
	for i := range 5 {
		if got := guess("203.0.113.7"); got != 403 {
			t.Fatal(i, got)
		}
		if got := f.try("203.0.113.7", "alice", "wrong wrong"); got != 401 {
			t.Fatal(i, got)
		}
	}
	if guess("203.0.113.7") != 429 || f.try("203.0.113.7", "alice", goodPassword) != 429 {
		t.Fatal("both count towards one ban")
	}
	for i := range 10 { // From elsewhere, up to the account's own limit of 20.
		if got := guess("203.0.113." + string(rune('a'+i))); got != 403 && got != 429 {
			t.Fatal(i, got)
		}
	}
	if status, _, _ := f.call("POST", "/api/password", token, "192.0.2.50", map[string]any{"current": goodPassword, "next": "k7mq2xvt"}); status != 429 {
		t.Fatal("the account is locked for password changes too", status)
	}
	if status, _, _ := f.call("GET", "/api/hosts", token, "203.0.113.7", nil); status != 200 {
		t.Fatal("the login itself still works", status)
	}
}

func TestTheCommandLineReadsNamesAsLoginsDo(t *testing.T) {
	t.Parallel()
	directory, out := t.TempDir(), &bytes.Buffer{}
	if err := run([]string{"user", "add", "Alice"}, directory, strings.NewReader(goodPassword+"\n"), out); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"user", "add", "carol"}, directory, strings.NewReader("seven77\n"), out); err == nil {
		t.Fatal("eight characters at least")
	}
	out.Reset()
	if _ = run([]string{"user", "list"}, directory, nil, out); out.String() != "alice\n" {
		t.Fatal(out.String())
	}
}
