package announcements

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/liuxia/server/internal/store"
)

var ErrNotFound = errors.New("公告不存在")

type Announcement struct {
	ID            int64  `json:"id"`
	Title         string `json:"title"`
	Content       string `json:"content"`
	Level         string `json:"level"` // info, warning, urgent
	TargetVersion string `json:"targetVersion"`
	Enabled       bool   `json:"enabled"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type Service struct {
	db *store.DB
}

func NewService(db *store.DB) *Service {
	return &Service{db: db}
}

func (s *Service) List(ctx context.Context, enabledOnly bool) ([]Announcement, error) {
	q := `SELECT id, title, content, level, target_version, enabled, created_at, updated_at FROM announcements`
	if enabledOnly {
		q += ` WHERE enabled = 1`
	}
	q += ` ORDER BY id DESC LIMIT 50;`
	rows, err := s.db.SQL().QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Announcement
	for rows.Next() {
		var a Announcement
		var en int
		if err := rows.Scan(&a.ID, &a.Title, &a.Content, &a.Level, &a.TargetVersion, &en, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.Enabled = en != 0
		out = append(out, a)
	}
	if out == nil {
		out = []Announcement{}
	}
	return out, rows.Err()
}

func (s *Service) Create(ctx context.Context, in Announcement) (Announcement, error) {
	in.Title = strings.TrimSpace(in.Title)
	in.Content = strings.TrimSpace(in.Content)
	if in.Title == "" || in.Content == "" {
		return Announcement{}, errors.New("公告标题和内容不能为空")
	}
	in.Level = normalizeLevel(in.Level)
	in.TargetVersion = strings.TrimSpace(in.TargetVersion)
	now := time.Now().UTC().Format(time.RFC3339)
	en := 0
	if in.Enabled {
		en = 1
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO announcements (title, content, level, target_version, enabled, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?);`,
		in.Title, in.Content, in.Level, in.TargetVersion, en, now, now,
	)
	if err != nil {
		return Announcement{}, err
	}
	in.ID, _ = res.LastInsertId()
	in.CreatedAt = now
	in.UpdatedAt = now
	return in, nil
}

func (s *Service) Update(ctx context.Context, id int64, in Announcement) (Announcement, error) {
	in.Title = strings.TrimSpace(in.Title)
	in.Content = strings.TrimSpace(in.Content)
	if in.Title == "" || in.Content == "" {
		return Announcement{}, errors.New("公告标题和内容不能为空")
	}
	in.Level = normalizeLevel(in.Level)
	in.TargetVersion = strings.TrimSpace(in.TargetVersion)
	now := time.Now().UTC().Format(time.RFC3339)
	en := 0
	if in.Enabled {
		en = 1
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE announcements SET title = ?, content = ?, level = ?, target_version = ?, enabled = ?, updated_at = ? WHERE id = ?;`,
		in.Title, in.Content, in.Level, in.TargetVersion, en, now, id,
	)
	if err != nil {
		return Announcement{}, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return Announcement{}, ErrNotFound
	}
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT created_at FROM announcements WHERE id = ?;`, id).Scan(&in.CreatedAt)
	in.ID = id
	in.UpdatedAt = now
	return in, nil
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM announcements WHERE id = ?;`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) CountActive(ctx context.Context) int64 {
	var c int64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM announcements WHERE enabled = 1;`).Scan(&c)
	return c
}

func normalizeLevel(l string) string {
	switch strings.ToLower(strings.TrimSpace(l)) {
	case "warning", "urgent":
		return strings.ToLower(strings.TrimSpace(l))
	default:
		return "info"
	}
}
