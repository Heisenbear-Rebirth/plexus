package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	passwordMin = 8
	passwordMax = 256
)

var usernamePattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{2,31}$`)

type userRecord struct {
	Hash string `json:"hash"`
	// Credential changes with the password. A login remembers the value it was
	// made with, so changing it here ends every login of the account.
	Credential string    `json:"credential"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// userStore holds the accounts. The command line writes the file too; the
// running relay notices the change and reads it again.
type userStore struct {
	file string

	mu      sync.Mutex
	users   map[string]userRecord
	stamp   string
	checked time.Time
}

func openUsers(directory string) (*userStore, error) {
	s := &userStore{file: filepath.Join(directory, "users.json")}
	return s, s.reload(true)
}

// reload reads the file if it changed. Without force it looks at most once a second.
func (s *userStore) reload(force bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !force && time.Since(s.checked) < time.Second {
		return nil
	}
	s.checked = time.Now()
	info, err := os.Stat(s.file)
	if errors.Is(err, fs.ErrNotExist) {
		s.users, s.stamp = map[string]userRecord{}, ""
		return nil
	}
	if err != nil {
		return err
	}
	stamp := fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size())
	if stamp == s.stamp && s.users != nil {
		return nil
	}
	data, err := os.ReadFile(s.file)
	if err != nil {
		return err
	}
	var content struct {
		Users map[string]userRecord `json:"users"`
	}
	if err := json.Unmarshal(data, &content); err != nil {
		return fmt.Errorf("用户文件无法读取：%w", err)
	}
	if content.Users == nil {
		content.Users = map[string]userRecord{}
	}
	s.users, s.stamp = content.Users, stamp
	return nil
}

func (s *userStore) get(name string) (userRecord, bool) {
	// A file that cannot be read keeps the last known accounts.
	_ = s.reload(false)
	s.mu.Lock()
	defer s.mu.Unlock()
	user, ok := s.users[name]
	return user, ok
}

func (s *userStore) names() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.users))
	for name := range s.users {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func (s *userStore) change(edit func(map[string]userRecord) error) error {
	if err := s.reload(true); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := edit(s.users); err != nil {
		return err
	}
	if err := writeJSON(s.file, map[string]any{"users": s.users}); err != nil {
		s.users = nil // Not saved, so not true: read the file again.
		return err
	}
	return nil
}

func (s *userStore) add(name, password string) error {
	if !usernamePattern.MatchString(name) {
		return errors.New("用户名只能用小写字母、数字、下划线和连字符，3 到 32 位，且以字母开头。")
	}
	if err := checkNewPassword(password); err != nil {
		return err
	}
	return s.change(func(users map[string]userRecord) error {
		if _, exists := users[name]; exists {
			return errors.New("该用户已存在。")
		}
		now := time.Now().UTC()
		users[name] = userRecord{Hash: hashPassword(password), Credential: newToken(), CreatedAt: now, UpdatedAt: now}
		return nil
	})
}

func (s *userStore) setPassword(name, password string) error {
	if err := checkNewPassword(password); err != nil {
		return err
	}
	return s.edit(name, func(user *userRecord) { user.Hash, user.Credential = hashPassword(password), newToken() })
}

// replacePassword is setPassword for the account's owner, who proved the
// current password against `checked`. It returns the credential that logins of
// the account need from now on; it changes only if they are to end.
func (s *userStore) replacePassword(name, checked, hash string, endLogins bool) (credential string, err error) {
	err = s.change(func(users map[string]userRecord) error {
		user, exists := users[name]
		if !exists || user.Hash != checked {
			return errPasswordMoved
		}
		if user.Hash = hash; endLogins {
			user.Credential = newToken()
		}
		user.UpdatedAt = time.Now().UTC()
		users[name], credential = user, user.Credential
		return nil
	})
	return credential, err
}

var errPasswordMoved = errors.New("密码刚刚在别处改过，请重新登录。")

// endLogins keeps the password and ends every login of the account.
func (s *userStore) endLogins(name string) error {
	return s.edit(name, func(user *userRecord) { user.Credential = newToken() })
}

func (s *userStore) edit(name string, apply func(*userRecord)) error {
	return s.change(func(users map[string]userRecord) error {
		user, exists := users[name]
		if !exists {
			return errors.New("没有这个用户。")
		}
		apply(&user)
		user.UpdatedAt = time.Now().UTC()
		users[name] = user
		return nil
	})
}

func (s *userStore) remove(name string) error {
	return s.change(func(users map[string]userRecord) error {
		if _, exists := users[name]; !exists {
			return errors.New("没有这个用户。")
		}
		delete(users, name)
		return nil
	})
}

func checkNewPassword(password string) error {
	if utf8.RuneCountInString(password) < passwordMin {
		return fmt.Errorf("密码至少 %d 位。", passwordMin)
	}
	if len(password) > passwordMax {
		return fmt.Errorf("密码太长，最多 %d 字节。", passwordMax)
	}
	return nil
}

// writeJSON replaces a file in one step, readable only by its owner.
func writeJSON(file string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	// Named per process: the command line may write at the same moment.
	temporary := fmt.Sprintf("%s.%d.tmp", file, os.Getpid())
	if err := os.WriteFile(temporary, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, file)
}
