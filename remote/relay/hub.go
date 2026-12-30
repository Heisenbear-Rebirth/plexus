package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sort"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// The hub connects phones to computers of the same account. Everything it
// carries is encrypted between the two ends (see PROTOCOL.md); the hub sees
// only sizes and times.
const (
	maxFrame          = 65535 + 64  // one encrypted message
	clientBacklog     = 1024 * 1024 // bytes waiting for a slow phone
	writeTimeout      = 15 * time.Second
	hostPing          = 45 * time.Second // the computer waits 80 s for a sign of life
	clientPing        = 4 * time.Minute  // each one wakes a sleeping phone; mobile networks drop a connection silent for longer
	pingTimeout       = 20 * time.Second
	hostsPerAccount   = 4
	clientsPerAccount = 16
	clientsPerHost    = 8
)

const (
	closeReplaced    = websocket.StatusCode(4000)
	closeHostGone    = websocket.StatusCode(4001)
	closeTooSlow     = websocket.StatusCode(4002)
	closeLoginEnded  = websocket.StatusCode(4003)
	closeEndedByHost = websocket.StatusCode(4004)
)

type hub struct {
	mu       sync.Mutex
	accounts map[string]*account
}

type account struct {
	hosts   map[string]*host
	clients int
}

type host struct {
	id     string
	login  string // digest of the login used, so ending the login ends the connection
	conn   *websocket.Conn
	since  time.Time
	cancel context.CancelFunc

	write sync.Mutex

	mu      sync.Mutex
	next    uint32
	clients map[uint32]*client
}

type client struct {
	login   string
	conn    *websocket.Conn
	channel uint32
	cancel  context.CancelFunc

	mu      sync.Mutex
	waiting [][]byte
	bytes   int
	wake    chan struct{}
	code    websocket.StatusCode
	reason  string
}

var (
	errHostOffline = errors.New("电脑不在线。")
	errTooMany     = errors.New("连接数已达上限。")
)

func newHub() *hub { return &hub{accounts: map[string]*account{}} }

type hostInfo struct {
	ID    string    `json:"id"`
	Since time.Time `json:"since"`
}

func (h *hub) hosts(username string) []hostInfo {
	h.mu.Lock()
	defer h.mu.Unlock()
	list := []hostInfo{}
	if a := h.accounts[username]; a != nil {
		for _, entry := range a.hosts {
			list = append(list, hostInfo{ID: entry.id, Since: entry.since})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
	return list
}

func (h *hub) canHost(username, id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a := h.accounts[username]; a != nil && a.hosts[id] == nil && len(a.hosts) >= hostsPerAccount {
		return errTooMany
	}
	return nil
}

func (h *hub) canJoin(username, id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.accounts[username]
	if a == nil || a.hosts[id] == nil {
		return errHostOffline
	}
	if a.clients >= clientsPerAccount {
		return errTooMany
	}
	return nil
}

func (h *hub) account(username string) *account {
	a := h.accounts[username]
	if a == nil {
		a = &account{hosts: map[string]*host{}}
		h.accounts[username] = a
	}
	return a
}

func (h *hub) tidy(username string) {
	if a := h.accounts[username]; a != nil && len(a.hosts) == 0 && a.clients == 0 {
		delete(h.accounts, username)
	}
}

// serveHost runs a computer's connection until it ends.
func (h *hub) serveHost(ctx context.Context, conn *websocket.Conn, username, id, login string) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	me := &host{id: id, login: login, conn: conn, since: time.Now().UTC(), cancel: cancel, clients: map[uint32]*client{}}

	h.mu.Lock()
	a := h.account(username)
	previous := a.hosts[id]
	if previous == nil && len(a.hosts) >= hostsPerAccount {
		h.tidy(username)
		h.mu.Unlock()
		conn.Close(websocket.StatusPolicyViolation, "too many computers")
		return
	}
	a.hosts[id] = me
	h.mu.Unlock()
	if previous != nil { // The same computer reconnected before its old connection timed out.
		go previous.conn.Close(closeReplaced, "replaced by a newer connection")
	}

	defer func() {
		h.mu.Lock()
		if a.hosts[id] == me {
			delete(a.hosts, id)
		}
		h.tidy(username)
		h.mu.Unlock()
		me.mu.Lock()
		left := me.clients
		me.clients = nil
		me.mu.Unlock()
		for _, c := range left {
			c.end(closeHostGone, "computer disconnected")
		}
		conn.CloseNow()
	}()

	go keepAlive(ctx, cancel, conn, hostPing)
	conn.SetReadLimit(maxFrame + 4)
	buffer := make([]byte, 0, 4096)
	for {
		kind, message, err := readFrame(ctx, conn, buffer)
		if err != nil {
			return
		}
		buffer = message[:0]
		if kind == websocket.MessageText {
			var order struct {
				Type    string `json:"type"`
				Channel uint32 `json:"channel"`
			}
			if json.Unmarshal(message, &order) != nil {
				continue
			}
			if order.Type == "close" {
				if c := me.client(order.Channel); c != nil {
					c.end(closeEndedByHost, "ended by the computer")
				}
			}
			// Lets the computer notice a dead connection from its own side.
			if order.Type == "ping" && me.sendControl(ctx, map[string]string{"type": "pong"}) != nil {
				return
			}
			continue
		}
		if len(message) < 5 {
			continue
		}
		if c := me.client(binary.BigEndian.Uint32(message)); c != nil {
			c.send(append([]byte(nil), message[4:]...))
		}
	}
}

// serveClient runs a phone's connection until it ends.
func (h *hub) serveClient(ctx context.Context, conn *websocket.Conn, username, id, login, address string) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer conn.CloseNow()
	me := &client{login: login, conn: conn, cancel: cancel, wake: make(chan struct{}, 1)}

	h.mu.Lock()
	a := h.accounts[username]
	var target *host
	if a != nil {
		target = a.hosts[id]
	}
	if target == nil || a.clients >= clientsPerAccount || !target.join(me) {
		h.mu.Unlock()
		conn.Close(closeHostGone, "computer not available")
		return
	}
	a.clients++
	h.mu.Unlock()
	defer func() {
		target.leave(me)
		h.mu.Lock()
		a.clients--
		h.tidy(username)
		h.mu.Unlock()
	}()

	if target.sendControl(ctx, map[string]any{"type": "open", "channel": me.channel, "address": address}) != nil {
		return
	}
	defer func() {
		// The connection's own context may be over; the computer still needs to know.
		closing, done := context.WithTimeout(context.Background(), writeTimeout)
		defer done()
		_ = target.sendControl(closing, map[string]any{"type": "close", "channel": me.channel})
	}()

	go keepAlive(ctx, cancel, conn, clientPing)
	go me.writeLoop(ctx)
	conn.SetReadLimit(maxFrame)
	buffer := make([]byte, 4, 4096)
	for {
		// The first four bytes hold the channel, so the frame goes out as it came in.
		kind, message, err := readFrame(ctx, conn, buffer[:4])
		if err != nil {
			return
		}
		buffer = message
		if kind != websocket.MessageBinary || len(message) < 5 {
			continue
		}
		binary.BigEndian.PutUint32(message, me.channel)
		if target.send(ctx, websocket.MessageBinary, message) != nil {
			return
		}
	}
}

