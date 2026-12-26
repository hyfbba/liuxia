package resources

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/liuxia/server/internal/store"
)

var (
	ErrNotFound    = errors.New("resource pack not found")
	safeKeyPattern = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,64}$`)
	safeExtPattern = regexp.MustCompile(`^\.[a-zA-Z0-9]{1,15}$`)
)

type Pack struct {
	ID            int64  `json:"id"`
	PackKey       string `json:"packKey"`
	Name          string `json:"name"`
	Category      string `json:"category"`
	Version       string `json:"version"`
	FilePath      string `json:"-"`
	FileSize      int64  `json:"fileSize"`
	SHA256        string `json:"sha256"`
	Enabled       bool   `json:"enabled"`
	DownloadCount int64  `json:"downloadCount"`
	DownloadURL   string `json:"downloadUrl"`
	UpdatedAt     string `json:"updatedAt"`
}

type UpsertInput struct {
	PackKey  string
	Name     string
	Category string
	Version  string
	Enabled  bool
}

type Service struct {
	db      *store.DB
	baseDir string
}

func NewService(db *store.DB, baseDir string) *Service {
	_ = os.MkdirAll(baseDir, 0o750)
	return &Service{db: db, baseDir: baseDir}
}

func (s *Service) Upsert(ctx context.Context, in UpsertInput, fileReader io.Reader, origFilename string) (Pack, error) {
	key := strings.TrimSpace(in.PackKey)
	if !safeKeyPattern.MatchString(key) {
		return Pack{}, errors.New("资源标识仅允许字母、数字、点、横线与下划线")
	}
	if strings.TrimSpace(in.Name) == "" {
		return Pack{}, errors.New("资源名称不能为空")
	}
	cat := strings.TrimSpace(in.Category)
	if cat == "" {
		cat = "ocr"
	}
	ver := strings.TrimSpace(in.Version)
	if ver == "" {
		ver = "1.0.0"
	}
	if !safeKeyPattern.MatchString(ver) {
		return Pack{}, errors.New("资源版本号仅允许字母、数字、点、横线与下划线")
	}

	ext := filepath.Ext(filepath.Base(origFilename))
	if !safeExtPattern.MatchString(ext) {
		ext = ""
	}
	safeFile := filepath.Base(fmt.Sprintf("%s-%s%s", key, ver, ext))
	destPath := filepath.Join(s.baseDir, safeFile)
	absBase, _ := filepath.Abs(s.baseDir)
	absDest, _ := filepath.Abs(destPath)
	if !strings.HasPrefix(absDest, absBase+string(os.PathSeparator)) {
		return Pack{}, errors.New("资源文件目标路径非法")
	}

	var oldFilePath string
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT file_path FROM resource_packs WHERE pack_key = ?;`, key).Scan(&oldFilePath)

	out, err := os.CreateTemp(s.baseDir, ".resource-*.uploading")
	if err != nil {
		return Pack{}, err
	}
	tmpPath := out.Name()
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(out, hasher), fileReader)
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil || written == 0 {
		_ = os.Remove(tmpPath)
		if copyErr != nil {
			return Pack{}, copyErr
		}
		if closeErr != nil {
			return Pack{}, closeErr
		}
		return Pack{}, errors.New("资源文件为空")
	}
	sumHex := hex.EncodeToString(hasher.Sum(nil))
	now := time.Now().UTC().Format(time.RFC3339)
	enabledInt := 0
	if in.Enabled {
		enabledInt = 1
	}

	tx, err := s.db.SQL().BeginTx(ctx, nil)
	if err != nil {
		_ = os.Remove(tmpPath)
		return Pack{}, err
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO resource_packs (pack_key, name, category, version, file_path, file_size, sha256, enabled, download_count, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
		 ON CONFLICT(pack_key) DO UPDATE SET
			name=excluded.name,
			category=excluded.category,
			version=excluded.version,
			file_path=excluded.file_path,
			file_size=excluded.file_size,
			sha256=excluded.sha256,
			enabled=excluded.enabled,
			updated_at=excluded.updated_at;`,
		key, strings.TrimSpace(in.Name), cat, ver, safeFile, written, sumHex, enabledInt, now,
	)
	if err != nil {
		_ = tx.Rollback()
		_ = os.Remove(tmpPath)
		return Pack{}, err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = tx.Rollback()
		_ = os.Remove(tmpPath)
		return Pack{}, err
	}
	if err := tx.Commit(); err != nil {
		if oldFilePath == "" || filepath.Base(oldFilePath) != safeFile {
			_ = os.Remove(destPath)
		}
		return Pack{}, err
	}
	if oldFilePath != "" && filepath.Base(oldFilePath) != safeFile {
		_ = os.Remove(filepath.Join(s.baseDir, filepath.Base(oldFilePath)))
	}
	return s.GetByKey(ctx, key)
}

func (s *Service) List(ctx context.Context, enabledOnly bool) ([]Pack, error) {
	query := `SELECT id, pack_key, name, category, version, file_path, file_size, sha256, enabled, download_count, updated_at
		FROM resource_packs`
	if enabledOnly {
		query += ` WHERE enabled = 1`
	}
	query += ` ORDER BY updated_at DESC, id DESC;`

	rows, err := s.db.SQL().QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Pack
	for rows.Next() {
		var p Pack
		var en int
		if err := rows.Scan(&p.ID, &p.PackKey, &p.Name, &p.Category, &p.Version, &p.FilePath, &p.FileSize, &p.SHA256, &en, &p.DownloadCount, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.Enabled = en != 0
		p.DownloadURL = "/api/v1/client/resources/" + p.PackKey + "/download"
		out = append(out, p)
	}
	if out == nil {
		out = []Pack{}
	}
	return out, rows.Err()
}

func (s *Service) GetByKey(ctx context.Context, key string) (Pack, error) {
	var p Pack
	var en int
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, pack_key, name, category, version, file_path, file_size, sha256, enabled, download_count, updated_at
		 FROM resource_packs WHERE pack_key = ?;`,
		key,
	).Scan(&p.ID, &p.PackKey, &p.Name, &p.Category, &p.Version, &p.FilePath, &p.FileSize, &p.SHA256, &en, &p.DownloadCount, &p.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Pack{}, ErrNotFound
	}
	if err == nil {
		p.Enabled = en != 0
		p.DownloadURL = "/api/v1/client/resources/" + p.PackKey + "/download"
	}
	return p, err
}

func (s *Service) SetEnabled(ctx context.Context, key string, enabled bool) (Pack, error) {
	en := 0
	if enabled {
		en = 1
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE resource_packs SET enabled = ?, updated_at = ? WHERE pack_key = ?;`,
		en, time.Now().UTC().Format(time.RFC3339), key,
	)
	if err != nil {
		return Pack{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Pack{}, ErrNotFound
	}
	return s.GetByKey(ctx, key)
}

func (s *Service) Delete(ctx context.Context, key string) error {
	p, err := s.GetByKey(ctx, key)
	if err != nil {
		return err
	}
	if _, err := s.db.SQL().ExecContext(ctx, `DELETE FROM resource_packs WHERE pack_key = ?;`, key); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(s.baseDir, filepath.Base(p.FilePath)))
	return nil
}

func (s *Service) IncrementDownload(ctx context.Context, key string) {
	_, _ = s.db.SQL().ExecContext(ctx, `UPDATE resource_packs SET download_count = download_count + 1 WHERE pack_key = ?;`, key)
}

func (s *Service) FileAbsPath(p Pack) string {
	return filepath.Join(s.baseDir, filepath.Base(p.FilePath))
}
