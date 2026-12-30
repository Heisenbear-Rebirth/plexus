package main

import (
	"context"
	"net"
	"net/netip"
	"sync"
	"time"
)

// proxyPeer recognises the reverse proxy by its host name. On a container
// network shared with other services, only the proxy may talk to the relay:
// anyone else could write any address into X-Forwarded-For and so escape bans.
type proxyPeer struct {
	name   string
	lookup func(ctx context.Context, name string) ([]string, error)
	now    func() time.Time

	mu        sync.Mutex
	addresses map[netip.Addr]bool
	asked     time.Time
}

const (
	proxyKnownFor = 10 * time.Second // The proxy gets a new address when it is recreated.
	proxyAskAgain = time.Second      // At most this often for an address that is not the proxy's.
)

func newProxyPeer(name string) *proxyPeer {
	return &proxyPeer{name: name, lookup: net.DefaultResolver.LookupHost, now: time.Now}
}

func (p *proxyPeer) is(remote string) bool {
	peer, err := netip.ParseAddrPort(remote)
	if err != nil {
		return false
	}
	address := peer.Addr().Unmap().WithZone("")
	p.mu.Lock()
	defer p.mu.Unlock()
	age := p.now().Sub(p.asked)
	if age >= proxyKnownFor || !p.addresses[address] && age >= proxyAskAgain {
		p.ask()
	}
	return p.addresses[address]
}

// ask looks the name up. If that fails, nobody is the proxy until it works again.
func (p *proxyPeer) ask() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	found, _ := p.lookup(ctx, p.name)
	p.addresses = map[netip.Addr]bool{}
	for _, text := range found {
		if address, err := netip.ParseAddr(text); err == nil {
			p.addresses[address.Unmap().WithZone("")] = true
		}
	}
	p.asked = p.now()
}
