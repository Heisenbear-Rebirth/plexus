package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

var hostIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{22,64}$`)

type relay struct {
	users      *userStore
	sessions   *sessionStore
	guard      *guard
	hub        *hub
	work       *passwordWork
	decoy      string
	trustProxy bool
	proxy      *proxyPeer // when set, the only party that may connect

	mu       sync.Mutex
	inFlight map[string]int // logins being checked, by address
}

func newRelay(directory string, trustProxy bool, now func() time.Time) (*relay, error) {
	users, err := openUsers(directory)
	if err != nil {
		return nil, err
	}
	sessions, err := openSessions(directory, users, now)
	if err != nil {
		return nil, err
	}
	return &relay{users: users, sessions: sessions, guard: newGuard(now), hub: newHub(), work: newPasswordWork(32),
		decoy: hashPassword(newToken()), trustProxy: trustProxy, inFlight: map[string]int{}}, nil
}

func (r *relay) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	header := w.Header()
	header.Set("Cache-Control", "no-store")
	header.Set("X-Content-Type-Options", "nosniff")
	if r.proxy != nil && !r.proxy.is(request.RemoteAddr) {
		reply(w, http.StatusForbidden, map[string]string{"error": "只接受反向代理的连接。"})
		return
	}
	address := r.address(request)

	// A valid login passes even from a banned address: a phone may share its
	// mobile network's address with the one that was banned.
	digest, username := "", ""
	if token, ok := strings.CutPrefix(request.Header.Get("Authorization"), "Bearer "); ok && len(token) <= 128 {
		digest = tokenDigest(token)
		username = r.sessions.valid(digest)
	}
	if username == "" {
		if wait := r.guard.banned(address); wait > 0 {
			refuse(w, wait)
			return
		}
	}

	route := request.Method + " " + request.URL.Path
	if route == "POST /api/login" {
		r.login(w, request, address)
		return
	}
	if username == "" {
		r.guard.reject(address)
		if strings.HasPrefix(request.URL.Path, "/api/") {
			reply(w, http.StatusUnauthorized, map[string]string{"error": "需要登录。"})
		} else {
			reply(w, http.StatusNotFound, map[string]string{"error": "未找到。"})
		}
		return
	}
	switch route {
	case "POST /api/logout":
		if err := r.sessions.revoke(digest); err != nil {
			reply(w, http.StatusInternalServerError, map[string]string{"error": "服务器内部错误。"})
			return
		}
		r.endLogins()
		reply(w, http.StatusOK, map[string]bool{"ok": true})
	case "POST /api/password":
		r.changePassword(w, request, address, username, digest)
	case "GET /api/hosts":
		r.sessions.touch(digest)
		reply(w, http.StatusOK, map[string]any{"username": username, "hosts": r.hub.hosts(username)})
	case "GET /api/host", "GET /api/client":
		r.sessions.touch(digest)
		r.connect(w, request, username, digest, address, route == "GET /api/host")
	default:
		reply(w, http.StatusNotFound, map[string]string{"error": "未找到。"})
	}
}

func (r *relay) connect(w http.ResponseWriter, request *http.Request, username, digest, address string, asHost bool) {
	id := request.URL.Query().Get("id")
	if !hostIDPattern.MatchString(id) {
		reply(w, http.StatusBadRequest, map[string]string{"error": "电脑标识无效。"})
		return
	}
	allowed := r.hub.canJoin
	if asHost {
		allowed = r.hub.canHost
	}
	if err := allowed(username, id); err != nil {
		status := http.StatusNotFound
		if errors.Is(err, errTooMany) {
			status = http.StatusConflict
		}
		reply(w, status, map[string]string{"error": err.Error()})
		return
	}
	// The default origin check stays on: a web page can never open this connection.
	conn, err := websocket.Accept(w, request, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	// The connection outlives the request, so it must not use its context.
	if asHost {
		r.hub.serveHost(context.Background(), conn, username, id, digest)
	} else {
		r.hub.serveClient(context.Background(), conn, username, id, digest, address)
	}
}

func (r *relay) login(w http.ResponseWriter, request *http.Request, address string) {
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, request.Body, 2048))
	if err := decoder.Decode(&input); err != nil || input.Username == "" || input.Password == "" || len(input.Password) > passwordMax {
		r.guard.reject(address)
		reply(w, http.StatusBadRequest, map[string]string{"error": "请输入用户名和密码。"})
		return
	}
	name := strings.ToLower(strings.TrimSpace(input.Username))
	if !usernamePattern.MatchString(name) {
		name = "invalid name" // Cannot exist. Keeps made-up names from filling the lock table.
	}
	if !r.enter(address) {
		refuse(w, 2*time.Second)
		return
	}
	defer r.leave(address)

	valid, wait, credential := false, time.Duration(0), ""
	ctx, cancel := context.WithTimeout(request.Context(), 10*time.Second)
	defer cancel()
	err := r.work.do(ctx, func() {
		// Checked here, one login at a time, so parallel guesses are all counted.
		if wait = max(r.guard.banned(address), r.guard.locked(name)); wait > 0 {
			return
		}
		user, exists := r.users.get(name)
		stored := r.decoy // The same work for a name that does not exist.
		if exists {
			stored = user.Hash
		}
		if valid = verifyPassword(input.Password, stored) && exists; valid {
			credential = user.Credential
		} else {
			r.guard.failLogin(address, name)
		}
	})
	switch {
	case err != nil:
		w.Header().Set("Retry-After", "5")
		reply(w, http.StatusServiceUnavailable, map[string]string{"error": errBusy.Error()})
	case wait > 0:
		refuse(w, wait)
	case !valid:
		reply(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误。"})
	default:
		token, expires, err := r.sessions.issue(name, credential)
		if err != nil {
			reply(w, http.StatusInternalServerError, map[string]string{"error": "服务器内部错误。"})
			return
		}
		reply(w, http.StatusOK, map[string]any{"token": token, "username": name, "expiresAt": expires})
	}
}

// changePassword needs the login and the current password. A wrong current
// password counts like a failed login, so a stolen login cannot be used to guess.
func (r *relay) changePassword(w http.ResponseWriter, request *http.Request, address, username, digest string) {
	var input struct {
		Current       string `json:"current"`
		Next          string `json:"next"`
		SignOutOthers bool   `json:"signOutOthers"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, request.Body, 4096))
	if err := decoder.Decode(&input); err != nil || input.Current == "" || len(input.Current) > passwordMax {
		reply(w, http.StatusBadRequest, map[string]string{"error": "请输入当前密码和新密码。"})
		return
	}
	if err := checkNewPassword(input.Next); err != nil {
		reply(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if input.Next == input.Current {
		reply(w, http.StatusBadRequest, map[string]string{"error": "新密码和当前密码相同。"})
		return
	}
	if !r.enter(address) {
		refuse(w, 2*time.Second)
		return
	}
	defer r.leave(address)

	correct, wait, checked, hash := false, time.Duration(0), "", ""
	ctx, cancel := context.WithTimeout(request.Context(), 10*time.Second)
	defer cancel()
	err := r.work.do(ctx, func() {
		if wait = max(r.guard.banned(address), r.guard.locked(username)); wait > 0 {
			return
		}
		user, exists := r.users.get(username)
		if correct = exists && verifyPassword(input.Current, user.Hash); correct {
			checked, hash = user.Hash, hashPassword(input.Next)
		} else {
			r.guard.failLogin(address, username)
		}
	})
	switch {
	case err != nil:
		w.Header().Set("Retry-After", "5")
		reply(w, http.StatusServiceUnavailable, map[string]string{"error": errBusy.Error()})
		return
	case wait > 0:
		refuse(w, wait)
		return
	case !correct: // Not 401, which would say that the login itself is over.
		reply(w, http.StatusForbidden, map[string]string{"error": "当前密码不正确。"})
		return
	}
	credential, err := r.users.replacePassword(username, checked, hash, input.SignOutOthers)
	if errors.Is(err, errPasswordMoved) {
		reply(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	if err != nil {
		reply(w, http.StatusInternalServerError, map[string]string{"error": "服务器内部错误，密码没有改动。"})
		return
	}
	if r.sessions.renew(digest, credential) != nil {
		reply(w, http.StatusInternalServerError, map[string]string{"error": "密码已改，但登录没有保存成功，请用新密码重新登录。"})
		return
	}
	r.endLogins()
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}

// enter allows two logins at a time from one address, so a single address
// cannot fill the line for everyone.
func (r *relay) enter(address string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.inFlight[address] >= 2 {
		return false
	}
	r.inFlight[address]++
	return true
}

func (r *relay) leave(address string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.inFlight[address]--; r.inFlight[address] <= 0 {
		delete(r.inFlight, address)
	}
}

func (r *relay) endLogins() {
	r.hub.endLogins(func(digest string) bool { return r.sessions.valid(digest) != "" })
}

// watchLogins ends open connections soon after an account is changed or removed.
func (r *relay) watchLogins(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			r.endLogins()
		}
	}
}

// address is the party a request counts against. Behind the proxy, the last
// X-Forwarded-For entry is the one the proxy itself added.
func (r *relay) address(request *http.Request) string {
	if r.trustProxy {
		entries := strings.Split(strings.Join(request.Header.Values("X-Forwarded-For"), ","), ",")
		return addressKey(entries[len(entries)-1])
	}
	remote := request.RemoteAddr
	if index := strings.LastIndex(remote, ":"); index >= 0 {
		remote = strings.Trim(remote[:index], "[]")
	}
	return addressKey(remote)
}

func refuse(w http.ResponseWriter, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(int((wait+time.Second-1)/time.Second)))
	reply(w, http.StatusTooManyRequests, map[string]string{"error": "尝试次数过多，请稍后再试。"})
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
