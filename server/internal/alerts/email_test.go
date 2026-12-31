package alerts

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"math/big"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/liuxia/server/internal/store"
	"github.com/liuxia/server/internal/sysmon"
)

type capturedSMTP struct {
	mu       sync.Mutex
	authUsed string
	mailFrom string
	rcptTo   []string
	data     string
}

func startMockSMTPS(t *testing.T, authMode string) (host string, port int, cap *capturedSMTP, clientTLS *tls.Config) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gen key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	cert := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}})
	if err != nil {
		t.Fatalf("tls listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	cap = &capturedSMTP{}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go handleMockSMTPConn(conn, authMode, cap)
		}
	}()

	tcpAddr := ln.Addr().(*net.TCPAddr)
	return "127.0.0.1", tcpAddr.Port, cap, &tls.Config{InsecureSkipVerify: true}
}

func handleMockSMTPConn(conn net.Conn, authMode string, cap *capturedSMTP) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	writeLine := func(s string) { _, _ = conn.Write([]byte(s + "\r\n")) }
	writeLine("220 mock.smtp ESMTP Ready")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		upper := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(upper, "EHLO"):
			writeLine("250-mock.smtp")
			writeLine("250 AUTH " + authMode)
		case strings.HasPrefix(upper, "AUTH LOGIN"):
			cap.mu.Lock()
			cap.authUsed = "LOGIN"
			cap.mu.Unlock()
			writeLine("334 " + base64.StdEncoding.EncodeToString([]byte("Username:")))
			_, _ = r.ReadString('\n')
			writeLine("334 " + base64.StdEncoding.EncodeToString([]byte("Password:")))
			_, _ = r.ReadString('\n')
			writeLine("235 Authentication successful")
		case strings.HasPrefix(upper, "AUTH PLAIN"):
			cap.mu.Lock()
			cap.authUsed = "PLAIN"
			cap.mu.Unlock()
			writeLine("235 Authentication successful")
		case strings.HasPrefix(upper, "MAIL FROM:"):
			cap.mu.Lock()
			cap.mailFrom = strings.TrimSpace(line[len("MAIL FROM:"):])
			cap.mu.Unlock()
			writeLine("250 OK")
		case strings.HasPrefix(upper, "RCPT TO:"):
			cap.mu.Lock()
			cap.rcptTo = append(cap.rcptTo, strings.TrimSpace(line[len("RCPT TO:"):]))
			cap.mu.Unlock()
			writeLine("250 OK")
		case upper == "DATA":
			writeLine("354 End data with <CR><LF>.<CR><LF>")
			var body strings.Builder
			for {
				dl, derr := r.ReadString('\n')
				if derr != nil {
					return
				}
				if dl == ".\r\n" || dl == ".\n" {
					break
				}
				body.WriteString(dl)
			}
			cap.mu.Lock()
			cap.data = body.String()
			cap.mu.Unlock()
			writeLine("250 Queued")
		case upper == "QUIT":
			writeLine("221 Bye")
			return
		default:
			writeLine("250 OK")
		}
	}
}

