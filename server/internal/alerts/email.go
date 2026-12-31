package alerts

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"

	"github.com/liuxia/server/internal/sysmon"
)

type StatusReportSnapshot struct {
	GeneratedAt         time.Time          `json:"generatedAt"`
	UptimeSec           int64              `json:"uptimeSec"`
	HealthScore         int                `json:"healthScore"`
	StoredUserBytes     int64              `json:"storedUserBytes"`
	HeapMB              float64            `json:"heapMB"`
	Goroutines          int                `json:"goroutines"`
	DBBytes             int64              `json:"dbBytes"`
	Host                sysmon.HostMetrics `json:"host"`
	SSLCert             sysmon.SSLCertInfo `json:"sslCert"`
	TotalVisitors       int64              `json:"totalVisitors"`
	TodayVisitors       int64              `json:"todayVisitors"`
	TotalDownloads      int64              `json:"totalDownloads"`
	TodayDownloads      int64              `json:"todayDownloads"`
	OnlineTotal         int                `json:"onlineTotal"`
	OnlineAndroid       int                `json:"onlineAndroid"`
	OnlineWeb           int                `json:"onlineWeb"`
	OpenCrashes         int64              `json:"openCrashes"`
	FatalCrashes        int64              `json:"fatalCrashes"`
	OpenFeedback        int64              `json:"openFeedback"`
	BlockedIPCount      int                `json:"blockedIpCount"`
	RelayEnabled        bool               `json:"relayEnabled"`
	RelayActiveSessions int                `json:"relayActiveSessions"`
	RelayTotalBytes     int64              `json:"relayTotalBytes"`
}

type smtpPreset struct {
	host     string
	port     int
	security string
}

var smtpPresets = map[string]smtpPreset{
	"163":     {host: "smtp.163.com", port: 465, security: "ssl"},
	"qq":      {host: "smtp.qq.com", port: 465, security: "ssl"},
	"126":     {host: "smtp.126.com", port: 465, security: "ssl"},
	"aliyun":  {host: "smtp.qiye.aliyun.com", port: 465, security: "ssl"},
	"gmail":   {host: "smtp.gmail.com", port: 465, security: "ssl"},
	"outlook": {host: "smtp.office365.com", port: 587, security: "starttls"},
}

func normalizeSMTPProvider(raw string) string {
	p := strings.ToLower(strings.TrimSpace(raw))
	if _, ok := smtpPresets[p]; ok {
		return p
	}
	if p == "custom" {
		return "custom"
	}
	return "163"
}

func normalizeSMTPSecurity(raw string, port int) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "ssl", "smtps", "tls":
		return "ssl"
	case "starttls":
		return "starttls"
	default:
		if port == 587 {
			return "starttls"
		}
		return "ssl"
	}
}

func sanitizeHeaderValue(raw string) string {
	s := strings.ReplaceAll(raw, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func parseRecipients(raw string) ([]string, error) {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '，' || r == '；' || r == '\n'
	})
	out := make([]string, 0, len(parts))
	seen := make(map[string]struct{})
	for _, p := range parts {
		p = sanitizeHeaderValue(p)
		if p == "" {
			continue
		}
		addr, err := mail.ParseAddress(p)
		if err != nil || addr.Address == "" || !strings.Contains(addr.Address, "@") {
			return nil, fmt.Errorf("收件邮箱格式无效：%s", p)
		}
		low := strings.ToLower(addr.Address)
		if _, dup := seen[low]; dup {
			continue
		}
		seen[low] = struct{}{}
		out = append(out, addr.Address)
	}
	if len(out) > 10 {
		return nil, errors.New("单次最多配置 10 个收件邮箱")
	}
	return out, nil
}

