package analytics

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/liuxia/server/internal/store"
)

var (
	ErrNotFound         = errors.New("visit record not found")
	ErrInvalidClearMode = errors.New("invalid cleanup mode")
)

type ClearOptions struct {
	Mode          string `json:"mode"`
	OlderThanDays int    `json:"olderThanDays"`
	IP            string `json:"ip"`
	ClearGeoCache bool   `json:"clearGeoCache"`
}

type GeoInfo struct {
	Country  string `json:"country"`
	Province string `json:"province"`
	City     string `json:"city"`
	ISP      string `json:"isp"`
}

type DailyPoint struct {
	Date           string `json:"date"`
	UniqueVisitors int64  `json:"uniqueVisitors"`
	TotalEvents    int64  `json:"totalEvents"`
	Downloads      int64  `json:"downloads"`
}

type ProvinceStat struct {
	Province       string  `json:"province"`
	UniqueVisitors int64   `json:"uniqueVisitors"`
	Events         int64   `json:"events"`
	SharePercent   float64 `json:"sharePercent"`
}

type BreakdownItem struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Count int64  `json:"count"`
}

type RecentVisit struct {
	ID         int64  `json:"id"`
	IP         string `json:"ip"`
	Country    string `json:"country"`
	Province   string `json:"province"`
	City       string `json:"city"`
	ISP        string `json:"isp"`
	EventType  string `json:"eventType"`
	ClientType string `json:"clientType"`
	AppVersion string `json:"appVersion"`
	Path       string `json:"path"`
	CreatedAt  string `json:"createdAt"`
}

type Summary struct {
	TotalUniqueUsers int64 `json:"totalUniqueUsers"`
	TodayUniqueUsers int64 `json:"todayUniqueUsers"`
	WeekUniqueUsers  int64 `json:"weekUniqueUsers"`
	TotalEvents      int64 `json:"totalEvents"`
	TodayEvents      int64 `json:"todayEvents"`
	ProvinceCount    int64 `json:"provinceCount"`
}

type Overview struct {
	Summary       Summary         `json:"summary"`
	DailyTrend    []DailyPoint    `json:"dailyTrend"`
	ProvinceStats []ProvinceStat  `json:"provinceStats"`
	ClientStats   []BreakdownItem `json:"clientStats"`
	EventStats    []BreakdownItem `json:"eventStats"`
	RecentVisits  []RecentVisit   `json:"recentVisits"`
}

type Service struct {
	db         *store.DB
	httpClient *http.Client
	mu         sync.RWMutex
	memCache   map[string]GeoInfo
	inflight   map[string]bool
	disableNet bool
}

func NewService(db *store.DB) *Service {
	return &Service{
		db: db,
		httpClient: &http.Client{
			Timeout: 3 * time.Second,
		},
		memCache: make(map[string]GeoInfo),
		inflight: make(map[string]bool),
	}
}

// DisableRemoteGeoLookup is used by unit tests so tests never perform external network calls.
func (s *Service) DisableRemoteGeoLookup() {
	s.mu.Lock()
	s.disableNet = true
	s.mu.Unlock()
}

