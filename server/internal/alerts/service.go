package alerts

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/store"
)

var ErrInvalidWebhookURL = errors.New("推送地址必须为公网 HTTPS 地址（已禁止指向本地或内网地址）")

type Config struct {
	// Webhook channel
	Enabled         bool   `json:"enabled"`
	Provider        string `json:"provider"` // feishu | dingtalk | wecom | generic
	WebhookURL      string `json:"webhookUrl"`
	NotifyCrash     bool   `json:"notifyCrash"`
	NotifyLoginFail bool   `json:"notifyLoginFail"`
	NotifyFeedback  bool   `json:"notifyFeedback"`
	NotifyRelay     bool   `json:"notifyRelay"`

	// Email (SMTP SSL/STARTTLS) channel
	EmailEnabled        bool   `json:"emailEnabled"`
	SMTPProvider        string `json:"smtpProvider"` // 163 | qq | 126 | aliyun | gmail | outlook | custom
	SMTPHost            string `json:"smtpHost"`
	SMTPPort            int    `json:"smtpPort"`
	SMTPSecurity        string `json:"smtpSecurity"` // ssl | starttls
	SMTPUsername        string `json:"smtpUsername"`
	SMTPPassword        string `json:"smtpPassword,omitempty"` // Write-only; always empty on GET
	SMTPPasswordSet     bool   `json:"smtpPasswordSet"`
	ClearSMTPPassword   bool   `json:"clearSmtpPassword,omitempty"`
	EmailFrom           string `json:"emailFrom"`
	EmailTo             string `json:"emailTo"`
	NotifyAdminLogin    bool   `json:"notifyAdminLogin"`
	NotifyHostWarn      bool   `json:"notifyHostWarn"`
	NotifyStartup       bool   `json:"notifyStartup"`
	DailyReportEnabled  bool   `json:"dailyReportEnabled"`
	DailyReportHour     int    `json:"dailyReportHour"` // 0..23 CST
	LastDailyReportDate string `json:"lastDailyReportDate"`
	LastEmailStatus     string `json:"lastEmailStatus"` // "" | ok | error
	LastEmailError      string `json:"lastEmailError"`
	LastEmailAt         string `json:"lastEmailAt"`

	UpdatedAt string `json:"updatedAt"`
}

type EmailUpdateInput struct {
	EmailEnabled       bool   `json:"emailEnabled"`
	SMTPProvider       string `json:"smtpProvider"`
	SMTPHost           string `json:"smtpHost"`
	SMTPPort           int    `json:"smtpPort"`
	SMTPSecurity       string `json:"smtpSecurity"`
	SMTPUsername       string `json:"smtpUsername"`
	SMTPPassword       string `json:"smtpPassword"`
	ClearSMTPPassword  bool   `json:"clearSmtpPassword"`
	EmailFrom          string `json:"emailFrom"`
	EmailTo            string `json:"emailTo"`
	NotifyCrash        *bool  `json:"notifyCrash,omitempty"`
	NotifyLoginFail    *bool  `json:"notifyLoginFail,omitempty"`
	NotifyFeedback     *bool  `json:"notifyFeedback,omitempty"`
	NotifyRelay        *bool  `json:"notifyRelay,omitempty"`
	NotifyAdminLogin   bool   `json:"notifyAdminLogin"`
	NotifyHostWarn     bool   `json:"notifyHostWarn"`
	NotifyStartup      bool   `json:"notifyStartup"`
	DailyReportEnabled bool   `json:"dailyReportEnabled"`
	DailyReportHour    int    `json:"dailyReportHour"`
}