func (s *Service) validateSMTPHost(host string) error {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" || strings.ContainsAny(h, " \t\r\n/:") {
		return errors.New("请填写合法的 SMTP 服务器域名（例如 smtp.163.com）")
	}
	if s.allowLoopbackSMTP {
		return nil
	}
	if h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return errors.New("禁止指向本机或内网 SMTP 地址")
	}
	if ip := net.ParseIP(h); ip != nil && isBlockedIP(ip) {
		return errors.New("禁止指向内网或回环地址的 SMTP 服务器")
	}
	return nil
}

// UpdateEmailConfig validates and persists SMTP email configuration while preserving existing stored password when blank.
func (s *Service) UpdateEmailConfig(ctx context.Context, in EmailUpdateInput) (Config, error) {
	cur, existingPass, err := s.getConfigRaw(ctx)
	if err != nil {
		return Config{}, err
	}

	provider := normalizeSMTPProvider(in.SMTPProvider)
	host := sanitizeHeaderValue(in.SMTPHost)
	port := in.SMTPPort
	sec := in.SMTPSecurity
	if preset, ok := smtpPresets[provider]; ok {
		if host == "" {
			host = preset.host
		}
		if port <= 0 {
			port = preset.port
		}
		if strings.TrimSpace(sec) == "" {
			sec = preset.security
		}
	}
	if port <= 0 {
		port = 465
	}
	if port > 65535 {
		return Config{}, errors.New("SMTP 端口号必须在 1 至 65535 之间")
	}
	if port == 25 && !s.allowLoopbackSMTP {
		return Config{}, errors.New("云服务器默认封禁 25 端口，请改用加密端口 465（SSL）或 587（STARTTLS）")
	}
	sec = normalizeSMTPSecurity(sec, port)

	user := sanitizeHeaderValue(in.SMTPUsername)
	from := sanitizeHeaderValue(in.EmailFrom)
	if from == "" {
		from = user
	}
	toRaw := sanitizeHeaderValue(in.EmailTo)
	if toRaw == "" {
		toRaw = user
	}

	nextPass := existingPass
	if in.ClearSMTPPassword {
		nextPass = ""
	} else if trimmed := strings.TrimSpace(in.SMTPPassword); trimmed != "" {
		nextPass = trimmed
	}

	if host != "" {
		if err := s.validateSMTPHost(host); err != nil {
			return Config{}, err
		}
	}
	if from != "" {
		if parsed, parseErr := mail.ParseAddress(from); parseErr != nil || !strings.Contains(parsed.Address, "@") {
			return Config{}, errors.New("发件邮箱地址格式无效")
		} else {
			from = parsed.Address
		}
	}
	var recipients []string
	if toRaw != "" {
		var rErr error
		recipients, rErr = parseRecipients(toRaw)
		if rErr != nil {
			return Config{}, rErr
		}
		toRaw = strings.Join(recipients, ", ")
	}

	if in.EmailEnabled {
		if host == "" || user == "" {
			return Config{}, errors.New("开启邮箱通知前请先填写 SMTP 服务器和发件邮箱账号")
		}
		if strings.TrimSpace(nextPass) == "" {
			return Config{}, errors.New("开启邮箱通知前请先填写邮箱 16 位 SMTP 授权码")
		}
		if len(recipients) == 0 {
			return Config{}, errors.New("开启邮箱通知前请至少填写一个收件邮箱地址")
		}
	}

	hour := in.DailyReportHour
	if hour < 0 || hour > 23 {
		hour = 21
	}

	notifyCrash := cur.NotifyCrash
	if in.NotifyCrash != nil {
		notifyCrash = *in.NotifyCrash
	}
	notifyLoginFail := cur.NotifyLoginFail
	if in.NotifyLoginFail != nil {
		notifyLoginFail = *in.NotifyLoginFail
	}
	notifyFeedback := cur.NotifyFeedback
	if in.NotifyFeedback != nil {
		notifyFeedback = *in.NotifyFeedback
	}
	notifyRelay := cur.NotifyRelay
	if in.NotifyRelay != nil {
		notifyRelay = *in.NotifyRelay
	}

	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.SQL().ExecContext(
		ctx,
		`UPDATE alert_configs
		 SET email_enabled = ?, smtp_provider = ?, smtp_host = ?, smtp_port = ?, smtp_security = ?,
		     smtp_username = ?, smtp_password = ?, email_from = ?, email_to = ?,
		     notify_crash = ?, notify_login_fail = ?, notify_feedback = ?, notify_relay = ?,
		     notify_admin_login = ?, notify_host_warn = ?, notify_startup = ?,
		     daily_report_enabled = ?, daily_report_hour = ?, updated_at = ?
		 WHERE id = 1;`,
		b2i(in.EmailEnabled), provider, host, port, sec,
		user, nextPass, from, toRaw,
		b2i(notifyCrash), b2i(notifyLoginFail), b2i(notifyFeedback), b2i(notifyRelay),
		b2i(in.NotifyAdminLogin), b2i(in.NotifyHostWarn), b2i(in.NotifyStartup),
		b2i(in.DailyReportEnabled), hour, now,
	)
	if err != nil {
		return Config{}, err
	}
	return s.GetConfig(ctx)
}