func (t *host) join(c *client) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.clients == nil || len(t.clients) >= clientsPerHost {
		return false
	}
	t.next++
	c.channel = t.next
	t.clients[c.channel] = c
	return true
}

func (t *host) leave(c *client) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.clients, c.channel)
}

func (t *host) client(channel uint32) *client {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.clients[channel]
}

func (t *host) send(ctx context.Context, kind websocket.MessageType, message []byte) error {
	t.write.Lock()
	defer t.write.Unlock()
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	return t.conn.Write(ctx, kind, message)
}

func (t *host) sendControl(ctx context.Context, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return t.send(ctx, websocket.MessageText, data)
}

// send queues a frame for the phone. A phone that cannot keep up is cut off;
// it reconnects and asks for what it missed.
func (c *client) send(frame []byte) {
	c.mu.Lock()
	if c.bytes+len(frame) > clientBacklog {
		c.mu.Unlock()
		c.end(closeTooSlow, "too slow")
		return
	}
	c.waiting = append(c.waiting, frame)
	c.bytes += len(frame)
	c.mu.Unlock()
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// end closes the phone's connection after what is already queued.
func (c *client) end(code websocket.StatusCode, reason string) {
	c.mu.Lock()
	if c.code == 0 {
		c.code, c.reason = code, reason
	}
	if code == closeTooSlow {
		c.waiting, c.bytes = nil, 0
	}
	c.mu.Unlock()
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

func (c *client) writeLoop(ctx context.Context) {
	defer c.cancel()
	for {
		c.mu.Lock()
		frames, code, reason := c.waiting, c.code, c.reason
		c.waiting = nil
		c.mu.Unlock()
		for _, frame := range frames {
			writing, done := context.WithTimeout(ctx, writeTimeout)
			err := c.conn.Write(writing, websocket.MessageBinary, frame)
			done()
			if err != nil {
				return
			}
			c.mu.Lock()
			c.bytes = max(0, c.bytes-len(frame))
			c.mu.Unlock()
		}
		if code != 0 && len(frames) == 0 {
			c.conn.Close(code, reason)
			return
		}
		if len(frames) > 0 {
			continue
		}
		select {
		case <-c.wake:
		case <-ctx.Done():
			return
		}
	}
}

// endLogins closes every connection whose login is no longer valid.
func (h *hub) endLogins(valid func(digest string) bool) {
	var hosts []*host
	var clients []*client
	h.mu.Lock()
	for _, a := range h.accounts {
		for _, t := range a.hosts {
			hosts = append(hosts, t)
		}
	}
	h.mu.Unlock()
	for _, t := range hosts {
		t.mu.Lock()
		for _, c := range t.clients {
			clients = append(clients, c)
		}
		t.mu.Unlock()
	}
	checked := map[string]bool{}
	ok := func(digest string) bool {
		if _, done := checked[digest]; !done {
			checked[digest] = valid(digest)
		}
		return checked[digest]
	}
	for _, c := range clients {
		if !ok(c.login) {
			c.end(closeLoginEnded, "login ended")
		}
	}
	for _, t := range hosts {
		if !ok(t.login) {
			go t.conn.Close(closeLoginEnded, "login ended")
		}
	}
}

func readFrame(ctx context.Context, conn *websocket.Conn, buffer []byte) (websocket.MessageType, []byte, error) {
	kind, reader, err := conn.Reader(ctx)
	if err != nil {
		return 0, buffer, err
	}
	for {
		if len(buffer) == cap(buffer) {
			buffer = append(buffer, 0)[:len(buffer)]
		}
		n, err := reader.Read(buffer[len(buffer):cap(buffer)])
		buffer = buffer[:len(buffer)+n]
		if errors.Is(err, io.EOF) {
			return kind, buffer, nil
		}
		if err != nil {
			return 0, buffer, err
		}
	}
}

func keepAlive(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			waiting, done := context.WithTimeout(ctx, pingTimeout)
			err := conn.Ping(waiting)
			done()
			if err != nil {
				cancel()
				return
			}
		}
	}
}