type HistoryItem struct {
	ID        int64  `json:"id"`
	Channel   string `json:"channel"` // webhook | email
	EventType string `json:"eventType"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	Status    string `json:"status"`
	ErrorMsg  string `json:"errorMsg"`
	CreatedAt string `json:"createdAt"`
}

type Service struct {
	db           *store.DB
	client       *http.Client
	mu           sync.Mutex
	lastSentByEv map[string]time.Time

	// Test hooks (only mutated in package tests)
	allowLoopbackSMTP bool
	testTLSConfig     *tls.Config
}

func NewService(db *store.DB) *Service {
	return &Service{
		db: db,
		client: &http.Client{
			Timeout: 8 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return errors.New("webhook redirects are not permitted")
			},
		},
		lastSentByEv: make(map[string]time.Time),
	}
}

// ValidateWebhookURL strictly blocks SSRF targets (loopback, RFC1918, link-local/cloud metadata, non-HTTPS).
func ValidateWebhookURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Host == "" {
		return ErrInvalidWebhookURL
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return ErrInvalidWebhookURL
	}
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedIP(ip) {
			return ErrInvalidWebhookURL
		}
	}
	return nil
}

func isBlockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	// Block CGNAT 100.64.0.0/10 as well
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
			return true
		}
	}
	return false
}

func normalizeProvider(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "feishu", "dingtalk", "wecom", "generic":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "feishu"
	}
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (s *Service) getConfigRaw(ctx context.Context) (Config, string, error) {
	var c Config
	var en, nc, nl, nf, nr int
	var emailEn, nAdmin, nHost, nStart, dailyEn int
	var storedPass string
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT enabled, provider, webhook_url, notify_crash, notify_login_fail, notify_feedback, notify_relay,
		        email_enabled, smtp_provider, smtp_host, smtp_port, smtp_security, smtp_username, smtp_password,
		        email_from, email_to, notify_admin_login, notify_host_warn, notify_startup,
		        daily_report_enabled, daily_report_hour, last_daily_report_date,
		        last_email_status, last_email_error, last_email_at, updated_at
		 FROM alert_configs WHERE id = 1;`,
	).Scan(
		&en, &c.Provider, &c.WebhookURL, &nc, &nl, &nf, &nr,
		&emailEn, &c.SMTPProvider, &c.SMTPHost, &c.SMTPPort, &c.SMTPSecurity, &c.SMTPUsername, &storedPass,
		&c.EmailFrom, &c.EmailTo, &nAdmin, &nHost, &nStart,
		&dailyEn, &c.DailyReportHour, &c.LastDailyReportDate,
		&c.LastEmailStatus, &c.LastEmailError, &c.LastEmailAt, &c.UpdatedAt,
	)
	c.Enabled = en != 0
	c.NotifyCrash = nc != 0
	c.NotifyLoginFail = nl != 0
	c.NotifyFeedback = nf != 0
	c.NotifyRelay = nr != 0
	c.EmailEnabled = emailEn != 0
	c.SMTPPasswordSet = strings.TrimSpace(storedPass) != ""
	c.SMTPPassword = "" // Never echo stored secrets back over HTTP
	c.NotifyAdminLogin = nAdmin != 0
	c.NotifyHostWarn = nHost != 0
	c.NotifyStartup = nStart != 0
	c.DailyReportEnabled = dailyEn != 0
	if c.SMTPPort <= 0 {
		c.SMTPPort = 465
	}
	if c.SMTPProvider == "" {
		c.SMTPProvider = "163"
	}
	if c.SMTPSecurity == "" {
		c.SMTPSecurity = "ssl"
	}
	if c.DailyReportHour < 0 || c.DailyReportHour > 23 {
		c.DailyReportHour = 21
	}
	return c, storedPass, err
}

func (s *Service) GetConfig(ctx context.Context) (Config, error) {
	c, _, err := s.getConfigRaw(ctx)
	return c, err
}