func (s *Service) updateEmailStatus(status, errMsg string) {
	if len([]rune(errMsg)) > 260 {
		errMsg = string([]rune(errMsg)[:260])
	}
	_, _ = s.db.SQL().Exec(
		`UPDATE alert_configs SET last_email_status = ?, last_email_error = ?, last_email_at = ? WHERE id = 1;`,
		status, errMsg, time.Now().UTC().Format(time.RFC3339),
	)
}

// MarkDailyReportSent records today's CST date so restarts never send duplicate daily digests.
func (s *Service) MarkDailyReportSent(ctx context.Context, cstDate string) {
	_, _ = s.db.SQL().ExecContext(ctx, `UPDATE alert_configs SET last_daily_report_date = ? WHERE id = 1;`, cstDate)
}

// SendEmailTest validates SMTP credentials and sends a live test email.
func (s *Service) SendEmailTest(ctx context.Context) error {
	cfg, pass, err := s.getConfigRaw(ctx)
	if err != nil {
		return err
	}
	if strings.TrimSpace(cfg.SMTPHost) == "" || strings.TrimSpace(cfg.SMTPUsername) == "" {
		return errors.New("请先填写并保存发件邮箱与 SMTP 服务器")
	}
	if strings.TrimSpace(pass) == "" {
		return errors.New("尚未保存邮箱 SMTP 授权码，请先填写 16 位授权码并保存")
	}
	return s.sendEventEmail(
		ctx,
		cfg,
		pass,
		"email_test",
		"流匣邮箱通知通道测试成功",
		fmt.Sprintf("恭喜！流匣控制台已成功连通 %s:%d（%s 加密通道）。\n后续服务器异常、用户反馈、安全登录提醒及每日运行状态简报都将准确送达此邮箱。", cfg.SMTPHost, cfg.SMTPPort, strings.ToUpper(cfg.SMTPSecurity)),
	)
}

