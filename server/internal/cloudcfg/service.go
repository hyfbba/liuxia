package cloudcfg

import (
	"context"
	"encoding/json"
	"errors"
	"path"
	"strings"
	"time"

	"github.com/liuxia/server/internal/store"
)

type Rule struct {
	ID           int64  `json:"id"`
	RuleName     string `json:"ruleName"`
	BrandPattern string `json:"brandPattern"`
	ModelPattern string `json:"modelPattern"`
	MinSDK       int    `json:"minSdk"`
	MaxSDK       int    `json:"maxSdk"`
	ConfigJSON   string `json:"configJson"`
	Priority     int    `json:"priority"`
	Enabled      bool   `json:"enabled"`
	UpdatedAt    string `json:"updatedAt"`
}

type MatchResult struct {
	MatchedRules []string       `json:"matchedRules"`
	Config       map[string]any `json:"config"`
}

var ErrNotFound = errors.New("云控规则不存在")

type Service struct {
	db *store.DB
}

func NewService(db *store.DB) *Service {
	return &Service{db: db}
}

func validateAndNormalizeRule(r *Rule) error {
	if strings.TrimSpace(r.RuleName) == "" {
		return errors.New("规则名称不能为空")
	}
	r.RuleName = strings.TrimSpace(r.RuleName)
	if strings.TrimSpace(r.BrandPattern) == "" {
		r.BrandPattern = "*"
	} else {
		r.BrandPattern = strings.TrimSpace(r.BrandPattern)
	}
	if strings.TrimSpace(r.ModelPattern) == "" {
		r.ModelPattern = "*"
	} else {
		r.ModelPattern = strings.TrimSpace(r.ModelPattern)
	}
	if r.MinSDK <= 0 {
		r.MinSDK = 21
	}
	if r.MaxSDK <= 0 {
		r.MaxSDK = 99
	}
	if r.MinSDK > r.MaxSDK {
		return errors.New("最小系统版本（minSdk）不能大于最大系统版本（maxSdk）")
	}
	if strings.TrimSpace(r.ConfigJSON) == "" {
		r.ConfigJSON = "{}"
	}
	var check map[string]any
	if err := json.Unmarshal([]byte(r.ConfigJSON), &check); err != nil {
		return errors.New("配置 JSON 格式无效")
	}
	if r.Priority <= 0 {
		r.Priority = 100
	}
	return nil
}

func (s *Service) Create(ctx context.Context, r Rule) (Rule, error) {
	if err := validateAndNormalizeRule(&r); err != nil {
		return Rule{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	en := 0
	if r.Enabled {
		en = 1
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO cloud_configs (rule_name, brand_pattern, model_pattern, min_sdk, max_sdk, config_json, priority, enabled, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		r.RuleName, r.BrandPattern, r.ModelPattern,
		r.MinSDK, r.MaxSDK, r.ConfigJSON, r.Priority, en, now,
	)
	if err != nil {
		return Rule{}, err
	}
	r.ID, _ = res.LastInsertId()
	r.UpdatedAt = now
	return r, nil
}

func (s *Service) List(ctx context.Context) ([]Rule, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, rule_name, brand_pattern, model_pattern, min_sdk, max_sdk, config_json, priority, enabled, updated_at
		 FROM cloud_configs ORDER BY priority ASC, id ASC;`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Rule
	for rows.Next() {
		var r Rule
		var en int
		if err := rows.Scan(&r.ID, &r.RuleName, &r.BrandPattern, &r.ModelPattern, &r.MinSDK, &r.MaxSDK, &r.ConfigJSON, &r.Priority, &en, &r.UpdatedAt); err != nil {
			return nil, err
		}
		r.Enabled = en != 0
		out = append(out, r)
	}
	if out == nil {
		out = []Rule{}
	}
	return out, rows.Err()
}

func (s *Service) Update(ctx context.Context, id int64, r Rule) (Rule, error) {
	if err := validateAndNormalizeRule(&r); err != nil {
		return Rule{}, err
	}
	en := 0
	if r.Enabled {
		en = 1
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE cloud_configs
		 SET rule_name=?, brand_pattern=?, model_pattern=?, min_sdk=?, max_sdk=?, config_json=?, priority=?, enabled=?, updated_at=?
		 WHERE id=?;`,
		r.RuleName, r.BrandPattern, r.ModelPattern,
		r.MinSDK, r.MaxSDK, r.ConfigJSON, r.Priority, en, now, id,
	)
	if err != nil {
		return Rule{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Rule{}, ErrNotFound
	}
	r.ID = id
	r.UpdatedAt = now
	return r, nil
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM cloud_configs WHERE id = ?;`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) Match(ctx context.Context, brand, model string, sdk int) (MatchResult, error) {
	rules, err := s.List(ctx)
	if err != nil {
		return MatchResult{}, err
	}
	res := MatchResult{
		MatchedRules: []string{},
		Config:       map[string]any{},
	}
	lBrand := strings.ToLower(strings.TrimSpace(brand))
	lModel := strings.ToLower(strings.TrimSpace(model))

	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		if sdk > 0 && (sdk < r.MinSDK || sdk > r.MaxSDK) {
			continue
		}
		if !wildcardMatch(strings.ToLower(r.BrandPattern), lBrand) {
			continue
		}
		if !wildcardMatch(strings.ToLower(r.ModelPattern), lModel) {
			continue
		}
		var cfg map[string]any
		if err := json.Unmarshal([]byte(r.ConfigJSON), &cfg); err == nil {
			for k, v := range cfg {
				// Rules are ordered by priority ASC (smaller number = higher precedence); never let lower-priority rules overwrite.
				if _, exists := res.Config[k]; !exists {
					res.Config[k] = v
				}
			}
			res.MatchedRules = append(res.MatchedRules, r.RuleName)
		}
	}
	return res, nil
}

func wildcardMatch(pattern, value string) bool {
	if pattern == "" || pattern == "*" {
		return true
	}
	normPat := strings.ReplaceAll(pattern, "/", "_")
	normVal := strings.ReplaceAll(value, "/", "_")
	ok, err := path.Match(normPat, normVal)
	if err != nil {
		return strings.Contains(value, strings.Trim(pattern, "*"))
	}
	return ok
}