// UpdateConfig updates the Webhook settings & core event triggers without clobbering Email settings.
func (s *Service) UpdateConfig(ctx context.Context, in Config) (Config, error) {
	in.WebhookURL = strings.TrimSpace(in.WebhookURL)
	if in.Enabled && in.WebhookURL == "" {
		return Config{}, errors.New("开启异常推送前请先填写有效的 Webhook 地址")
	}
	if err := ValidateWebhookURL(in.WebhookURL); err != nil {
		return Config{}, err
	}
	in.Provider = normalizeProvider(in.Provider)
	now := time.Now().UTC().Format(time.RFC3339)

	_, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE alert_configs
		 SET enabled = ?, provider = ?, webhook_url = ?, notify_crash = ?, notify_login_fail = ?, notify_feedback = ?, notify_relay = ?, updated_at = ?
		 WHERE id = 1;`,
		b2i(in.Enabled), in.Provider, in.WebhookURL,
		b2i(in.NotifyCrash), b2i(in.NotifyLoginFail), b2i(in.NotifyFeedback), b2i(in.NotifyRelay),
		now,
	)
	if err != nil {
		return Config{}, err
	}
	return s.GetConfig(ctx)
}

func (s *Service) ListHistory(ctx context.Context, limit int) ([]HistoryItem, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, channel, event_type, title, content, status, error_msg, created_at
		 FROM alert_history ORDER BY id DESC LIMIT ?;`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]HistoryItem, 0)
	for rows.Next() {
		var h HistoryItem
		if err := rows.Scan(&h.ID, &h.Channel, &h.EventType, &h.Title, &h.Content, &h.Status, &h.ErrorMsg, &h.CreatedAt); err == nil {
			if h.Channel == "" {
				h.Channel = "webhook"
			}
			out = append(out, h)
		}
	}
	return out, nil
}

func (s *Service) shouldNotifyEvent(cfg Config, eventType string) bool {
	switch eventType {
	case "crash":
		return cfg.NotifyCrash
	case "login_fail":
		return cfg.NotifyLoginFail
	case "feedback":
		return cfg.NotifyFeedback
	case "relay":
		return cfg.NotifyRelay
	case "admin_login":
		return cfg.NotifyAdminLogin
	case "host_warn":
		return cfg.NotifyHostWarn
	case "startup":
		return cfg.NotifyStartup
	default:
		return true
	}
}

func (s *Service) cooldownDuration(channel, eventType string) time.Duration {
	if eventType == "host_warn" {
		return 6 * time.Hour
	}
	if channel == "email" {
		if eventType == "admin_login" {
			return 15 * time.Second
		}
		return 60 * time.Second
	}
	return 20 * time.Second
}

func (s *Service) allowCooldown(channel, eventType string) bool {
	key := channel + ":" + eventType
	cd := s.cooldownDuration(channel, eventType)
	s.mu.Lock()
	defer s.mu.Unlock()
	if prev, ok := s.lastSentByEv[key]; ok && time.Since(prev) < cd {
		return false
	}
	s.lastSentByEv[key] = time.Now()
	return true
}

func (s *Service) NotifyAsync(eventType, title, content string) {
	if s == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cfg, storedPass, err := s.getConfigRaw(ctx)
		if err != nil {
			return
		}
		if !s.shouldNotifyEvent(cfg, eventType) {
			return
		}

		// 1. Webhook channel
		if cfg.Enabled && cfg.WebhookURL != "" {
			if s.allowCooldown("webhook", eventType) {
				_ = s.dispatch(ctx, cfg, eventType, title, content)
			}
		}

		// 2. Email SMTP channel
		if cfg.EmailEnabled && cfg.SMTPHost != "" && cfg.SMTPUsername != "" && storedPass != "" {
			if s.allowCooldown("email", eventType) {
				_ = s.sendEventEmail(ctx, cfg, storedPass, eventType, title, content)
			}
		}
	}()
}

func (s *Service) SendTest(ctx context.Context) error {
	cfg, err := s.GetConfig(ctx)
	if err != nil {
		return err
	}
	if cfg.WebhookURL == "" {
		return errors.New("尚未配置 Webhook 推送地址")
	}
	if err := ValidateWebhookURL(cfg.WebhookURL); err != nil {
		return err
	}
	return s.dispatch(
		ctx,
		cfg,
		"test",
		"流匣运维告警通道测试成功",
		"这是一条来自流匣管理控制台的测试通知，说明当前推送通道已连通并可实时接收异常告警。",
	)
}

