package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2id with 7 MiB and 5 passes: OWASP's lowest-memory equivalent setting.
// The parameters are written into every record, so raising them later does not
// invalidate existing passwords.
const (
	argonMemory  = 7 * 1024 // KiB
	argonTime    = 5
	argonThreads = 1
	keyLength    = 32
)

var errBusy = errors.New("服务器正忙，请稍后再试。")

// passwordWork lets one password check run at a time. It bounds the memory a
// burst of logins can use; everyone else waits in line or is told to retry.
type passwordWork struct {
	slot  chan struct{}
	queue chan struct{}
}

func newPasswordWork(waiting int) *passwordWork {
	return &passwordWork{slot: make(chan struct{}, 1), queue: make(chan struct{}, waiting+1)}
}

func (w *passwordWork) do(ctx context.Context, work func()) error {
	select {
	case w.queue <- struct{}{}:
	default:
		return errBusy
	}
	defer func() { <-w.queue }()
	select {
	case w.slot <- struct{}{}:
	case <-ctx.Done():
		return errBusy
	}
	defer func() { <-w.slot }()
	work()
	if len(w.queue) == 1 {
		debug.FreeOSMemory() // Nobody is waiting: give the working memory back.
	}
	return nil
}

func hashPassword(password string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonThreads, keyLength)
	return fmt.Sprintf("argon2id$%d$%d$%d$%s$%s", argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key))
}

// verifyPassword returns false for any malformed record.
func verifyPassword(password, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "argon2id" {
		return false
	}
	var memory, passes uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[1]+" "+parts[2]+" "+parts[3], "%d %d %d", &memory, &passes, &threads); err != nil {
		return false
	}
	if memory < 8 || memory > 256*1024 || passes < 1 || passes > 32 || threads < 1 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(want) < 16 {
		return false
	}
	got := argon2.IDKey([]byte(password), salt, passes, memory, threads, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

func newToken() string {
	raw := make([]byte, 32)
	rand.Read(raw)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func tokenDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
