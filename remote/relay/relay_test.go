package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const goodPassword = "correct horse 42!"

type clock struct {
	mu sync.Mutex
	at time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.at }
func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(d)
}

type fixture struct {
	*testing.T
	directory string
	clock     *clock
	relay     *relay
	server    *httptest.Server
}

func start(t *testing.T, names ...string) *fixture {
	t.Helper()
	t.Parallel()
	f := &fixture{T: t, directory: t.TempDir(), clock: &clock{at: time.Now()}}
	users, err := openUsers(f.directory)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		if err := users.add(name, goodPassword); err != nil {
			t.Fatal(err)
		}
	}
	if f.relay, err = newRelay(f.directory, true, f.clock.now); err != nil {
		t.Fatal(err)
	}
	f.server = httptest.NewServer(f.relay)
	t.Cleanup(f.server.Close)
	return f
}

func (f *fixture) call(method, path, token, from string, body any) (int, map[string]any, http.Header) {
	f.Helper()
	data, _ := json.Marshal(body)
	request, _ := http.NewRequest(method, f.server.URL+path, bytes.NewReader(data))
	request.Header.Set("X-Forwarded-For", from)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		f.Fatal(err)
	}
	defer response.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(response.Body).Decode(&out)
	return response.StatusCode, out, response.Header
}

func (f *fixture) try(from, name, password string) int {
	f.Helper()
	status, _, _ := f.call("POST", "/api/login", "", from, map[string]string{"username": name, "password": password})
	return status
}

func (f *fixture) token(name string) string {
	f.Helper()
	status, body, _ := f.call("POST", "/api/login", "", "198.51.100.9", map[string]string{"username": name, "password": goodPassword})
	if status != 200 {
		f.Fatalf("login of %s: %d %v", name, status, body)
	}
	return body["token"].(string)
}

func (f *fixture) dial(path, token string) *websocket.Conn {
	f.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, f.server.URL+path, &websocket.DialOptions{HTTPHeader: http.Header{
		"Authorization": {"Bearer " + token}, "X-Forwarded-For": {"198.51.100.9"}}})
	if err != nil {
		f.Fatal(err)
	}
	conn.SetReadLimit(1 << 20)
	f.Cleanup(func() { conn.CloseNow() })
	return conn
}

func (f *fixture) read(conn *websocket.Conn) (websocket.MessageType, []byte) {
	f.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	kind, data, err := conn.Read(ctx)
	if err != nil {
		f.Fatal(err)
	}
	return kind, data
}

func (f *fixture) closeCode(conn *websocket.Conn) websocket.StatusCode {
	f.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	for {
		if _, _, err := conn.Read(ctx); err != nil {
			return websocket.CloseStatus(err)
		}
	}
}

func write(t *testing.T, conn *websocket.Conn, kind websocket.MessageType, data []byte) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, kind, data); err != nil {
		t.Fatal(err)
	}
}

const hostA = "hostAAAAAAAAAAAAAAAAAAAAAA"

func TestPasswordRecords(t *testing.T) {
	stored := hashPassword(goodPassword)
	if !strings.HasPrefix(stored, "argon2id$7168$5$1$") || strings.Contains(stored, goodPassword) {
		t.Fatal(stored)
	}
	if !verifyPassword(goodPassword, stored) || verifyPassword(goodPassword+"?", stored) {
		t.Fatal("verification is wrong")
	}
	for _, bad := range []string{"", "x", "argon2id$7168$5$1$$", "argon2id$99999999$5$1$AAAA$AAAA", "argon2id$7168$5$1$AAAAAAAAAAAAAAAAAAAAAA$"} {
		if verifyPassword("", bad) || verifyPassword("x", bad) {
			t.Fatalf("a malformed record verified: %q", bad)
		}
	}
}

func TestLoginTokenAndLogout(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	if status, body, _ := f.call("GET", "/api/hosts", token, "198.51.100.9", nil); status != 200 || body["username"] != "alice" {
		t.Fatal(status, body)
	}
	wrongStatus, wrong, _ := f.call("POST", "/api/login", "", "10.0.0.1", map[string]string{"username": "alice", "password": "wrong password 1"})
	unknownStatus, unknown, _ := f.call("POST", "/api/login", "", "10.0.0.1", map[string]string{"username": "mallory", "password": "wrong password 1"})
	if wrongStatus != 401 || unknownStatus != 401 || wrong["error"] != unknown["error"] {
		t.Fatal("a wrong name must look like a wrong password", wrong, unknown)
	}
	saved, _ := os.ReadFile(filepath.Join(f.directory, "sessions.json"))
	if len(saved) == 0 || bytes.Contains(saved, []byte(token)) {
		t.Fatal("the token itself must not be stored")
	}
	for _, bad := range []string{"", "not-a-token"} {
		if status, _, _ := f.call("GET", "/api/hosts", bad, "198.51.100.9", nil); status != 401 {
			t.Fatal(bad, status)
		}
	}
	f.call("POST", "/api/logout", token, "198.51.100.9", nil)
	if status, _, _ := f.call("GET", "/api/hosts", token, "198.51.100.9", nil); status != 401 {
		t.Fatal("logout must end the login", status)
	}
}