func (s *Service) dispatch(ctx context.Context, cfg Config, eventType, title, content string) error {
	u, err := url.Parse(cfg.WebhookURL)
	if err != nil {
		return ErrInvalidWebhookURL
	}
	// Resolve DNS at dispatch time as defense-in-depth against DNS rebinding SSRF
	if ips, err := net.DefaultResolver.LookupIPAddr(ctx, u.Hostname()); err == nil {
		for _, ip := range ips {
			if isBlockedIP(ip.IP) {
				s.recordHistory("webhook", eventType, title, content, "failed", "目标域名解析到内网地址，已拦截")
				return ErrInvalidWebhookURL
			}
		}
	}

	fullText := fmt.Sprintf("【流匣运维提醒】%s\n%s\n时间：%s", title, content, time.Now().In(time.FixedZone("CST", 8*3600)).Format("2006-01-02 15:04:05"))
	var payload any
	switch cfg.Provider {
	case "feishu":
		payload = map[string]any{
			"msg_type": "text",
			"content":  map[string]string{"text": fullText},
		}
	case "dingtalk", "wecom":
		payload = map[string]any{
			"msgtype": "text",
			"text":    map[string]string{"content": fullText},
		}
	default:
		payload = map[string]any{
			"source":    "liuxia-server",
			"eventType": eventType,
			"title":     title,
			"content":   content,
			"time":      time.Now().UTC().Format(time.RFC3339),
		}
	}
	raw, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.WebhookURL, bytes.NewReader(raw))
	if err != nil {
		s.recordHistory("webhook", eventType, title, content, "failed", err.Error())
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := s.client.Do(req)
	if err != nil {
		s.recordHistory("webhook", eventType, title, content, "failed", err.Error())
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := fmt.Sprintf("远端返回 HTTP %d", resp.StatusCode)
		s.recordHistory("webhook", eventType, title, content, "failed", msg)
		return errors.New(msg)
	}
	s.recordHistory("webhook", eventType, title, content, "sent", "")
	return nil
}

func (s *Service) recordHistory(channel, eventType, title, content, status, errMsg string) {
	if channel == "" {
		channel = "webhook"
	}
	_, _ = s.db.SQL().Exec(
		`INSERT INTO alert_history (channel, event_type, title, content, status, error_msg, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?);`,
		channel, eventType, title, content, status, errMsg, time.Now().UTC().Format(time.RFC3339),
	)
}

// DeleteHistoryItem removes a single alert/email history record by ID.
func (s *Service) DeleteHistoryItem(ctx context.Context, id int64) (bool, error) {
	if id <= 0 {
		return false, errors.New("记录编号无效")
	}
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM alert_history WHERE id = ?;`, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// DeleteHistoryBatch removes selected IDs or clears records by channel ("email" | "webhook" | "all").
func (s *Service) DeleteHistoryBatch(ctx context.Context, ids []int64, channel string) (int64, error) {
	if len(ids) > 0 {
		clean := make([]any, 0, min(len(ids), 200))
		placeholders := make([]string, 0, min(len(ids), 200))
		for _, id := range ids {
			if id <= 0 {
				continue
			}
			clean = append(clean, id)
			placeholders = append(placeholders, "?")
			if len(clean) >= 200 {
				break
			}
		}
		if len(clean) == 0 {
			return 0, nil
		}
		q := `DELETE FROM alert_history WHERE id IN (` + strings.Join(placeholders, ",") + `);`
		res, err := s.db.SQL().ExecContext(ctx, q, clean...)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		return n, nil
	}

	switch strings.ToLower(strings.TrimSpace(channel)) {
	case "email":
		res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM alert_history WHERE channel = 'email';`)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		return n, nil
	case "webhook":
		res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM alert_history WHERE channel = 'webhook' OR channel = '';`)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		return n, nil
	case "", "all":
		res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM alert_history;`)
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		return n, nil
	default:
		return 0, errors.New("不支持的通道筛选类型")
	}
}