func (s *Service) RecordEvent(ip, userAgent, eventType, clientType, appVersion, path, visitorSeed string) {
	if s == nil || s.db == nil {
		return
	}
	cleanIP := strings.TrimSpace(ip)
	if cleanIP == "" {
		cleanIP = "0.0.0.0"
	}
	seed := strings.TrimSpace(visitorSeed)
	if seed == "" {
		seed = cleanIP + "|" + strings.TrimSpace(userAgent)
	}
	sum := sha256.Sum256([]byte(seed))
	visitorHash := hex.EncodeToString(sum[:8])

	if clientType == "" {
		clientType = inferClientType(userAgent)
	}
	if eventType == "" {
		eventType = "web_visit"
	}

	geo, cached := s.lookupCachedGeo(cleanIP)
	if !cached {
		geo = GeoInfo{Country: "中国", Province: "解析中", City: "", ISP: ""}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.SQL().Exec(
		`INSERT INTO usage_events (visitor_hash, ip, country, province, city, isp, event_type, client_type, app_version, path, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		visitorHash, cleanIP, geo.Country, geo.Province, geo.City, geo.ISP,
		trimMax(eventType, 32), trimMax(clientType, 24), trimMax(appVersion, 32), trimMax(path, 128), now,
	)

	if !cached {
		s.resolveGeoAsync(cleanIP)
	}
}

func (s *Service) Summary(ctx context.Context) Summary {
	var out Summary
	now := time.Now().UTC()
	todayPrefix := now.Format("2006-01-02")
	weekCutoff := now.AddDate(0, 0, -6).Format("2006-01-02") + "T00:00:00Z"

	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash), COUNT(*) FROM usage_events;`).
		Scan(&out.TotalUniqueUsers, &out.TotalEvents)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash), COUNT(*) FROM usage_events WHERE substr(created_at, 1, 10) = ?;`, todayPrefix).
		Scan(&out.TodayUniqueUsers, &out.TodayEvents)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events WHERE created_at >= ?;`, weekCutoff).
		Scan(&out.WeekUniqueUsers)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT province) FROM usage_events WHERE province NOT IN ('', '解析中', '局域网', '未知地区');`).
		Scan(&out.ProvinceCount)
	return out
}

func (s *Service) GetOverview(ctx context.Context, days int) (Overview, error) {
	if days <= 0 || days > 60 {
		days = 14
	}
	ov := Overview{
		Summary:       s.Summary(ctx),
		DailyTrend:    make([]DailyPoint, 0, days),
		ProvinceStats: []ProvinceStat{},
		ClientStats:   []BreakdownItem{},
		EventStats:    []BreakdownItem{},
		RecentVisits:  []RecentVisit{},
	}

	// 1. Daily trend (fill every day so charts never have gaps)
	now := time.Now().UTC()
	startDate := now.AddDate(0, 0, -(days - 1))
	dayMap := make(map[string]*DailyPoint, days)
	for i := 0; i < days; i++ {
		d := startDate.AddDate(0, 0, i).Format("2006-01-02")
		pt := &DailyPoint{Date: d}
		dayMap[d] = pt
	}
	cutoffISO := startDate.Format("2006-01-02") + "T00:00:00Z"
	rows, err := s.db.SQL().QueryContext(ctx, `
		SELECT substr(created_at, 1, 10) AS day,
		       COUNT(DISTINCT visitor_hash),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN event_type = 'apk_download' THEN 1 ELSE 0 END), 0)
		FROM usage_events
		WHERE created_at >= ?
		GROUP BY day
		ORDER BY day ASC;`, cutoffISO)
	if err == nil {
		for rows.Next() {
			var day string
			var uv, ev, dl int64
			if err := rows.Scan(&day, &uv, &ev, &dl); err == nil {
				if pt, ok := dayMap[day]; ok {
					pt.UniqueVisitors = uv
					pt.TotalEvents = ev
					pt.Downloads = dl
				}
			}
		}
		rows.Close()
	}
	for i := 0; i < days; i++ {
		d := startDate.AddDate(0, 0, i).Format("2006-01-02")
		ov.DailyTrend = append(ov.DailyTrend, *dayMap[d])
	}

	// 2. Province distribution
	pRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT province, COUNT(DISTINCT visitor_hash) AS uv, COUNT(*) AS cnt
		FROM usage_events
		GROUP BY province
		ORDER BY uv DESC, cnt DESC
		LIMIT 35;`)
	if err == nil {
		var totalProvUV int64
		temp := make([]ProvinceStat, 0)
		for pRows.Next() {
			var p ProvinceStat
			if err := pRows.Scan(&p.Province, &p.UniqueVisitors, &p.Events); err == nil {
				if p.Province == "" {
					p.Province = "未知地区"
				}
				totalProvUV += p.UniqueVisitors
				temp = append(temp, p)
			}
		}
		pRows.Close()
		for i := range temp {
			if totalProvUV > 0 {
				temp[i].SharePercent = float64(temp[i].UniqueVisitors*1000/totalProvUV) / 10.0
			}
		}
		ov.ProvinceStats = temp
	}

	// 3. Client type breakdown
	cRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT client_type, COUNT(DISTINCT visitor_hash)
		FROM usage_events
		GROUP BY client_type
		ORDER BY COUNT(DISTINCT visitor_hash) DESC;`)
	if err == nil {
		for cRows.Next() {
			var k string
			var cnt int64
			if err := cRows.Scan(&k, &cnt); err == nil {
				ov.ClientStats = append(ov.ClientStats, BreakdownItem{
					Key:   k,
					Label: clientTypeLabel(k),
					Count: cnt,
				})
			}
		}
		cRows.Close()
	}

	// 4. Event type breakdown
	eRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT event_type, COUNT(*)
		FROM usage_events
		GROUP BY event_type
		ORDER BY COUNT(*) DESC;`)
	if err == nil {
		for eRows.Next() {
			var k string
			var cnt int64
			if err := eRows.Scan(&k, &cnt); err == nil {
				ov.EventStats = append(ov.EventStats, BreakdownItem{
					Key:   k,
					Label: eventTypeLabel(k),
					Count: cnt,
				})
			}
		}
		eRows.Close()
	}

	// 5. Recent visits list (latest 50)
	vRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT id, ip, country, province, city, isp, event_type, client_type, app_version, path, created_at
		FROM usage_events
		ORDER BY id DESC
		LIMIT 50;`)
	if err == nil {
		for vRows.Next() {
			var v RecentVisit
			if err := vRows.Scan(&v.ID, &v.IP, &v.Country, &v.Province, &v.City, &v.ISP, &v.EventType, &v.ClientType, &v.AppVersion, &v.Path, &v.CreatedAt); err == nil {
				ov.RecentVisits = append(ov.RecentVisits, v)
			}
		}
		vRows.Close()
	}

	return ov, nil
}

func (s *Service) DeleteVisit(ctx context.Context, id int64) error {
	if s == nil || s.db == nil || id <= 0 {
		return ErrNotFound
	}
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM usage_events WHERE id = ?;`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) ClearVisits(ctx context.Context, opts ClearOptions) (int64, error) {
	if s == nil || s.db == nil {
		return 0, nil
	}
	mode := strings.TrimSpace(strings.ToLower(opts.Mode))
	if mode == "" {
		mode = "all"
	}

	var res sql.Result
	var err error
	switch mode {
	case "all":
		res, err = s.db.SQL().ExecContext(ctx, `DELETE FROM usage_events;`)
	case "older_than":
		if opts.OlderThanDays <= 0 || opts.OlderThanDays > 3650 {
			return 0, ErrInvalidClearMode
		}
		cutoff := time.Now().UTC().AddDate(0, 0, -opts.OlderThanDays).Format(time.RFC3339)
		res, err = s.db.SQL().ExecContext(ctx, `DELETE FROM usage_events WHERE created_at < ?;`, cutoff)
	case "ip":
		cleanIP := strings.TrimSpace(opts.IP)
		if cleanIP == "" {
			return 0, ErrInvalidClearMode
		}
		res, err = s.db.SQL().ExecContext(ctx, `DELETE FROM usage_events WHERE ip = ?;`, cleanIP)
	default:
		return 0, ErrInvalidClearMode
	}
	if err != nil {
		return 0, err
	}
	deleted, _ := res.RowsAffected()

	if opts.ClearGeoCache {
		if mode == "ip" {
			cleanIP := strings.TrimSpace(opts.IP)
			_, _ = s.db.SQL().ExecContext(ctx, `DELETE FROM ip_geo_cache WHERE ip = ?;`, cleanIP)
			s.mu.Lock()
			delete(s.memCache, cleanIP)
			s.mu.Unlock()
		} else {
			_, _ = s.db.SQL().ExecContext(ctx, `DELETE FROM ip_geo_cache;`)
			s.mu.Lock()
			s.memCache = make(map[string]GeoInfo)
			s.mu.Unlock()
		}
	}
	return deleted, nil
}