func TestRepeatedFailuresBanTheAddressOnly(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	for i := range failuresPerIP {
		if status := f.try("203.0.113.7", "alice", "guess guess 12"); status != 401 {
			t.Fatal(i, status)
		}
	}
	status, _, header := f.call("POST", "/api/login", "", "203.0.113.7", map[string]string{"username": "alice", "password": goodPassword})
	if status != 429 || header.Get("Retry-After") != "900" {
		t.Fatal("the right password is refused during a ban", status, header)
	}
	if status, _, _ := f.call("GET", "/", "", "203.0.113.7", nil); status != 429 {
		t.Fatal("a banned address gets nothing", status)
	}
	if status, _, _ := f.call("GET", "/api/hosts", token, "203.0.113.7", nil); status != 200 {
		t.Fatal("a device that is logged in keeps working behind the same address", status)
	}
	if status := f.try("198.51.100.9", "alice", goodPassword); status != 200 {
		t.Fatal("another address is unaffected", status)
	}
	f.clock.advance(firstBan)
	for range failuresPerIP {
		f.try("203.0.113.7", "alice", "guess guess 12")
	}
	if wait := f.relay.guard.banned("203.0.113.7"); wait != 2*firstBan {
		t.Fatal("the second ban doubles", wait)
	}
}

func TestParallelGuessesAreAllCounted(t *testing.T) {
	f := start(t, "alice")
	var wg sync.WaitGroup
	var mu sync.Mutex
	statuses := map[int]int{}
	for range 40 {
		wg.Go(func() {
			status := f.try("203.0.113.7", "alice", "guess guess 12")
			mu.Lock()
			statuses[status]++
			mu.Unlock()
		})
	}
	wg.Wait()
	if statuses[401] > failuresPerIP || statuses[200] != 0 {
		t.Fatal(statuses)
	}
}

func TestManyAddressesCannotShareGuessesAtOneAccount(t *testing.T) {
	g := newGuard(time.Now)
	for i := range failuresPerName {
		g.failLogin(addressKey("10.1.0."+string(rune('0'+i%10))+string(rune('0'+i/10))), "alice")
	}
	if g.locked("alice") == 0 || g.locked("bob") != 0 {
		t.Fatal("only the attacked account locks")
	}
}

func TestStrangersThatKeepAskingAreBanned(t *testing.T) {
	f := start(t)
	for i := range rejectionsPerIP {
		if status, _, _ := f.call("GET", "/wp-login.php", "", "203.0.113.7", nil); status != 404 {
			t.Fatal(i, status)
		}
	}
	if status, _, _ := f.call("GET", "/", "", "203.0.113.7", nil); status != 429 {
		t.Fatal(status)
	}
}

