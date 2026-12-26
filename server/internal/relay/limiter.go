package relay

import (
	"sync"
	"time"
)

// byteLimiter enforces a smoothed per-session bytes/sec cap in memory without blocking forever on cancel.
type byteLimiter struct {
	mu           sync.Mutex
	ratePerSec   int64
	burst        int64
	tokens       float64
	lastRefillAt time.Time
}

func newByteLimiter(bytesPerSec int64) *byteLimiter {
	if bytesPerSec < 64*1024 {
		bytesPerSec = 64 * 1024
	}
	burst := bytesPerSec
	if burst < maxRelayFrameBytes {
		burst = maxRelayFrameBytes
	}
	return &byteLimiter{
		ratePerSec:   bytesPerSec,
		burst:        burst,
		tokens:       float64(burst),
		lastRefillAt: time.Now(),
	}
}

func (l *byteLimiter) setRate(bytesPerSec int64) {
	if bytesPerSec < 64*1024 {
		bytesPerSec = 64 * 1024
	}
	burst := bytesPerSec
	if burst < maxRelayFrameBytes {
		burst = maxRelayFrameBytes
	}
	l.mu.Lock()
	l.ratePerSec = bytesPerSec
	l.burst = burst
	if l.tokens > float64(burst) {
		l.tokens = float64(burst)
	}
	l.mu.Unlock()
}

func (l *byteLimiter) wait(n int, done <-chan struct{}) bool {
	if n <= 0 {
		return true
	}
	for {
		l.mu.Lock()
		now := time.Now()
		elapsed := now.Sub(l.lastRefillAt).Seconds()
		l.lastRefillAt = now
		l.tokens += elapsed * float64(l.ratePerSec)
		if l.tokens > float64(l.burst) {
			l.tokens = float64(l.burst)
		}
		need := float64(n)
		if need > float64(l.burst) {
			need = float64(l.burst)
		}
		if l.tokens >= need {
			l.tokens -= float64(n)
			l.mu.Unlock()
			return true
		}
		deficit := need - l.tokens
		sleepDur := time.Duration((deficit / float64(l.ratePerSec)) * float64(time.Second))
		if sleepDur < time.Millisecond {
			sleepDur = time.Millisecond
		}
		l.mu.Unlock()

		timer := time.NewTimer(sleepDur)
		select {
		case <-done:
			timer.Stop()
			return false
		case <-timer.C:
		}
	}
}