func (s *Service) lookupCachedGeo(ip string) (GeoInfo, bool) {
	if isLocalOrPrivateIP(ip) {
		return GeoInfo{Country: "本地", Province: "局域网", City: "内网设备", ISP: "局域网"}, true
	}
	s.mu.RLock()
	if g, ok := s.memCache[ip]; ok {
		s.mu.RUnlock()
		return g, true
	}
	s.mu.RUnlock()

	var g GeoInfo
	err := s.db.SQL().QueryRow(`SELECT country, province, city, isp FROM ip_geo_cache WHERE ip = ?;`, ip).
		Scan(&g.Country, &g.Province, &g.City, &g.ISP)
	if err == nil && g.Province != "" {
		s.mu.Lock()
		s.memCache[ip] = g
		s.mu.Unlock()
		return g, true
	}
	return GeoInfo{}, false
}

func (s *Service) resolveGeoAsync(ip string) {
	s.mu.Lock()
	if s.disableNet || s.inflight[ip] {
		s.mu.Unlock()
		return
	}
	s.inflight[ip] = true
	s.mu.Unlock()

	go func() {
		defer func() {
			s.mu.Lock()
			delete(s.inflight, ip)
			s.mu.Unlock()
		}()
		geo := s.queryGeoProviders(ip)
		now := time.Now().UTC().Format(time.RFC3339)

		s.mu.Lock()
		s.memCache[ip] = geo
		s.mu.Unlock()

		_, _ = s.db.SQL().Exec(
			`INSERT OR REPLACE INTO ip_geo_cache (ip, country, province, city, isp, updated_at) VALUES (?, ?, ?, ?, ?, ?);`,
			ip, geo.Country, geo.Province, geo.City, geo.ISP, now,
		)
		_, _ = s.db.SQL().Exec(
			`UPDATE usage_events SET country = ?, province = ?, city = ?, isp = ? WHERE ip = ? AND (province = '解析中' OR province = '');`,
			geo.Country, geo.Province, geo.City, geo.ISP, ip,
		)
	}()
}

