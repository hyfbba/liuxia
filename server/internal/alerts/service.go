package alerts

import (
	"bytes"
	"context"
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
	Enabled         bool   `json:"enabled"`
	Provider        string `json:"provider"` // feishu | dingtalk | wecom | generic
	WebhookURL      string `json:"webhookUrl"`
	NotifyCrash     bool   `json:"notifyCrash"`
	NotifyLoginFail bool   `json:"notifyLoginFail"`
	NotifyFeedback  bool   `json:"notifyFeedback"`
	NotifyRelay     bool   `json:"notifyRelay"`
	UpdatedAt       string `json:"updatedAt"`
}

type HistoryItem struct {
	ID        int64  `json:"id"`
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

func (s *Service) GetConfig(ctx context.Context) (Config, error) {
	var c Config
	var en, nc, nl, nf, nr int
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT enabled, provider, webhook_url, notify_crash, notify_login_fail, notify_feedback, notify_relay, updated_at
		 FROM alert_configs WHERE id = 1;`,
	).Scan(&en, &c.Provider, &c.WebhookURL, &nc, &nl, &nf, &nr, &c.UpdatedAt)
	c.Enabled = en != 0
	c.NotifyCrash = nc != 0
	c.NotifyLoginFail = nl != 0
	c.NotifyFeedback = nf != 0
	c.NotifyRelay = nr != 0
	return c, err
}

func (s *Service) UpdateConfig(ctx context.Context, in Config) (Config, error) {
	in.WebhookURL = strings.TrimSpace(in.WebhookURL)
	if in.Enabled && in.WebhookURL == "" {
		return Config{}, errors.New("开启异常推送前请先填写有效的 Webhook 地址")
	}
	if err := ValidateWebhookURL(in.WebhookURL); err != nil {
		return Config{}, err
	}
	in.Provider = normalizeProvider(in.Provider)
	in.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	b2i := func(b bool) int {
		if b {
			return 1
		}
		return 0
	}
	_, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE alert_configs
		 SET enabled = ?, provider = ?, webhook_url = ?, notify_crash = ?, notify_login_fail = ?, notify_feedback = ?, notify_relay = ?, updated_at = ?
		 WHERE id = 1;`,
		b2i(in.Enabled), in.Provider, in.WebhookURL,
		b2i(in.NotifyCrash), b2i(in.NotifyLoginFail), b2i(in.NotifyFeedback), b2i(in.NotifyRelay),
		in.UpdatedAt,
	)
	return in, err
}

func (s *Service) ListHistory(ctx context.Context, limit int) ([]HistoryItem, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, event_type, title, content, status, error_msg, created_at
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
		if err := rows.Scan(&h.ID, &h.EventType, &h.Title, &h.Content, &h.Status, &h.ErrorMsg, &h.CreatedAt); err == nil {
			out = append(out, h)
		}
	}
	return out, nil
}

func (s *Service) NotifyAsync(eventType, title, content string) {
	if s == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cfg, err := s.GetConfig(ctx)
		if err != nil || !cfg.Enabled || cfg.WebhookURL == "" {
			return
		}
		switch eventType {
		case "crash":
			if !cfg.NotifyCrash {
				return
			}
		case "login_fail":
			if !cfg.NotifyLoginFail {
				return
			}
		case "feedback":
			if !cfg.NotifyFeedback {
				return
			}
		case "relay":
			if !cfg.NotifyRelay {
				return
			}
		}
		// Cooldown: at most 1 push per event type every 20 seconds to prevent alert storms
		s.mu.Lock()
		if prev, ok := s.lastSentByEv[eventType]; ok && time.Since(prev) < 20*time.Second {
			s.mu.Unlock()
			return
		}
		s.lastSentByEv[eventType] = time.Now()
		s.mu.Unlock()

		_ = s.dispatch(ctx, cfg, eventType, title, content)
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
				s.recordHistory(eventType, title, content, "failed", "目标域名解析到内网地址，已拦截")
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
		s.recordHistory(eventType, title, content, "failed", err.Error())
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := s.client.Do(req)
	if err != nil {
		s.recordHistory(eventType, title, content, "failed", err.Error())
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := fmt.Sprintf("远端返回 HTTP %d", resp.StatusCode)
		s.recordHistory(eventType, title, content, "failed", msg)
		return errors.New(msg)
	}
	s.recordHistory(eventType, title, content, "sent", "")
	return nil
}

func (s *Service) recordHistory(eventType, title, content, status, errMsg string) {
	_, _ = s.db.SQL().Exec(
		`INSERT INTO alert_history (event_type, title, content, status, error_msg, created_at)
		 VALUES (?, ?, ?, ?, ?, ?);`,
		eventType, title, content, status, errMsg, time.Now().UTC().Format(time.RFC3339),
	)
}
