package feedback

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/liuxia/server/internal/store"
)

var (
	ErrInvalidInput = errors.New("反馈内容不能为空且须在 1000 字以内")
	ErrNotFound     = errors.New("未找到该反馈工单")
)

type Item struct {
	ID          int64  `json:"id"`
	Category    string `json:"category"`
	Content     string `json:"content"`
	Contact     string `json:"contact"`
	ClientType  string `json:"clientType"`
	AppVersion  string `json:"appVersion"`
	DeviceModel string `json:"deviceModel"`
	IP          string `json:"ip"`
	Province    string `json:"province"`
	Status      string `json:"status"`
	AdminReply  string `json:"adminReply"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

type CreateInput struct {
	Category    string `json:"category"`
	Content     string `json:"content"`
	Contact     string `json:"contact"`
	ClientType  string `json:"clientType"`
	AppVersion  string `json:"appVersion"`
	DeviceModel string `json:"deviceModel"`
	IP          string `json:"-"`
	Province    string `json:"-"`
}

type Service struct {
	db *store.DB
}

func NewService(db *store.DB) *Service {
	return &Service{db: db}
}

func clipRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

func normalizeCategory(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "bug", "feature", "experience", "other":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "experience"
	}
}

func normalizeStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "open", "reviewing", "resolved", "closed":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "open"
	}
}

func (s *Service) Create(ctx context.Context, in CreateInput) (Item, error) {
	content := clipRunes(in.Content, 1000)
	if len([]rune(content)) < 2 {
		return Item{}, ErrInvalidInput
	}
	cat := normalizeCategory(in.Category)
	contact := clipRunes(in.Contact, 120)
	clientType := clipRunes(strings.ToLower(in.ClientType), 24)
	if clientType == "" {
		clientType = "desktop"
	}
	appVer := clipRunes(in.AppVersion, 32)
	model := clipRunes(in.DeviceModel, 64)
	ip := clipRunes(in.IP, 64)
	prov := clipRunes(in.Province, 32)
	if prov == "" {
		prov = "解析中"
	}
	now := time.Now().UTC().Format(time.RFC3339)

	res, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO user_feedback (category, content, contact, client_type, app_version, device_model, ip, province, status, admin_reply, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?);`,
		cat, content, contact, clientType, appVer, model, ip, prov, now, now,
	)
	if err != nil {
		return Item{}, err
	}
	id, _ := res.LastInsertId()
	return Item{
		ID:          id,
		Category:    cat,
		Content:     content,
		Contact:     contact,
		ClientType:  clientType,
		AppVersion:  appVer,
		DeviceModel: model,
		IP:          ip,
		Province:    prov,
		Status:      "open",
		AdminReply:  "",
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

func (s *Service) List(ctx context.Context, statusFilter string, limit int) ([]Item, error) {
	if limit <= 0 || limit > 300 {
		limit = 120
	}
	st := strings.ToLower(strings.TrimSpace(statusFilter))
	var rows *sql.Rows
	var err error
	if st != "" && st != "all" {
		rows, err = s.db.SQL().QueryContext(
			ctx,
			`SELECT id, category, content, contact, client_type, app_version, device_model, ip, province, status, admin_reply, created_at, updated_at
			 FROM user_feedback WHERE status = ? ORDER BY id DESC LIMIT ?;`,
			normalizeStatus(st), limit,
		)
	} else {
		rows, err = s.db.SQL().QueryContext(
			ctx,
			`SELECT id, category, content, contact, client_type, app_version, device_model, ip, province, status, admin_reply, created_at, updated_at
			 FROM user_feedback ORDER BY id DESC LIMIT ?;`,
			limit,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Item, 0)
	for rows.Next() {
		var it Item
		if err := rows.Scan(
			&it.ID, &it.Category, &it.Content, &it.Contact, &it.ClientType,
			&it.AppVersion, &it.DeviceModel, &it.IP, &it.Province,
			&it.Status, &it.AdminReply, &it.CreatedAt, &it.UpdatedAt,
		); err == nil {
			out = append(out, it)
		}
	}
	return out, nil
}

func (s *Service) Update(ctx context.Context, id int64, status, adminReply string) (Item, error) {
	var cur Item
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, category, content, contact, client_type, app_version, device_model, ip, province, status, admin_reply, created_at, updated_at
		 FROM user_feedback WHERE id = ?;`,
		id,
	).Scan(
		&cur.ID, &cur.Category, &cur.Content, &cur.Contact, &cur.ClientType,
		&cur.AppVersion, &cur.DeviceModel, &cur.IP, &cur.Province,
		&cur.Status, &cur.AdminReply, &cur.CreatedAt, &cur.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Item{}, ErrNotFound
	}
	if err != nil {
		return Item{}, err
	}
	if strings.TrimSpace(status) != "" {
		cur.Status = normalizeStatus(status)
	}
	cur.AdminReply = clipRunes(adminReply, 500)
	cur.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.SQL().ExecContext(
		ctx,
		`UPDATE user_feedback SET status = ?, admin_reply = ?, updated_at = ? WHERE id = ?;`,
		cur.Status, cur.AdminReply, cur.UpdatedAt, id,
	)
	return cur, err
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM user_feedback WHERE id = ?;`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) CountOpen(ctx context.Context) int64 {
	var n int64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM user_feedback WHERE status IN ('open','reviewing');`).Scan(&n)
	return n
}
