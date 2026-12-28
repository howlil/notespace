package aicli

import (
	"context"
	"sync"
	"time"

	"github.com/howlil/notespace/apps/server/internal/domain"
)

const warmSessionIdleTTL = 12 * time.Minute

type pooledACPEntry struct {
	mu       sync.Mutex
	client   *acpClient
	lastUsed time.Time
}

// acpSessionPool manages warm standby ACP sessions (at most one per provider)
// with idle TTL eviction and clean Win32 Job Object teardown on server shutdown.
type acpSessionPool struct {
	mu      sync.Mutex
	entries map[domain.CLIProviderID]*pooledACPEntry
	closed  bool
	ctx     context.Context
	cancel  context.CancelFunc
	stopCh  chan struct{}
	once    sync.Once
}

func newACPSessionPool() *acpSessionPool {
	ctx, cancel := context.WithCancel(context.Background())
	p := &acpSessionPool{
		entries: make(map[domain.CLIProviderID]*pooledACPEntry),
		ctx:     ctx,
		cancel:  cancel,
		stopCh:  make(chan struct{}),
	}
	go p.reapLoop()
	return p
}

func (p *acpSessionPool) entryFor(id domain.CLIProviderID) *pooledACPEntry {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	e, ok := p.entries[id]
	if !ok {
		e = &pooledACPEntry{}
		p.entries[id] = e
	}
	return e
}

func (p *acpSessionPool) acquire(
	ctx context.Context,
	id domain.CLIProviderID,
	displayName string,
	binPath string,
	spec acpSpec,
	env []string,
) (*pooledACPEntry, *acpClient, error) {
	entry := p.entryFor(id)
	if entry == nil {
		return nil, nil, context.Canceled
	}
	entry.mu.Lock()
	if entry.client != nil && !entry.client.isClosed() && entry.client.binPath == binPath {
		entry.lastUsed = time.Now()
		return entry, entry.client, nil
	}
	if entry.client != nil {
		entry.client.Close()
		entry.client = nil
	}
	client, err := launchACPClient(ctx, id, displayName, binPath, spec, env)
	if err != nil {
		entry.mu.Unlock()
		return nil, nil, err
	}
	entry.client = client
	entry.lastUsed = time.Now()
	return entry, client, nil
}

func (p *acpSessionPool) release(entry *pooledACPEntry, keepAlive bool) {
	if entry == nil {
		return
	}
	if !keepAlive && entry.client != nil {
		entry.client.Close()
		entry.client = nil
	} else if entry.client != nil {
		entry.lastUsed = time.Now()
	}
	entry.mu.Unlock()
}

// releaseAndRotate returns a completed ACP session to the pool and pre-rotates a fresh
// empty session/new asynchronously while holding entry.mu so the next user turn starts
// cleanly with 0ms rotation overhead and zero double-history token bloat.
func (p *acpSessionPool) releaseAndRotate(entry *pooledACPEntry, keepAlive bool, lastModel, lastEffort string) {
	if entry == nil {
		return
	}
	if !keepAlive || entry.client == nil || !entry.client.sessionDirty {
		p.release(entry, keepAlive)
		return
	}
	go func() {
		defer entry.mu.Unlock()
		if entry.client == nil || entry.client.isClosed() || p.ctx.Err() != nil {
			if entry.client != nil {
				entry.client.Close()
				entry.client = nil
			}
			return
		}
		rotCtx, cancel := context.WithTimeout(p.ctx, acpRotateTimeout)
		err := entry.client.rotateSession(rotCtx, lastModel, lastEffort)
		cancel()
		if err != nil {
			entry.client.Close()
			entry.client = nil
			return
		}
		entry.lastUsed = time.Now()
	}()
}

func (p *acpSessionPool) evictAll() {
	p.mu.Lock()
	entries := make([]*pooledACPEntry, 0, len(p.entries))
	for _, e := range p.entries {
		entries = append(entries, e)
	}
	p.mu.Unlock()

	for _, e := range entries {
		e.mu.Lock()
		if e.client != nil {
			e.client.Close()
			e.client = nil
		}
		e.mu.Unlock()
	}
}

func (p *acpSessionPool) Close() {
	p.once.Do(func() {
		p.mu.Lock()
		p.closed = true
		p.cancel()
		close(p.stopCh)
		p.mu.Unlock()
		p.evictAll()
	})
}

func (p *acpSessionPool) reapLoop() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-p.stopCh:
			return
		case now := <-ticker.C:
			p.mu.Lock()
			entries := make([]*pooledACPEntry, 0, len(p.entries))
			for _, e := range p.entries {
				entries = append(entries, e)
			}
			p.mu.Unlock()

			for _, e := range entries {
				if e.mu.TryLock() {
					if e.client != nil && now.Sub(e.lastUsed) > warmSessionIdleTTL {
						e.client.Close()
						e.client = nil
					}
					e.mu.Unlock()
				}
			}
		}
	}
}