func (s *Service) queryGeoProviders(ip string) GeoInfo {
	// Provider 1: domestic UTF-8 Chinese IP API (fast & reliable inside China)
	if g, ok := s.queryVoreTop(ip); ok {
		return g
	}
	// Provider 2: ip-api.com (Chinese locale JSON fallback)
	if g, ok := s.queryIPAPI(ip); ok {
		return g
	}
	return GeoInfo{Country: "未知", Province: "未知地区", City: "", ISP: ""}
}

func (s *Service) queryVoreTop(ip string) (GeoInfo, bool) {
	endpoint := "https://api.vore.top/api/IPdata?ip=" + url.QueryEscape(ip)
	resp, err := s.httpClient.Get(endpoint)
	if err != nil {
		return GeoInfo{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}, false
	}
	var payload struct {
		Code   int `json:"code"`
		IPData struct {
			Info1 string `json:"info1"` // province
			Info2 string `json:"info2"` // city
			ISP   string `json:"isp"`
		} `json:"ipdata"`
		ADCode struct {
			N string `json:"n"`
		} `json:"adcode"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || payload.Code != 200 {
		return GeoInfo{}, false
	}
	prov := NormalizeProvince(payload.IPData.Info1)
	if prov == "" {
		return GeoInfo{}, false
	}
	return GeoInfo{
		Country:  "中国",
		Province: prov,
		City:     strings.TrimSpace(payload.IPData.Info2),
		ISP:      strings.TrimSpace(payload.IPData.ISP),
	}, true
}

func (s *Service) queryIPAPI(ip string) (GeoInfo, bool) {
	endpoint := "http://ip-api.com/json/" + url.PathEscape(ip) + "?lang=zh-CN&fields=status,country,regionName,city,isp"
	resp, err := s.httpClient.Get(endpoint)
	if err != nil {
		return GeoInfo{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}, false
	}
	var payload struct {
		Status     string `json:"status"`
		Country    string `json:"country"`
		RegionName string `json:"regionName"`
		City       string `json:"city"`
		ISP        string `json:"isp"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || payload.Status != "success" {
		return GeoInfo{}, false
	}
	prov := NormalizeProvince(payload.RegionName)
	if prov == "" {
		prov = strings.TrimSpace(payload.Country)
	}
	if prov == "" {
		prov = "未知地区"
	}
	return GeoInfo{
		Country:  strings.TrimSpace(payload.Country),
		Province: prov,
		City:     strings.TrimSpace(payload.City),
		ISP:      strings.TrimSpace(payload.ISP),
	}, true
}

func NormalizeProvince(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	aliases := map[string]string{
		"北京": "北京市", "天津": "天津市", "上海": "上海市", "重庆": "重庆市",
		"河北": "河北省", "山西": "山西省", "辽宁": "辽宁省", "吉林": "吉林省", "黑龙江": "黑龙江省",
		"江苏": "江苏省", "浙江": "浙江省", "安徽": "安徽省", "福建": "福建省", "江西": "江西省",
		"山东": "山东省", "河南": "河南省", "湖北": "湖北省", "湖南": "湖南省", "广东": "广东省",
		"海南": "海南省", "四川": "四川省", "贵州": "贵州省", "云南": "云南省", "陕西": "陕西省",
		"甘肃": "甘肃省", "青海": "青海省", "台湾": "台湾省",
		"内蒙古": "内蒙古自治区", "广西": "广西壮族自治区", "西藏": "西藏自治区",
		"宁夏": "宁夏回族自治区", "新疆": "新疆维吾尔自治区",
		"香港": "香港特别行政区", "澳门": "澳门特别行政区",
	}
	if v, ok := aliases[s]; ok {
		return v
	}
	return s
}

func isLocalOrPrivateIP(raw string) bool {
	parsed := net.ParseIP(strings.TrimSpace(raw))
	if parsed == nil {
		return true
	}
	return parsed.IsLoopback() || parsed.IsPrivate() || parsed.IsLinkLocalUnicast() || parsed.IsUnspecified()
}

func inferClientType(ua string) string {
	l := strings.ToLower(ua)
	switch {
	case strings.Contains(l, "okhttp") || strings.Contains(l, "liuxia-android"):
		return "android"
	case strings.Contains(l, "android") || strings.Contains(l, "iphone") || strings.Contains(l, "ipad") || strings.Contains(l, "mobile"):
		return "mobile"
	default:
		return "desktop"
	}
}

func clientTypeLabel(k string) string {
	switch k {
	case "android":
		return "安卓客户端"
	case "mobile":
		return "手机网页端"
	case "desktop":
		return "电脑网页端"
	default:
		return "其他终端"
	}
}

func eventTypeLabel(k string) string {
	switch k {
	case "web_visit":
		return "官网与网页访问"
	case "apk_download":
		return "安装包下载"
	case "signal_connect":
		return "局域网互传建连"
	case "app_launch":
		return "安卓端启动检查"
	case "diagnostic_upload":
		return "诊断日志上报"
	default:
		return k
	}
}

func trimMax(s string, max int) string {
	s = strings.TrimSpace(s)
	if len(s) > max {
		return s[:max]
	}
	return s
}
