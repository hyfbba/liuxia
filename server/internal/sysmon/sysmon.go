package sysmon

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"runtime"
	"strings"
	"sync"
	"time"
)

// HostMetrics captures real OS-level CPU, memory, disk, and uptime telemetry (0 disk writes).
type HostMetrics struct {
	OS              string  `json:"os"`
	Arch            string  `json:"arch"`
	CPUCores        int     `json:"cpuCores"`
	CPUPercent      float64 `json:"cpuPercent"`
	Load1           float64 `json:"load1"`
	Load5           float64 `json:"load5"`
	Load15          float64 `json:"load15"`
	MemTotalBytes   uint64  `json:"memTotalBytes"`
	MemUsedBytes    uint64  `json:"memUsedBytes"`
	MemAvailBytes   uint64  `json:"memAvailBytes"`
	MemUsedPercent  float64 `json:"memUsedPercent"`
	DiskTotalBytes  uint64  `json:"diskTotalBytes"`
	DiskUsedBytes   uint64  `json:"diskUsedBytes"`
	DiskAvailBytes  uint64  `json:"diskAvailBytes"`
	DiskUsedPercent float64 `json:"diskUsedPercent"`
	HostUptimeSec   int64   `json:"hostUptimeSec"`
	Supported       bool    `json:"supported"`
}

// SSLCertInfo describes the live HTTPS TLS certificate expiration status for the public domain.
type SSLCertInfo struct {
	Domain        string `json:"domain"`
	Issuer        string `json:"issuer"`
	NotAfter      string `json:"notAfter"`
	DaysRemaining int    `json:"daysRemaining"`
	Status        string `json:"status"` // ok | warn | critical | unknown
	Error         string `json:"error,omitempty"`
	CheckedAt     string `json:"checkedAt"`
}

type Monitor struct {
	dataDir   string
	tlsDomain string

	cpuMu        sync.Mutex
	prevTotalCPU uint64
	prevIdleCPU  uint64
	lastCPUPct   float64

	sslMu       sync.Mutex
	cachedSSL   SSLCertInfo
	cachedSSLAt time.Time
}

func NewMonitor(dataDir, tlsDomain string) *Monitor {
	d := strings.TrimSpace(tlsDomain)
	if d == "" {
		d = "bbaai.top"
	}
	m := &Monitor{
		dataDir:   dataDir,
		tlsDomain: d,
	}
	// Prime CPU baseline once at startup so the first dashboard read computes a real delta.
	_, _ = m.sampleCPUPercent()
	return m
}

func (m *Monitor) CollectHost() HostMetrics {
	if m == nil {
		return HostMetrics{OS: runtime.GOOS, Arch: runtime.GOARCH, CPUCores: runtime.NumCPU()}
	}
	return m.collectHostOS()
}

// CheckSSL inspects the live HTTPS certificate served for tlsDomain (cached 6 hours unless force=true).
// Probes local 127.0.0.1:443 with SNI first to avoid external roundtrips, then falls back to tlsDomain:443.
func (m *Monitor) CheckSSL(ctx context.Context, force bool) SSLCertInfo {
	if m == nil || strings.TrimSpace(m.tlsDomain) == "" {
		return SSLCertInfo{Status: "unknown", DaysRemaining: -1, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	}
	m.sslMu.Lock()
	if !force && !m.cachedSSLAt.IsZero() && time.Since(m.cachedSSLAt) < 6*time.Hour && m.cachedSSL.Status != "unknown" {
		out := m.cachedSSL
		m.sslMu.Unlock()
		return out
	}
	m.sslMu.Unlock()

	info := probeTLSCert(ctx, m.tlsDomain)
	m.sslMu.Lock()
	m.cachedSSL = info
	m.cachedSSLAt = time.Now()
	m.sslMu.Unlock()
	return info
}

func probeTLSCert(ctx context.Context, domain string) SSLCertInfo {
	now := time.Now().UTC()
	out := SSLCertInfo{
		Domain:        domain,
		DaysRemaining: -1,
		Status:        "unknown",
		CheckedAt:     now.Format(time.RFC3339),
	}

	targets := []string{"127.0.0.1:443", net.JoinHostPort(domain, "443")}
	var lastErr error
	for _, addr := range targets {
		dialCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		dialer := &tls.Dialer{
			NetDialer: &net.Dialer{Timeout: 3 * time.Second},
			Config: &tls.Config{
				ServerName:         domain,
				InsecureSkipVerify: true, // We inspect the presented leaf cert dates directly (even if expired)
			},
		}
		conn, err := dialer.DialContext(dialCtx, "tcp", addr)
		cancel()
		if err != nil {
			lastErr = err
			continue
		}
		tlsConn := conn.(*tls.Conn)
		state := tlsConn.ConnectionState()
		_ = tlsConn.Close()
		if len(state.PeerCertificates) == 0 {
			lastErr = fmt.Errorf("未返回 TLS 证书")
			continue
		}
		leaf := state.PeerCertificates[0]
		days := int(leaf.NotAfter.Sub(now).Hours() / 24)
		issuer := strings.TrimSpace(leaf.Issuer.CommonName)
		if issuer == "" && len(leaf.Issuer.Organization) > 0 {
			issuer = strings.TrimSpace(leaf.Issuer.Organization[0])
		}
		status := "ok"
		if days <= 7 {
			status = "critical"
		} else if days <= 14 {
			status = "warn"
		}
		out.Issuer = issuer
		out.NotAfter = leaf.NotAfter.UTC().Format(time.RFC3339)
		out.DaysRemaining = days
		out.Status = status
		out.Error = ""
		return out
	}
	if lastErr != nil {
		out.Error = lastErr.Error()
	}
	return out
}

func round2(v float64) float64 {
	if v < 0 {
		return 0
	}
	return float64(int64(v*100+0.5)) / 100
}