func TestEmailConfigMaskingValidationAndSMTPSDelivery(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "alerts.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	_, _ = db.SQL().Exec(`PRAGMA journal_mode=DELETE;`)
	t.Cleanup(func() { _ = db.Close() })

	svc := NewService(db)
	ctx := context.Background()

	// 1. Rejects SSRF loopback host and port 25 in production mode
	if _, err := svc.UpdateEmailConfig(ctx, EmailUpdateInput{
		EmailEnabled: true,
		SMTPProvider: "custom",
		SMTPHost:     "127.0.0.1",
		SMTPPort:     465,
		SMTPSecurity: "ssl",
		SMTPUsername: "ops@163.com",
		SMTPPassword: "secret-auth-code",
		EmailTo:      "ops@163.com",
	}); err == nil {
		t.Fatalf("expected loopback SMTP host to be rejected")
	}
	if _, err := svc.UpdateEmailConfig(ctx, EmailUpdateInput{
		EmailEnabled: true,
		SMTPProvider: "163",
		SMTPHost:     "smtp.163.com",
		SMTPPort:     25,
		SMTPUsername: "ops@163.com",
		SMTPPassword: "secret-auth-code",
		EmailTo:      "ops@163.com",
	}); err == nil {
		t.Fatalf("expected port 25 to be rejected on cloud hosts")
	}

	// 2. Start mock TLS SMTPS server supporting LOGIN only (like 163/Outlook fallback)
	host, port, capSMTP, tlsCfg := startMockSMTPS(t, "LOGIN")
	svc.allowLoopbackSMTP = true
	svc.testTLSConfig = tlsCfg

	saved, err := svc.UpdateEmailConfig(ctx, EmailUpdateInput{
		EmailEnabled:       true,
		SMTPProvider:       "custom",
		SMTPHost:           host,
		SMTPPort:           port,
		SMTPSecurity:       "ssl",
		SMTPUsername:       "sender@163.com",
		SMTPPassword:       "AUTH16CHARSECRET",
		EmailFrom:          "sender@163.com",
		EmailTo:            "admin@163.com, ops@qq.com",
		NotifyAdminLogin:   true,
		NotifyHostWarn:     true,
		DailyReportEnabled: true,
		DailyReportHour:    21,
	})
	if err != nil {
		t.Fatalf("UpdateEmailConfig failed: %v", err)
	}
	if saved.SMTPPassword != "" || !saved.SMTPPasswordSet {
		t.Fatalf("expected masked password on response, got password=%q set=%v", saved.SMTPPassword, saved.SMTPPasswordSet)
	}

	// 3. Updating daily report hour with blank password preserves existing stored password
	saved2, err := svc.UpdateEmailConfig(ctx, EmailUpdateInput{
		EmailEnabled:       true,
		SMTPProvider:       "custom",
		SMTPHost:           host,
		SMTPPort:           port,
		SMTPSecurity:       "ssl",
		SMTPUsername:       "sender@163.com",
		SMTPPassword:       "",
		EmailFrom:          "sender@163.com",
		EmailTo:            "admin@163.com",
		NotifyAdminLogin:   true,
		NotifyHostWarn:     true,
		DailyReportEnabled: true,
		DailyReportHour:    9,
	})
	if err != nil {
		t.Fatalf("UpdateEmailConfig preserve password failed: %v", err)
	}
	if !saved2.SMTPPasswordSet || saved2.DailyReportHour != 9 {
		t.Fatalf("expected preserved password & hour=9, got %+v", saved2)
	}

	// 4. Send test email via SMTPS + AUTH LOGIN
	if err := svc.SendEmailTest(ctx); err != nil {
		t.Fatalf("SendEmailTest failed: %v", err)
	}
	capSMTP.mu.Lock()
	authUsed := capSMTP.authUsed
	mailFrom := capSMTP.mailFrom
	rcpts := append([]string(nil), capSMTP.rcptTo...)
	body := capSMTP.data
	capSMTP.mu.Unlock()
	if authUsed != "LOGIN" {
		t.Fatalf("expected LOGIN auth fallback, got %q", authUsed)
	}
	if !strings.Contains(mailFrom, "sender@163.com") || len(rcpts) != 1 || !strings.Contains(rcpts[0], "admin@163.com") {
		t.Fatalf("unexpected envelope: from=%q rcpts=%v", mailFrom, rcpts)
	}
	if !strings.Contains(body, "MIME-Version: 1.0") || !strings.Contains(body, "multipart/alternative") {
		t.Fatalf("expected valid multipart MIME email, got:\n%s", body)
	}

	// 5. Send full status report email
	err = svc.SendStatusReport(ctx, StatusReportSnapshot{
		GeneratedAt:     time.Now(),
		UptimeSec:       86400 + 3600,
		HealthScore:     98,
		StoredUserBytes: 0,
		HeapMB:          24.5,
		Goroutines:      42,
		DBBytes:         512 * 1024,
		Host: sysmon.HostMetrics{
			CPUCores:        2,
			CPUPercent:      12.3,
			MemTotalBytes:   2 * 1024 * 1024 * 1024,
			MemUsedBytes:    768 * 1024 * 1024,
			MemUsedPercent:  37.5,
			DiskTotalBytes:  40 * 1024 * 1024 * 1024,
			DiskUsedBytes:   10 * 1024 * 1024 * 1024,
			DiskAvailBytes:  30 * 1024 * 1024 * 1024,
			DiskUsedPercent: 25.0,
			Supported:       true,
		},
		SSLCert: sysmon.SSLCertInfo{
			Domain:        "bbaai.top",
			Issuer:        "Let's Encrypt",
			DaysRemaining: 65,
			Status:        "ok",
		},
		TodayVisitors:  12,
		TotalVisitors:  150,
		TodayDownloads: 3,
		TotalDownloads: 72,
		OnlineTotal:    2,
		OnlineAndroid:  1,
		OnlineWeb:      1,
	}, "daily_report")
	if err != nil {
		t.Fatalf("SendStatusReport failed: %v", err)
	}

	// 6. Verify lastEmailStatus and alert_history channel='email'
	after, err := svc.GetConfig(ctx)
	if err != nil {
		t.Fatalf("GetConfig: %v", err)
	}
	if after.LastEmailStatus != "ok" || after.LastEmailAt == "" {
		t.Fatalf("expected LastEmailStatus=ok, got %+v", after)
	}
	hist, err := svc.ListHistory(ctx, 10)
	if err != nil {
		t.Fatalf("ListHistory: %v", err)
	}
	if len(hist) < 2 || hist[0].Channel != "email" || hist[0].Status != "sent" {
		t.Fatalf("expected email history entries, got %+v", hist)
	}

	// 7. Test single delete, batch delete, and channel clear on alert_history
	svc.recordHistory("webhook", "test", "机器人记录", "内容", "sent", "")
	histAll, _ := svc.ListHistory(ctx, 20)
	if len(histAll) != 3 {
		t.Fatalf("expected 3 history records before deletion, got %d", len(histAll))
	}
	okDel, err := svc.DeleteHistoryItem(ctx, hist[0].ID)
	if err != nil || !okDel {
		t.Fatalf("DeleteHistoryItem failed: ok=%v err=%v", okDel, err)
	}
	if okAgain, _ := svc.DeleteHistoryItem(ctx, hist[0].ID); okAgain {
		t.Fatalf("expected deleting already-removed ID to return false")
	}
	delEmail, err := svc.DeleteHistoryBatch(ctx, nil, "email")
	if err != nil || delEmail != 1 {
		t.Fatalf("expected channel=email clear to remove 1 remaining email record, got deleted=%d err=%v", delEmail, err)
	}
	rem, _ := svc.ListHistory(ctx, 20)
	if len(rem) != 1 || rem[0].Channel != "webhook" {
		t.Fatalf("expected only webhook record to remain after email clear, got %+v", rem)
	}
	delAll, err := svc.DeleteHistoryBatch(ctx, nil, "all")
	if err != nil || delAll != 1 {
		t.Fatalf("expected clear all to delete remaining 1 record, got deleted=%d err=%v", delAll, err)
	}
}