// SendStatusReport sends a formatted server health & operations digest email right away.
func (s *Service) SendStatusReport(ctx context.Context, snap StatusReportSnapshot, eventType string) error {
	cfg, pass, err := s.getConfigRaw(ctx)
	if err != nil {
		return err
	}
	if strings.TrimSpace(cfg.SMTPHost) == "" || strings.TrimSpace(cfg.SMTPUsername) == "" || strings.TrimSpace(pass) == "" {
		return errors.New("请先完成邮箱发件账号与授权码配置后再发送状态简报")
	}
	if eventType == "" {
		eventType = "daily_report"
	}

	cst := time.FixedZone("CST", 8*3600)
	genTime := snap.GeneratedAt
	if genTime.IsZero() {
		genTime = time.Now()
	}
	genStr := genTime.In(cst).Format("2006-01-02 15:04")
	subject := fmt.Sprintf("【流匣状态简报】体检 %d 分 · 今日访客 %d · 零落盘正常 (%s)", snap.HealthScore, snap.TodayVisitors, genTime.In(cst).Format("01-02"))
	if eventType == "daily_report" {
		subject = fmt.Sprintf("【流匣运行日报】体检 %d 分 · 今日访客 %d · 下载 %d (%s)", snap.HealthScore, snap.TodayVisitors, snap.TodayDownloads, genTime.In(cst).Format("01-02"))
	}

	plainBody, htmlBody := buildStatusReportBodies(snap, genStr)
	summaryLine := fmt.Sprintf("体检 %d 分 · 今日访客 %d · 下载 %d · 在线 %d · 零落盘 %dB", snap.HealthScore, snap.TodayVisitors, snap.TodayDownloads, snap.OnlineTotal, snap.StoredUserBytes)

	if err := s.deliverEmail(ctx, cfg, pass, subject, plainBody, htmlBody); err != nil {
		s.updateEmailStatus("error", err.Error())
		s.recordHistory("email", eventType, subject, summaryLine, "failed", err.Error())
		return err
	}
	s.updateEmailStatus("ok", "")
	s.recordHistory("email", eventType, subject, summaryLine, "sent", "")
	return nil
}

func (s *Service) sendEventEmail(ctx context.Context, cfg Config, pass, eventType, title, content string) error {
	cst := time.FixedZone("CST", 8*3600)
	nowStr := time.Now().In(cst).Format("2006-01-02 15:04:05")
	badge := eventBadgeLabel(eventType)
	subject := fmt.Sprintf("【流匣%s】%s", badge, sanitizeHeaderValue(title))

	plainBody := fmt.Sprintf("【流匣运维通知 · %s】\n标题：%s\n时间：%s（北京时间）\n\n%s\n\n—— 流匣管理控制台（bbaai.top/admin）", badge, title, nowStr, content)
	htmlBody := buildEventEmailHTML(badge, title, content, nowStr, eventType)

	if err := s.deliverEmail(ctx, cfg, pass, subject, plainBody, htmlBody); err != nil {
		s.updateEmailStatus("error", err.Error())
		s.recordHistory("email", eventType, title, content, "failed", err.Error())
		return err
	}
	s.updateEmailStatus("ok", "")
	s.recordHistory("email", eventType, title, content, "sent", "")
	return nil
}

