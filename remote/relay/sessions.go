package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	sessionLifetime    = 30 * 24 * time.Hour
	sessionsPerAccount = 32
)

type sessionRecord struct {
	Username   string    `json:"username"`
	Credential string    `json:"credential"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

// sessionStore holds login tokens, as digests only: a copy of the file cannot
// be used to log in. Only the running relay writes it.
type sessionStore struct {
	file  string
	users *userStore
	now   func() time.Time

	mu      sync.Mutex
	records map[string]sessionRecord
}

func openSessions(directory string, users *userStore, now func() time.Time) (*sessionStore, error) {
	s := &sessionStore{file: filepath.Join(directory, "sessions.json"), users: users, now: now, records: map[string]sessionRecord{}}
	data, err := os.ReadFile(s.file)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var content struct {
		Sessions map[string]sessionRecord `json:"sessions"`
	}
	if err := json.Unmarshal(data, &content); err != nil {
		return nil, err
	}
	if content.Sessions != nil {
		s.records = content.Sessions
	}
	return s, nil
}

func (s *sessionStore) issue(username, credential string) (string, time.Time, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.prune()
	// The oldest logins of an account make room for a new one.
	for count := s.count(username); count >= sessionsPerAccount; count-- {
		oldest, when := "", time.Time{}
		for digest, record := range s.records {
			if record.Username == username && (oldest == "" || record.ExpiresAt.Before(when)) {
				oldest, when = digest, record.ExpiresAt
			}
		}
		delete(s.records, oldest)
	}
	token, expires := newToken(), s.now().Add(sessionLifetime).UTC()
	s.records[tokenDigest(token)] = sessionRecord{Username: username, Credential: credential, ExpiresAt: expires}
	return token, expires, s.save()
}

// valid returns the account a login belongs to, or "".
func (s *sessionStore) valid(digest string) string {
	s.mu.Lock()
	record, ok := s.records[digest]
	s.mu.Unlock()
	if !ok || !record.ExpiresAt.After(s.now()) {
		return ""
	}
	if user, exists := s.users.get(record.Username); !exists || user.Credential != record.Credential {
		return ""
	}
	return record.Username
}

// touch extends a login that is in use, so an active device never has to log in again.
func (s *sessionStore) touch(digest string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[digest]
	if !ok || record.ExpiresAt.Sub(s.now()) > sessionLifetime/2 {
		return
	}
	record.ExpiresAt = s.now().Add(sessionLifetime).UTC()
	s.records[digest] = record
	_ = s.save() // The login stays valid until its old date if this fails.
}

// renew keeps one login valid after the account's credential changed.
func (s *sessionStore) renew(digest, credential string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[digest]
	if !ok || record.Credential == credential {
		return nil
	}
	record.Credential = credential
	s.records[digest] = record
	s.prune()
	return s.save()
}

func (s *sessionStore) revoke(digest string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.records[digest]; !ok {
		return nil
	}
	delete(s.records, digest)
	return s.save()
}

func (s *sessionStore) count(username string) (count int) {
	for _, record := range s.records {
		if record.Username == username {
			count++
		}
	}
	return count
}

func (s *sessionStore) prune() {
	for digest, record := range s.records {
		user, exists := s.users.get(record.Username)
		if !record.ExpiresAt.After(s.now()) || !exists || user.Credential != record.Credential {
			delete(s.records, digest)
		}
	}
}

func (s *sessionStore) save() error { return writeJSON(s.file, map[string]any{"sessions": s.records}) }
