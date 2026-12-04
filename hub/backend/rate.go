package main

import (
	"sync"
	"time"
)

type rateWindow struct {
	Start time.Time
	Count int
}
type rateLimiter struct {
	mu       sync.Mutex
	windows  map[string]rateWindow
	limit    int
	capacity int
	now      func() time.Time
}

func newRateLimiter(limit, capacity int) *rateLimiter {
	return &rateLimiter{windows: make(map[string]rateWindow), limit: limit, capacity: capacity, now: time.Now}
}

func (r *rateLimiter) allow(key string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	window, found := r.windows[key]
	if !found && len(r.windows) >= r.capacity {
		for k, v := range r.windows {
			if now.Sub(v.Start) >= time.Minute {
				delete(r.windows, k)
			}
		}
		if len(r.windows) >= r.capacity {
			return false
		}
	}
	if !found || now.Sub(window.Start) >= time.Minute {
		window = rateWindow{Start: now}
	}
	if window.Count >= r.limit {
		return false
	}
	window.Count++
	r.windows[key] = window
	return true
}