func TestAddressKeys(t *testing.T) {
	for in, want := range map[string]string{"203.0.113.7": "203.0.113.7", "::ffff:203.0.113.7": "203.0.113.7",
		"2001:db8:1:2:aaaa::1": "2001:db8:1:2::/64", "nonsense": "unknown", "": "unknown"} {
		if got := addressKey(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
	r := &relay{trustProxy: true}
	request := httptest.NewRequest("GET", "/", nil)
	request.Header.Add("X-Forwarded-For", "1.1.1.1, 203.0.113.7")
	if got := r.address(request); got != "203.0.113.7" {
		t.Fatal("only the proxy's own entry counts", got)
	}
	if got := (&relay{}).address(request); got != "192.0.2.1" {
		t.Fatal("the header is ignored without a proxy", got)
	}
}

func TestOnlyTheNamedProxyMayConnect(t *testing.T) {
	f := start(t, "alice")
	at, found, asked := &clock{at: time.Now()}, []string{"127.0.0.1", "::1"}, 0
	f.relay.proxy = &proxyPeer{name: "caddy", now: at.now, lookup: func(_ context.Context, name string) ([]string, error) {
		if asked++; name != "caddy" {
			t.Error("asked for", name)
		}
		if found == nil {
			return nil, errors.New("no such host")
		}
		return found, nil
	}}
	if got := f.try("203.0.113.7", "alice", goodPassword); got != 200 {
		t.Fatal("the proxy is let through", got)
	}
	// Recreated with another address: the old one may belong to someone else now.
	found = []string{"172.20.0.9"}
	at.advance(proxyKnownFor)
	if got := f.try("203.0.113.7", "alice", goodPassword); got != 403 {
		t.Fatal("a neighbour is refused, even with the right password", got)
	}
	before := asked
	for range 20 {
		f.try("203.0.113.7", "alice", goodPassword)
	}
	if asked != before {
		t.Fatal("a neighbour cannot cause a lookup per request", asked-before)
	}
	found = []string{"127.0.0.1", "::1"}
	at.advance(proxyAskAgain)
	if got := f.try("203.0.113.7", "alice", goodPassword); got != 200 {
		t.Fatal("the proxy's new address is found within a second", got)
	}
	found = nil
	at.advance(proxyKnownFor)
	if got := f.try("203.0.113.7", "alice", goodPassword); got != 403 {
		t.Fatal("nobody is trusted while the name is unknown", got)
	}
}

func TestAccountsFromTheCommandLineApplyToARunningRelay(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	phoneLogin := f.token("alice")
	conn := f.dial("/api/host?id="+hostA, token)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go f.relay.watchLogins(ctx, 100*time.Millisecond)

	run := func(input string, args ...string) string {
		var out bytes.Buffer
		if err := run(args, f.directory, strings.NewReader(input), &out); err != nil {
			t.Fatal(args, err)
		}
		return out.String()
	}
	run("another long password\n", "user", "add", "bob")
	if got := run("", "user", "list"); got != "alice\nbob\n" {
		t.Fatal(got)
	}
	time.Sleep(1100 * time.Millisecond)
	if status := f.try("198.51.100.9", "bob", "another long password"); status != 200 {
		t.Fatal("a new account works without a restart", status)
	}
	run("a new long password 7\n", "user", "passwd", "alice")
	if code := f.closeCode(conn); code != closeLoginEnded {
		t.Fatal("changing the password closes open connections", code)
	}
	if status, _, _ := f.call("GET", "/api/hosts", phoneLogin, "198.51.100.9", nil); status != 401 {
		t.Fatal("changing the password ends every login", status)
	}
	if f.try("198.51.100.8", "alice", goodPassword) != 401 || f.try("198.51.100.8", "alice", "a new long password 7") != 200 {
		t.Fatal("only the new password works")
	}
	for _, bad := range [][]string{{"user", "add", "Alice"}, {"user", "add", "alice"}, {"user", "passwd", "ghost"}, {"user", "remove", "ghost"}, {"user", "add"}, {"nonsense"}} {
		if err := runQuiet(bad, f.directory, "a long enough password\n"); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	if err := runQuiet([]string{"user", "add", "carol"}, f.directory, "short\n"); err == nil {
		t.Fatal("a short password was accepted")
	}
	reopened, err := newRelay(f.directory, true, time.Now)
	if err != nil || len(reopened.sessions.records) == 0 {
		t.Fatal("logins survive a restart", err)
	}
}

func runQuiet(args []string, directory, input string) error {
	var out bytes.Buffer
	return run(args, directory, strings.NewReader(input), &out)
}

func TestLoginsInUseAreExtended(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	for range 4 {
		f.clock.advance(20 * 24 * time.Hour)
		if status, _, _ := f.call("GET", "/api/hosts", token, "198.51.100.9", nil); status != 200 {
			t.Fatal("a device in use must not be logged out", status)
		}
	}
	f.clock.advance(31 * 24 * time.Hour)
	if status, _, _ := f.call("GET", "/api/hosts", token, "198.51.100.9", nil); status != 401 {
		t.Fatal("an unused login expires", status)
	}
}

func TestFramesReachOnlyTheRightEnd(t *testing.T) {
	f := start(t, "alice", "bob")
	alice, bob := f.token("alice"), f.token("bob")
	computer := f.dial("/api/host?id="+hostA, alice)
	if status, _, _ := f.call("GET", "/api/client?id="+hostA, bob, "198.51.100.9", nil); status != 404 {
		t.Fatal("another account cannot reach the computer", status)
	}
	if _, body, _ := f.call("GET", "/api/hosts", bob, "198.51.100.9", nil); len(body["hosts"].([]any)) != 0 {
		t.Fatal("another account cannot see the computer", body)
	}
	if _, body, _ := f.call("GET", "/api/hosts", alice, "198.51.100.9", nil); len(body["hosts"].([]any)) != 1 {
		t.Fatal(body)
	}

	one, two := f.dial("/api/client?id="+hostA, alice), f.dial("/api/client?id="+hostA, alice)
	channels := []uint32{}
	for range 2 {
		kind, data := f.read(computer)
		var opened struct {
			Type, Address string
			Channel       uint32
		}
		if json.Unmarshal(data, &opened); kind != websocket.MessageText || opened.Type != "open" || opened.Address != "198.51.100.9" {
			t.Fatal(string(data))
		}
		channels = append(channels, opened.Channel)
	}
	write(t, one, websocket.MessageBinary, []byte("from one"))
	_, data := f.read(computer)
	from := binary.BigEndian.Uint32(data)
	if string(data[4:]) != "from one" {
		t.Fatal(string(data))
	}
	other := channels[0]
	if other == from {
		other = channels[1]
	}
	frame := func(channel uint32, text string) []byte {
		return append(binary.BigEndian.AppendUint32(nil, channel), text...)
	}
	write(t, computer, websocket.MessageBinary, frame(from, "to one"))
	write(t, computer, websocket.MessageBinary, frame(other, "to two"))
	write(t, computer, websocket.MessageBinary, frame(9999, "to nobody"))
	if _, got := f.read(one); string(got) != "to one" {
		t.Fatal(string(got))
	}
	if _, got := f.read(two); string(got) != "to two" {
		t.Fatal(string(got))
	}
	large := bytes.Repeat([]byte{7}, 65535)
	write(t, one, websocket.MessageBinary, large)
	if _, got := f.read(computer); len(got) != len(large)+4 {
		t.Fatal(len(got))
	}

	order, _ := json.Marshal(map[string]any{"type": "close", "channel": other})
	write(t, computer, websocket.MessageText, order)
	if code := f.closeCode(two); code != closeEndedByHost {
		t.Fatal("the computer can end a phone's connection", code)
	}
	if _, got := f.read(computer); !strings.Contains(string(got), `"close"`) {
		t.Fatal(string(got))
	}
	computer.Close(websocket.StatusNormalClosure, "")
	if code := f.closeCode(one); code != closeHostGone {
		t.Fatal("phones learn that the computer left", code)
	}
}

func TestAReconnectingComputerReplacesItself(t *testing.T) {
	f := start(t, "alice")
	token := f.token("alice")
	first := f.dial("/api/host?id="+hostA, token)
	second := f.dial("/api/host?id="+hostA, token)
	if code := f.closeCode(first); code != closeReplaced {
		t.Fatal(code)
	}
	phone := f.dial("/api/client?id="+hostA, token)
	f.read(second) // open
	write(t, phone, websocket.MessageBinary, []byte("hello"))
	if _, got := f.read(second); string(got[4:]) != "hello" {
		t.Fatal(string(got))
	}
	for i := range hostsPerAccount - 1 {
		f.dial("/api/host?id="+hostA+string(rune('a'+i)), token)
	}
	// A connection is open slightly before the relay lists it.
	for end := time.Now().Add(5 * time.Second); len(f.relay.hub.hosts("alice")) < hostsPerAccount && time.Now().Before(end); {
		time.Sleep(5 * time.Millisecond)
	}
	if status, _, _ := f.call("GET", "/api/host?id="+hostA+"z", token, "198.51.100.9", nil); status != 409 {
		t.Fatal("computers per account are limited", status)
	}
}

func TestASlowPhoneIsCutOffAndDoesNotHoldTheComputer(t *testing.T) {
	c := &client{wake: make(chan struct{}, 1), cancel: func() {}}
	frame := make([]byte, 60000)
	for range clientBacklog/len(frame) + 2 {
		c.send(frame) // Nothing reads: this must return at once.
	}
	if c.code != closeTooSlow || c.bytes > clientBacklog {
		t.Fatal(c.code, c.bytes)
	}
}

func TestABrowserPageCannotOpenAConnection(t *testing.T) {
	f := start(t, "alice")
	request, _ := http.NewRequest("GET", f.server.URL+"/api/host?id="+hostA, nil)
	for key, value := range map[string]string{"Authorization": "Bearer " + f.token("alice"), "Origin": "https://evil.example",
		"Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="} {
		request.Header.Set(key, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 403 {
		t.Fatal(response.StatusCode)
	}
}
