package release

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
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
	ErrNotFound     = errors.New("release not found")
	safeTokenRegexp = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,32}$`)
)

type Service struct {
	db      *store.DB
	baseDir string
}

type CreateInput struct {
	VersionName    string
	VersionCode    int
	ABI            string
	Channel        string
	Changelog      string
	MinOSSDK       int
	ForceUpdate    bool
	RolloutPercent int
	TargetModels   []string
	Status         string
}

type UpdateMetaInput struct {
	Changelog      *string  `json:"changelog"`
	ForceUpdate    *bool    `json:"forceUpdate"`
	RolloutPercent *int     `json:"rolloutPercent"`
	TargetModels   []string `json:"targetModels"`
	Status         *string  `json:"status"`
}

func NewService(db *store.DB, baseDir string) *Service {
	_ = os.MkdirAll(baseDir, 0o750)
	return &Service{db: db, baseDir: baseDir}
}

func (s *Service) Create(ctx context.Context, in CreateInput, fileReader io.Reader) (Release, error) {
	versionName := strings.TrimSpace(in.VersionName)
	if versionName == "" || in.VersionCode <= 0 {
		return Release{}, errors.New("版本号与版本编码必填且大于 0")
	}
	if !safeTokenRegexp.MatchString(versionName) {
		return Release{}, errors.New("版本号仅允许字母、数字、点、横线与下划线")
	}
	in.VersionName = versionName
	abi := NormalizeABI(in.ABI)
	channel := strings.TrimSpace(in.Channel)
	if channel == "" {
		channel = "stable"
	}
	if !safeTokenRegexp.MatchString(channel) || !safeTokenRegexp.MatchString(abi) {
		return Release{}, errors.New("发布通道或架构标识包含非法字符")
	}
	if in.MinOSSDK <= 0 {
		in.MinOSSDK = 26
	}
	if in.RolloutPercent < 0 {
		in.RolloutPercent = 0
	}
	if in.RolloutPercent > 100 {
		in.RolloutPercent = 100
	}
	status := strings.TrimSpace(in.Status)
	if status != "draft" && status != "disabled" {
		status = "published"
	}

	safeName := filepath.Base(fmt.Sprintf("liuxia-%d-%s-%s.apk", in.VersionCode, abi, channel))
	destPath := filepath.Join(s.baseDir, safeName)
	absBase, _ := filepath.Abs(s.baseDir)
	absDest, _ := filepath.Abs(destPath)
	if !strings.HasPrefix(absDest, absBase+string(os.PathSeparator)) {
		return Release{}, errors.New("安装包目标路径非法")
	}
	outFile, err := os.CreateTemp(s.baseDir, ".release-*.uploading")
	if err != nil {
		return Release{}, fmt.Errorf("create apk file: %w", err)
	}
	tmpPath := outFile.Name()
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(outFile, hasher), fileReader)
	closeErr := outFile.Close()
	if copyErr != nil || closeErr != nil || written == 0 {
		_ = os.Remove(tmpPath)
		if copyErr != nil {
			return Release{}, copyErr
		}
		if closeErr != nil {
			return Release{}, closeErr
		}
		return Release{}, errors.New("安装包文件为空")
	}
	_, statErr := os.Stat(destPath)
	existedBefore := statErr == nil

	sumHex := hex.EncodeToString(hasher.Sum(nil))
	modelsJSON, _ := json.Marshal(in.TargetModels)
	if in.TargetModels == nil {
		modelsJSON = []byte("[]")
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.SQL().BeginTx(ctx, nil)
	if err != nil {
		_ = os.Remove(tmpPath)
		return Release{}, err
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO app_releases (
			version_name, version_code, abi, channel, file_path, file_size, sha256,
			changelog, min_os_sdk, force_update, rollout_percent, target_models_json, status, download_count, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
		ON CONFLICT(version_code, abi, channel) DO UPDATE SET
			version_name=excluded.version_name,
			file_path=excluded.file_path,
			file_size=excluded.file_size,
			sha256=excluded.sha256,
			changelog=excluded.changelog,
			min_os_sdk=excluded.min_os_sdk,
			force_update=excluded.force_update,
			rollout_percent=excluded.rollout_percent,
			target_models_json=excluded.target_models_json,
			status=excluded.status,
			created_at=excluded.created_at;`,
		in.VersionName, in.VersionCode, abi, channel, safeName, written, sumHex,
		in.Changelog, in.MinOSSDK, boolToInt(in.ForceUpdate), in.RolloutPercent, string(modelsJSON), status, now,
	)
	if err != nil {
		_ = tx.Rollback()
		_ = os.Remove(tmpPath)
		return Release{}, err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = tx.Rollback()
		_ = os.Remove(tmpPath)
		return Release{}, err
	}
	if err := tx.Commit(); err != nil {
		if !existedBefore {
			_ = os.Remove(destPath)
		}
		return Release{}, err
	}
	var id int64
	if err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id FROM app_releases WHERE version_code=? AND abi=? AND channel=?;`,
		in.VersionCode, abi, channel,
	).Scan(&id); err != nil {
		return Release{}, err
	}
	return s.GetByID(ctx, id)
}

func (s *Service) List(ctx context.Context, publishedOnly bool) ([]Release, error) {
	query := `SELECT id, version_name, version_code, abi, channel, file_path, file_size, sha256,
		changelog, min_os_sdk, force_update, rollout_percent, target_models_json, status, download_count, created_at
		FROM app_releases`
	if publishedOnly {
		query += ` WHERE status = 'published'`
	}
	query += ` ORDER BY version_code DESC, id DESC;`

	rows, err := s.db.SQL().QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Release
	for rows.Next() {
		r, err := scanRelease(rows)
		if err != nil {
			return nil, err
		}
		r.DownloadURL = fmt.Sprintf("/api/v1/public/releases/%d/download", r.ID)
		out = append(out, r)
	}
	if out == nil {
		out = []Release{}
	}
	return out, rows.Err()
}

func (s *Service) GetByID(ctx context.Context, id int64) (Release, error) {
	row := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, version_name, version_code, abi, channel, file_path, file_size, sha256,
			changelog, min_os_sdk, force_update, rollout_percent, target_models_json, status, download_count, created_at
		 FROM app_releases WHERE id = ?;`,
		id,
	)
	r, err := scanRelease(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Release{}, ErrNotFound
	}
	if err == nil {
		r.DownloadURL = fmt.Sprintf("/api/v1/public/releases/%d/download", r.ID)
	}
	return r, err
}

