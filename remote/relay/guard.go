package main

import (
	"net/netip"
	"strings"
	"sync"
	"time"
)

// guard bans addresses that keep trying. Only failures are counted, and a
// valid login is let through even from a banned address, so normal use is
// never throttled, also not behind a mobile network's shared address.
//   - Failed logins: limit per address within a window, then a ban. Each repeat
//     ban is twice as long, up to a cap. A success does not reset the count:
//     owning one account must not buy unlimited guesses at another.
//   - Other rejected requests (bad token, unknown path) have a higher limit.
//   - An account name with too many failed logins is locked for new logins, so
//     many addresses cannot take turns on one account. Unknown names lock the
//     same way, which reveals nothing.
//
// State is in memory and bounded; a restart clears it.
type guard struct {
	now func() time.Time

	mu        sync.Mutex
	addresses map[string]*offender
	accounts  map[string]*offender
}

type offender struct {
	failures []time.Time
	rejected []time.Time
	strikes  int
	until    time.Time
	seen     time.Time
}

const (
	failureWindow    = 10 * time.Minute
	failuresPerIP    = 10
	rejectionsPerIP  = 60
	firstBan         = 15 * time.Minute
	longestBan       = 24 * time.Hour
	failuresPerName  = 20
	accountLock      = 15 * time.Minute
	strikeMemory     = 48 * time.Hour
	offenderCapacity = 4096
)

func newGuard(now func() time.Time) *guard {
	return &guard{now: now, addresses: map[string]*offender{}, accounts: map[string]*offender{}}
}

// banned returns how long an address still has to wait, or 0.
func (g *guard) banned(address string) time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.wait(g.addresses[address])
}

// locked returns how long new logins of an account still have to wait, or 0.
func (g *guard) locked(account string) time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.wait(g.accounts[account])
}

func (g *guard) wait(entry *offender) time.Duration {
	if entry == nil {
		return 0
	}
	return max(0, entry.until.Sub(g.now()))
}

func (g *guard) failLogin(address, account string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	entry := g.entry(g.addresses, address)
	entry.failures = append(recent(entry.failures, now), now)
	if len(entry.failures) >= failuresPerIP {
		g.ban(entry)
	}
	lock := g.entry(g.accounts, account)
	lock.failures = append(recent(lock.failures, now), now)
	if len(lock.failures) >= failuresPerName {
		lock.failures, lock.until = nil, now.Add(accountLock)
	}
}

func (g *guard) reject(address string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	entry := g.entry(g.addresses, address)
	entry.rejected = append(recent(entry.rejected, now), now)
	if len(entry.rejected) >= rejectionsPerIP {
		g.ban(entry)
	}
}

func (g *guard) ban(entry *offender) {
	length := firstBan << min(entry.strikes, 10)
	entry.strikes++
	entry.until = g.now().Add(min(length, longestBan))
	entry.failures, entry.rejected = nil, nil
}

func (g *guard) entry(entries map[string]*offender, key string) *offender {
	now := g.now()
	entry := entries[key]
	if entry == nil {
		if len(entries) >= offenderCapacity {
			g.makeRoom(entries)
		}
		entry = &offender{}
		entries[key] = entry
	} else if entry.strikes > 0 && now.Sub(entry.until) > strikeMemory {
		entry.strikes = 0
	}
	entry.seen = now
	return entry
}

// makeRoom drops what no longer matters, then the longest-unseen entry.
func (g *guard) makeRoom(entries map[string]*offender) {
	now := g.now()
	oldest, when := "", time.Time{}
	for key, entry := range entries {
		if now.After(entry.until) && now.Sub(entry.seen) > failureWindow {
			delete(entries, key)
			continue
		}
		if oldest == "" || entry.seen.Before(when) {
			oldest, when = key, entry.seen
		}
	}
	if len(entries) >= offenderCapacity {
		delete(entries, oldest)
	}
}

func recent(times []time.Time, now time.Time) []time.Time {
	kept := times[:0]
	for _, at := range times {
		if now.Sub(at) < failureWindow {
			kept = append(kept, at)
		}
	}
	return kept
}

// addressKey names the party behind an address: one IPv4 address, or an IPv6
// /64, which is what a single subscriber controls.
func addressKey(address string) string {
	ip, err := netip.ParseAddr(strings.TrimSpace(address))
	if err != nil {
		return "unknown"
	}
	ip = ip.Unmap().WithZone("")
	if ip.Is4() {
		return ip.String()
	}
	prefix, _ := ip.Prefix(64)
	return prefix.String()
}