func (s *Service) deliverEmail(ctx context.Context, cfg Config, pass, subject, plainBody, htmlBody string) error {
	if err := s.validateSMTPHost(cfg.SMTPHost); err != nil {
		return err
	}
	fromAddr := strings.TrimSpace(cfg.EmailFrom)
	if fromAddr == "" {
		fromAddr = strings.TrimSpace(cfg.SMTPUsername)
	}
	if parsed, err := mail.ParseAddress(fromAddr); err != nil || parsed.Address == "" {
		return errors.New("发件邮箱地址格式无效")
	} else {
		fromAddr = parsed.Address
	}

	toRaw := strings.TrimSpace(cfg.EmailTo)
	if toRaw == "" {
		toRaw = fromAddr
	}
	recipients, err := parseRecipients(toRaw)
	if err != nil || len(recipients) == 0 {
		if err != nil {
			return err
		}
		return errors.New("未配置有效的收件邮箱")
	}

	// DNS rebinding guard against private/loopback IPs (unless in test mode)
	if !s.allowLoopbackSMTP {
		if ips, dnsErr := net.DefaultResolver.LookupIPAddr(ctx, cfg.SMTPHost); dnsErr == nil {
			for _, ip := range ips {
				if isBlockedIP(ip.IP) {
					return errors.New("SMTP 服务器域名解析到内网地址，已拦截")
				}
			}
		}
	}

	addr := net.JoinHostPort(cfg.SMTPHost, strconv.Itoa(cfg.SMTPPort))
	tlsCfg := s.testTLSConfig
	if tlsCfg == nil {
		tlsCfg = &tls.Config{
			ServerName: cfg.SMTPHost,
			MinVersion: tls.VersionTLS12,
		}
	}

	dialer := &net.Dialer{Timeout: 10 * time.Second}
	var conn net.Conn
	var client *smtp.Client
	if cfg.SMTPSecurity == "ssl" {
		rawConn, dialErr := dialer.DialContext(ctx, "tcp", addr)
		if dialErr != nil {
			return fmt.Errorf("连接邮箱服务器 %s 失败：%v", addr, dialErr)
		}
		tlsConn := tls.Client(rawConn, tlsCfg)
		_ = tlsConn.SetDeadline(time.Now().Add(12 * time.Second))
		if hsErr := tlsConn.HandshakeContext(ctx); hsErr != nil {
			_ = tlsConn.Close()
			return fmt.Errorf("SMTP SSL 握手失败：%v", hsErr)
		}
		conn = tlsConn
		client, err = smtp.NewClient(conn, cfg.SMTPHost)
		if err != nil {
			_ = conn.Close()
			return fmt.Errorf("初始化 SMTP 会话失败：%v", err)
		}
	} else {
		rawConn, dialErr := dialer.DialContext(ctx, "tcp", addr)
		if dialErr != nil {
			return fmt.Errorf("连接邮箱服务器 %s 失败：%v", addr, dialErr)
		}
		_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))
		conn = rawConn
		client, err = smtp.NewClient(conn, cfg.SMTPHost)
		if err != nil {
			_ = conn.Close()
			return fmt.Errorf("初始化 SMTP 会话失败：%v", err)
		}
		_ = client.Hello("bbaai.top")
		if ok, _ := client.Extension("STARTTLS"); !ok {
			_ = client.Close()
			return errors.New("目标服务器不支持 STARTTLS 加密，请改用 465 SSL 端口")
		}
		if tlsErr := client.StartTLS(tlsCfg); tlsErr != nil {
			_ = client.Close()
			return fmt.Errorf("STARTTLS 升级失败：%v", tlsErr)
		}
	}
	defer func() {
		_ = client.Close()
	}()

	_ = client.Hello("bbaai.top")

	// Authenticate using PLAIN first, falling back to LOGIN for servers like 163/Outlook that prefer LOGIN.
	if ok, mechs := client.Extension("AUTH"); ok {
		mechsUpper := strings.ToUpper(mechs)
		var authErr error
		if strings.Contains(mechsUpper, "PLAIN") {
			authErr = client.Auth(smtp.PlainAuth("", cfg.SMTPUsername, pass, cfg.SMTPHost))
			if authErr != nil && strings.Contains(mechsUpper, "LOGIN") {
				authErr = client.Auth(loginAuth{username: cfg.SMTPUsername, password: pass})
			}
		} else {
			authErr = client.Auth(loginAuth{username: cfg.SMTPUsername, password: pass})
		}
		if authErr != nil {
			return fmt.Errorf("邮箱认证失败（请检查账号与 16 位 SMTP 授权码）：%v", authErr)
		}
	}

	if err := client.Mail(fromAddr); err != nil {
		return fmt.Errorf("发件地址被拒（163/QQ 要求发件邮箱与登录账号一致）：%v", err)
	}
	for _, rcpt := range recipients {
		if err := client.Rcpt(rcpt); err != nil {
			return fmt.Errorf("收件地址 %s 被拒：%v", rcpt, err)
		}
	}

	wc, err := client.Data()
	if err != nil {
		return fmt.Errorf("提交邮件内容失败：%v", err)
	}
	msgBytes := buildMultipartMIME(fromAddr, recipients, subject, plainBody, htmlBody)
	if _, err := wc.Write(msgBytes); err != nil {
		_ = wc.Close()
		return fmt.Errorf("写入邮件正文失败：%v", err)
	}
	if err := wc.Close(); err != nil {
		return fmt.Errorf("邮箱服务器拒收该邮件：%v", err)
	}
	_ = client.Quit()
	return nil
}

// loginAuth implements RFC 4954 AUTH LOGIN required by some SMTP providers (e.g. Office365, legacy 163 relays).
type loginAuth struct {
	username string
	password string
}