func (s *Service) LatestPublic(ctx context.Context, abi string) (Release, error) {
	all, err := s.List(ctx, true)
	if err != nil {
		return Release{}, err
	}
	explicitABI := strings.TrimSpace(abi) != ""
	wantABI := NormalizeABI(abi)
	pickBest := func(minRollout int) (Release, bool) {
		var best *Release
		bestRank := -1
		for i := range all {
			r := all[i]
			if r.Channel != "stable" || r.RolloutPercent < minRollout {
				continue
			}
			rank := 0
			if r.ABI == wantABI {
				rank = 2
			} else if r.ABI == "universal" {
				rank = 1
			}
			if explicitABI && rank == 0 {
				continue
			}
			compatCur := rank > 0
			compatBest := bestRank > 0
			if best == nil ||
				(compatCur && !compatBest) ||
				(compatCur == compatBest && (r.VersionCode > best.VersionCode || (r.VersionCode == best.VersionCode && rank > bestRank))) {
				cp := r
				best = &cp
				bestRank = rank
			}
		}
		if best == nil {
			return Release{}, false
		}
		best.DownloadURL = "/dl/latest?abi=" + best.ABI
		return *best, true
	}
	if r, ok := pickBest(100); ok {
		return r, nil
	}
	if r, ok := pickBest(1); ok {
		return r, nil
	}
	return Release{}, ErrNotFound
}

func (s *Service) CheckUpdate(ctx context.Context, q CheckQuery) (*Release, error) {
	all, err := s.List(ctx, true)
	if err != nil {
		return nil, err
	}
	matched := MatchUpdate(all, q)
	if matched != nil {
		matched.DownloadURL = fmt.Sprintf("/api/v1/public/releases/%d/download", matched.ID)
	}
	return matched, nil
}

func (s *Service) UpdateMeta(ctx context.Context, id int64, in UpdateMetaInput) (Release, error) {
	cur, err := s.GetByID(ctx, id)
	if err != nil {
		return Release{}, err
	}
	if in.Changelog != nil {
		cur.Changelog = *in.Changelog
	}
	if in.ForceUpdate != nil {
		cur.ForceUpdate = *in.ForceUpdate
	}
	if in.RolloutPercent != nil {
		p := *in.RolloutPercent
		if p < 0 {
			p = 0
		}
		if p > 100 {
			p = 100
		}
		cur.RolloutPercent = p
	}
	if in.TargetModels != nil {
		cur.TargetModels = in.TargetModels
	}
	if in.Status != nil {
		switch *in.Status {
		case "published", "draft", "disabled":
			cur.Status = *in.Status
		}
	}
	modelsJSON, _ := json.Marshal(cur.TargetModels)
	_, err = s.db.SQL().ExecContext(
		ctx,
		`UPDATE app_releases SET changelog=?, force_update=?, rollout_percent=?, target_models_json=?, status=? WHERE id=?;`,
		cur.Changelog, boolToInt(cur.ForceUpdate), cur.RolloutPercent, string(modelsJSON), cur.Status, id,
	)
	if err != nil {
		return Release{}, err
	}
	return s.GetByID(ctx, id)
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	cur, err := s.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if _, err := s.db.SQL().ExecContext(ctx, `DELETE FROM app_releases WHERE id = ?;`, id); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(s.baseDir, filepath.Base(cur.FilePath)))
	return nil
}

func (s *Service) IncrementDownload(ctx context.Context, id int64) {
	_, _ = s.db.SQL().ExecContext(ctx, `UPDATE app_releases SET download_count = download_count + 1 WHERE id = ?;`, id)
}

func (s *Service) FileAbsPath(r Release) string {
	return filepath.Join(s.baseDir, filepath.Base(r.FilePath))
}

func (s *Service) TotalDownloads(ctx context.Context) int64 {
	var total sql.NullInt64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COALESCE(SUM(download_count), 0) FROM app_releases;`).Scan(&total)
	return total.Int64
}

type scanner interface {
	Scan(dest ...any) error
}

func scanRelease(sc scanner) (Release, error) {
	var r Release
	var forceInt int
	var modelsRaw string
	err := sc.Scan(
		&r.ID, &r.VersionName, &r.VersionCode, &r.ABI, &r.Channel, &r.FilePath, &r.FileSize, &r.SHA256,
		&r.Changelog, &r.MinOSSDK, &forceInt, &r.RolloutPercent, &modelsRaw, &r.Status, &r.DownloadCount, &r.CreatedAt,
	)
	if err != nil {
		return Release{}, err
	}
	r.ForceUpdate = forceInt != 0
	if err := json.Unmarshal([]byte(modelsRaw), &r.TargetModels); err != nil || r.TargetModels == nil {
		r.TargetModels = []string{}
	}
	return r, nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