func (a loginAuth) Start(_ *smtp.ServerInfo) (string, []byte, error) {
	return "LOGIN", nil, nil
}

func (a loginAuth) Next(fromServer []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	prompt := strings.ToLower(strings.TrimSpace(string(fromServer)))
	switch {
	case strings.Contains(prompt, "user"):
		return []byte(a.username), nil
	case strings.Contains(prompt, "pass"):
		return []byte(a.password), nil
	default:
		return []byte(a.password), nil
	}
}

func buildMultipartMIME(fromAddr string, recipients []string, subject, plainBody, htmlBody string) []byte {
	randBuf := make([]byte, 12)
	_, _ = rand.Read(randBuf)
	boundary := "liuxia_alt_" + hex.EncodeToString(randBuf)
	msgID := fmt.Sprintf("<%s.%d@bbaai.top>", hex.EncodeToString(randBuf[:6]), time.Now().UnixNano())

	encodedName := mime.BEncoding.Encode("utf-8", "流匣运维控制台")
	encodedSubj := mime.BEncoding.Encode("utf-8", sanitizeHeaderValue(subject))

	var b bytes.Buffer
	b.WriteString("From: " + encodedName + " <" + sanitizeHeaderValue(fromAddr) + ">\r\n")
	b.WriteString("To: " + sanitizeHeaderValue(strings.Join(recipients, ", ")) + "\r\n")
	b.WriteString("Subject: " + encodedSubj + "\r\n")
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("Message-ID: " + msgID + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("X-Auto-Response-Suppress: OOF, AutoReply\r\n")
	b.WriteString("Content-Type: multipart/alternative; boundary=\"" + boundary + "\"\r\n\r\n")

	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/plain; charset=\"utf-8\"\r\n")
	b.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	b.WriteString(strings.ReplaceAll(plainBody, "\n", "\r\n"))
	b.WriteString("\r\n\r\n")

	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/html; charset=\"utf-8\"\r\n")
	b.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	b.WriteString(htmlBody)
	b.WriteString("\r\n\r\n--" + boundary + "--\r\n")
	return b.Bytes()
}

func eventBadgeLabel(eventType string) string {
	switch eventType {
	case "crash":
		return "崩溃告警"
	case "login_fail":
		return "登录安全告警"
	case "admin_login":
		return "后台登录提醒"
	case "feedback":
		return "用户反馈"
	case "relay":
		return "跨网中继"
	case "host_warn":
		return "主机水位预警"
	case "startup":
		return "服务上线通知"
	case "email_test":
		return "通道测试"
	default:
		return "运维提醒"
	}
}

func buildEventEmailHTML(badge, title, content, timeStr, eventType string) string {
	accent := "#1c1917"
	pillBg := "#f3f1ed"
	pillFg := "#44403c"
	switch eventType {
	case "crash", "login_fail", "host_warn":
		accent = "#b91c1c"
		pillBg = "#fef2f2"
		pillFg = "#b91c1c"
	case "email_test", "startup":
		accent = "#15803d"
		pillBg = "#f0fdf4"
		pillFg = "#15803d"
	case "admin_login", "feedback":
		accent = "#1d4ed8"
		pillBg = "#eff6ff"
		pillFg = "#1d4ed8"
	}

	safeContent := strings.ReplaceAll(html.EscapeString(content), "\n", "<br>")
	return fmt.Sprintf(`<!doctype html><html lang="zh-CN"><body style="margin:0;padding:24px;background:#f7f5f2;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#1c1917;">
<div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:16px;overflow:hidden;">
  <div style="padding:20px 24px;border-bottom:1px solid #f0ede8;background:#fcfbf9;">
    <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:%s;color:%s;">%s</span>
    <h2 style="margin:10px 0 4px;font-size:18px;line-height:1.4;color:%s;">%s</h2>
    <div style="font-size:12px;color:#78716c;">流匣管理控制台 · %s（北京时间）</div>
  </div>
  <div style="padding:20px 24px;font-size:14px;line-height:1.75;color:#292524;">%s</div>
  <div style="padding:14px 24px;border-top:1px solid #f0ede8;background:#faf8f5;font-size:12px;color:#78716c;">
    管理后台：<a href="https://bbaai.top/admin" style="color:#1c1917;text-decoration:none;font-weight:600;">https://bbaai.top/admin</a> · 用户数据零落盘架构
  </div>
</div></body></html>`, pillBg, pillFg, html.EscapeString(badge), accent, html.EscapeString(title), html.EscapeString(timeStr), safeContent)
}

func formatBytesHuman(b uint64) string {
	const (
		kb = 1024.0
		mb = kb * 1024
		gb = mb * 1024
	)
	v := float64(b)
	switch {
	case v >= gb:
		return fmt.Sprintf("%.2f GB", v/gb)
	case v >= mb:
		return fmt.Sprintf("%.1f MB", v/mb)
	case v >= kb:
		return fmt.Sprintf("%.1f KB", v/kb)
	default:
		return fmt.Sprintf("%d B", b)
	}
}

func formatUptimeHuman(sec int64) string {
	if sec < 60 {
		return fmt.Sprintf("%d 秒", sec)
	}
	d := sec / 86400
	h := (sec % 86400) / 3600
	m := (sec % 3600) / 60
	if d > 0 {
		return fmt.Sprintf("%d 天 %d 小时 %d 分", d, h, m)
	}
	if h > 0 {
		return fmt.Sprintf("%d 小时 %d 分", h, m)
	}
	return fmt.Sprintf("%d 分", m)
}

func buildStatusReportBodies(s StatusReportSnapshot, genStr string) (string, string) {
	diskLine := "未采集（非 Linux 主机）"
	memLine := "未采集"
	cpuLine := fmt.Sprintf("%d 核", s.Host.CPUCores)
	if s.Host.Supported {
		diskLine = fmt.Sprintf("%s / %s（已用 %.1f%%，剩余 %s）",
			formatBytesHuman(s.Host.DiskUsedBytes),
			formatBytesHuman(s.Host.DiskTotalBytes),
			s.Host.DiskUsedPercent,
			formatBytesHuman(s.Host.DiskAvailBytes))
		memLine = fmt.Sprintf("%s / %s（已用 %.1f%%）",
			formatBytesHuman(s.Host.MemUsedBytes),
			formatBytesHuman(s.Host.MemTotalBytes),
			s.Host.MemUsedPercent)
		cpuLine = fmt.Sprintf("%.1f%% · %d 核 · 负载 %.2f / %.2f / %.2f", s.Host.CPUPercent, s.Host.CPUCores, s.Host.Load1, s.Host.Load5, s.Host.Load15)
	}

	sslLine := "暂不可用"
	if s.SSLCert.DaysRemaining >= 0 {
		sslLine = fmt.Sprintf("%s 剩余 %d 天（%s）", s.SSLCert.Domain, s.SSLCert.DaysRemaining, s.SSLCert.Issuer)
	} else if s.SSLCert.Error != "" {
		sslLine = "探测失败：" + s.SSLCert.Error
	}

	plain := fmt.Sprintf(`【流匣服务器运行状态简报】
生成时间：%s（北京时间）
系统体检：%d / 100 分
服务连续运行：%s
用户文件零落盘：%d 字节（严格零暂存）

--- 主机与证书状态 ---
CPU 与负载：%s
整机内存：%s
根分区磁盘：%s
HTTPS 证书：%s
Go 进程堆内存：%.1f MB（活跃协程 %d · 数据库 %s）

--- 今日与累计运营 ---
独立访客：今日 %d / 累计 %d
安装包下载：今日 %d / 累计 %d
当前实时在线：%d 台（安卓 %d · 网页 %d）

--- 安全与待办 ---
生效封禁规则：%d 条
待处理崩溃工单：%d 条（致命 %d）
待处理用户反馈：%d 条
跨网中继状态：%v（当前会话 %d）

管理后台：https://bbaai.top/admin`,
		genStr, s.HealthScore, formatUptimeHuman(s.UptimeSec), s.StoredUserBytes,
		cpuLine, memLine, diskLine, sslLine, s.HeapMB, s.Goroutines, formatBytesHuman(uint64(max(0, s.DBBytes))),
		s.TodayVisitors, s.TotalVisitors, s.TodayDownloads, s.TotalDownloads, s.OnlineTotal, s.OnlineAndroid, s.OnlineWeb,
		s.BlockedIPCount, s.OpenCrashes, s.FatalCrashes, s.OpenFeedback, s.RelayEnabled, s.RelayActiveSessions,
	)

	scoreColor := "#15803d"
	if s.HealthScore < 75 {
		scoreColor = "#b91c1c"
	} else if s.HealthScore < 90 {
		scoreColor = "#b45309"
	}

	row := func(k, v string) string {
		return fmt.Sprintf(`<tr><td style="padding:8px 0;color:#78716c;font-size:13px;border-bottom:1px solid #f2efe9;width:34%%;">%s</td><td style="padding:8px 0;color:#1c1917;font-size:13px;font-weight:500;border-bottom:1px solid #f2efe9;">%s</td></tr>`, html.EscapeString(k), html.EscapeString(v))
	}

	rowsHTML := row("服务连续运行", formatUptimeHuman(s.UptimeSec)) +
		row("用户文件零落盘", fmt.Sprintf("%d 字节（严格合规）", s.StoredUserBytes)) +
		row("CPU 与系统负载", cpuLine) +
		row("主机内存占用", memLine) +
		row("根分区磁盘空间", diskLine) +
		row("HTTPS SSL 证书", sslLine) +
		row("服务进程状态", fmt.Sprintf("堆内存 %.1f MB · 协程 %d · 数据库 %s", s.HeapMB, s.Goroutines, formatBytesHuman(uint64(max(0, s.DBBytes))))) +
		row("访客与下载", fmt.Sprintf("今日访客 %d（累计 %d） · 今日下载 %d（累计 %d）", s.TodayVisitors, s.TotalVisitors, s.TodayDownloads, s.TotalDownloads)) +
		row("实时在线终端", fmt.Sprintf("共 %d 台（安卓 %d · 网页 %d）", s.OnlineTotal, s.OnlineAndroid, s.OnlineWeb)) +
		row("安全与待办", fmt.Sprintf("封禁 %d 条 · 待处理工单 %d（致命 %d） · 待处理反馈 %d", s.BlockedIPCount, s.OpenCrashes, s.FatalCrashes, s.OpenFeedback))

	htmlStr := fmt.Sprintf(`<!doctype html><html lang="zh-CN"><body style="margin:0;padding:24px;background:#f7f5f2;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#1c1917;">
<div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:16px;overflow:hidden;">
  <div style="padding:22px 24px;background:#1c1917;color:#faf8f5;">
    <div style="font-size:12px;opacity:.75;">流匣服务器运行状态简报 · %s（北京时间）</div>
    <div style="margin-top:8px;font-size:22px;font-weight:700;">系统体检 <span style="color:%s;background:#ffffff;padding:2px 10px;border-radius:999px;font-size:16px;">%d 分</span></div>
  </div>
  <div style="padding:18px 24px;">
    <table style="width:100%%;border-collapse:collapse;">%s</table>
  </div>
  <div style="padding:14px 24px;border-top:1px solid #f0ede8;background:#faf8f5;font-size:12px;color:#78716c;">
    前往后台查看完整实时曲线：<a href="https://bbaai.top/admin" style="color:#1c1917;text-decoration:none;font-weight:600;">https://bbaai.top/admin</a>
  </div>
</div></body></html>`, html.EscapeString(genStr), scoreColor, s.HealthScore, rowsHTML)

	return plain, htmlStr
}
