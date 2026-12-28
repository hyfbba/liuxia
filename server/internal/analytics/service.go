package analytics

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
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
	cnZone              = time.FixedZone("CST", 8*3600)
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

type HourlyPoint struct {
	Hour           string `json:"hour"`
	UniqueVisitors int64  `json:"uniqueVisitors"`
	TotalEvents    int64  `json:"totalEvents"`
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

type VisitMeta struct {
	OSName       string
	BrowserName  string
	DeviceModel  string
	ScreenRes    string
	Referrer     string
	Language     string
	Timezone     string
	NetworkType  string
	HardwareSpec string
	DwellSec     int64
	ActionDetail string
}

type RecentVisit struct {
	ID           int64  `json:"id"`
	VisitorHash  string `json:"visitorHash"`
	IP           string `json:"ip"`
	Country      string `json:"country"`
	Province     string `json:"province"`
	City         string `json:"city"`
	ISP          string `json:"isp"`
	EventType    string `json:"eventType"`
	ClientType   string `json:"clientType"`
	AppVersion   string `json:"appVersion"`
	Path         string `json:"path"`
	OSName       string `json:"osName"`
	BrowserName  string `json:"browserName"`
	DeviceModel  string `json:"deviceModel"`
	ScreenRes    string `json:"screenRes"`
	ReferrerHost string `json:"referrerHost"`
	Language     string `json:"language"`
	Timezone     string `json:"timezone"`
	NetworkType  string `json:"networkType"`
	HardwareSpec string `json:"hardwareSpec"`
	DwellSec     int64  `json:"dwellSec"`
	ActionDetail string `json:"actionDetail"`
	VisitCount   int64  `json:"visitCount"`
	CreatedAt    string `json:"createdAt"`
}

type Summary struct {
	TotalUniqueUsers  int64   `json:"totalUniqueUsers"`
	TodayUniqueUsers  int64   `json:"todayUniqueUsers"`
	WeekUniqueUsers   int64   `json:"weekUniqueUsers"`
	TotalEvents       int64   `json:"totalEvents"`
	TodayEvents       int64   `json:"todayEvents"`
	ProvinceCount     int64   `json:"provinceCount"`
	AvgDwellSec       int64   `json:"avgDwellSec"`
	ReturnVisitorRate float64 `json:"returnVisitorRate"`
	TotalDownloads    int64   `json:"totalDownloads"`
	ToolUses          int64   `json:"toolUses"`
}

type Overview struct {
	Summary         Summary         `json:"summary"`
	DailyTrend      []DailyPoint    `json:"dailyTrend"`
	HourlyTrend     []HourlyPoint   `json:"hourlyTrend"`
	ProvinceStats   []ProvinceStat  `json:"provinceStats"`
	ClientStats     []BreakdownItem `json:"clientStats"`
	EventStats      []BreakdownItem `json:"eventStats"`
	OSStats         []BreakdownItem `json:"osStats"`
	BrowserStats    []BreakdownItem `json:"browserStats"`
	ReferrerStats   []BreakdownItem `json:"referrerStats"`
	ResolutionStats []BreakdownItem `json:"resolutionStats"`
	ActionStats     []BreakdownItem `json:"actionStats"`
	FunnelStats     []BreakdownItem `json:"funnelStats"`
	RecentVisits    []RecentVisit   `json:"recentVisits"`
}

type cachedGeo struct {
	info      GeoInfo
	expiresAt time.Time
}

type Service struct {
	db          *store.DB
	httpClient  *http.Client
	geoQueue    chan string
	geoOnce     sync.Once
	mu          sync.RWMutex
	memCache    map[string]cachedGeo
	inflight    map[string]bool
	disableNet  bool
}

func NewService(db *store.DB) *Service {
	return &Service{
		db: db,
		httpClient: &http.Client{
			Timeout: 3 * time.Second,
		},
		geoQueue: make(chan string, 256),
		memCache: make(map[string]cachedGeo),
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
	s.RecordEventWithMeta(ip, userAgent, eventType, clientType, appVersion, path, visitorSeed, VisitMeta{})
}

func (s *Service) RecordEventWithMeta(ip, userAgent, eventType, clientType, appVersion, path, visitorSeed string, meta VisitMeta) {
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

	// Page dwell heartbeat updates the most recent visit row instead of inflating event counts.
	if eventType == "page_dwell" {
		dwell := meta.DwellSec
		if dwell <= 0 {
			return
		}
		if dwell > 7200 {
			dwell = 7200
		}
		cutoff := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)
		_, _ = s.db.SQL().Exec(
			`UPDATE usage_events
			 SET dwell_sec = CASE WHEN dwell_sec < ? THEN ? ELSE dwell_sec END
			 WHERE id = (
				SELECT id FROM usage_events
				WHERE visitor_hash = ? AND event_type = 'web_visit' AND created_at >= ?
				ORDER BY id DESC LIMIT 1
			 );`,
			dwell, dwell, visitorHash, cutoff,
		)
		return
	}

	parsedOS, parsedBrowser, parsedModel := parseUserAgentMeta(userAgent)
	osName := strings.TrimSpace(meta.OSName)
	if osName == "" {
		osName = parsedOS
	}
	browserName := strings.TrimSpace(meta.BrowserName)
	if browserName == "" {
		browserName = parsedBrowser
	}
	deviceModel := strings.TrimSpace(meta.DeviceModel)
	if deviceModel == "" {
		deviceModel = parsedModel
	}
	refHost := normalizeReferrer(meta.Referrer)
	lang := normalizeLanguage(meta.Language)
	netType := normalizeNetwork(meta.NetworkType)
	dwell := meta.DwellSec
	if dwell < 0 {
		dwell = 0
	}
	if dwell > 7200 {
		dwell = 7200
	}
	actionDetail := strings.TrimSpace(meta.ActionDetail)
	if actionDetail == "" {
		actionDetail = inferActionDetail(eventType, path)
	}

	geo, cached := s.lookupCachedGeo(cleanIP)
	if !cached {
		geo = GeoInfo{Country: "中国", Province: "解析中", City: "", ISP: ""}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.SQL().Exec(
		`INSERT INTO usage_events (
			visitor_hash, ip, country, province, city, isp, event_type, client_type, app_version, path,
			os_name, browser_name, device_model, screen_res, referrer_host, language, timezone, network_type, hardware_spec, dwell_sec, action_detail, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		visitorHash, cleanIP, geo.Country, geo.Province, geo.City, geo.ISP,
		trimMax(eventType, 32), trimMax(clientType, 24), trimMax(appVersion, 32), trimMax(path, 128),
		trimMax(osName, 40), trimMax(browserName, 40), trimMax(deviceModel, 48), trimMax(meta.ScreenRes, 32),
		trimMax(refHost, 64), trimMax(lang, 24), trimMax(meta.Timezone, 40), trimMax(netType, 32),
		trimMax(meta.HardwareSpec, 48), dwell, trimMax(actionDetail, 64), now,
	)

	if !cached {
		s.resolveGeoAsync(cleanIP)
	}
}

func (s *Service) Summary(ctx context.Context) Summary {
	var out Summary
	nowCN := time.Now().In(cnZone)
	todayStartUTC := time.Date(nowCN.Year(), nowCN.Month(), nowCN.Day(), 0, 0, 0, 0, cnZone).UTC().Format(time.RFC3339)
	weekStartUTC := time.Date(nowCN.Year(), nowCN.Month(), nowCN.Day(), 0, 0, 0, 0, cnZone).AddDate(0, 0, -6).UTC().Format(time.RFC3339)

	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash), COUNT(*) FROM usage_events;`).
		Scan(&out.TotalUniqueUsers, &out.TotalEvents)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash), COUNT(*) FROM usage_events WHERE created_at >= ?;`, todayStartUTC).
		Scan(&out.TodayUniqueUsers, &out.TodayEvents)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events WHERE created_at >= ?;`, weekStartUTC).
		Scan(&out.WeekUniqueUsers)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT province) FROM usage_events WHERE province NOT IN ('', '解析中', '局域网', '未知地区');`).
		Scan(&out.ProvinceCount)
	var avgDwell sql.NullFloat64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT AVG(dwell_sec) FROM usage_events WHERE dwell_sec > 0;`).Scan(&avgDwell)
	if avgDwell.Valid {
		out.AvgDwellSec = int64(avgDwell.Float64 + 0.5)
	}
	var returningUsers int64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM (SELECT visitor_hash FROM usage_events GROUP BY visitor_hash HAVING COUNT(*) >= 2);`).
		Scan(&returningUsers)
	if out.TotalUniqueUsers > 0 {
		out.ReturnVisitorRate = float64(returningUsers*1000/out.TotalUniqueUsers) / 10.0
	}
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COALESCE(SUM(CASE WHEN event_type IN ('apk_download', 'download_click') THEN 1 ELSE 0 END), 0), COALESCE(SUM(CASE WHEN event_type IN ('tool_use', 'signal_connect', 'transfer_enter') THEN 1 ELSE 0 END), 0) FROM usage_events;`).
		Scan(&out.TotalDownloads, &out.ToolUses)
	return out
}

func (s *Service) GetOverview(ctx context.Context, days int) (Overview, error) {
	return s.GetOverviewWithFilter(ctx, days, "")
}

func (s *Service) GetOverviewWithFilter(ctx context.Context, days int, provinceFilter string) (Overview, error) {
	if days <= 0 || days > 60 {
		days = 14
	}
	ov := Overview{
		Summary:         s.Summary(ctx),
		DailyTrend:      make([]DailyPoint, 0, days),
		HourlyTrend:     make([]HourlyPoint, 0, 24),
		ProvinceStats:   []ProvinceStat{},
		ClientStats:     []BreakdownItem{},
		EventStats:      []BreakdownItem{},
		OSStats:         []BreakdownItem{},
		BrowserStats:    []BreakdownItem{},
		ReferrerStats:   []BreakdownItem{},
		ResolutionStats: []BreakdownItem{},
		ActionStats:     []BreakdownItem{},
		FunnelStats:     []BreakdownItem{},
		RecentVisits:    []RecentVisit{},
	}

	// 1. Daily trend in Beijing time (UTC+8) so charts align with local midnight
	nowCN := time.Now().In(cnZone)
	startCN := time.Date(nowCN.Year(), nowCN.Month(), nowCN.Day(), 0, 0, 0, 0, cnZone).AddDate(0, 0, -(days - 1))
	dayMap := make(map[string]*DailyPoint, days)
	for i := 0; i < days; i++ {
		d := startCN.AddDate(0, 0, i).Format("2006-01-02")
		pt := &DailyPoint{Date: d}
		dayMap[d] = pt
	}
	cutoffISO := startCN.UTC().Format(time.RFC3339)
	rows, err := s.db.SQL().QueryContext(ctx, `
		SELECT substr(datetime(created_at, '+8 hours'), 1, 10) AS day,
		       COUNT(DISTINCT visitor_hash),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN event_type = 'apk_download' THEN 1 ELSE 0 END), 0)
		FROM usage_events
		WHERE created_at >= ?
		GROUP BY day
		ORDER BY day ASC;`, cutoffISO)
	if err != nil {
		return ov, err
	}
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
	for i := 0; i < days; i++ {
		d := startCN.AddDate(0, 0, i).Format("2006-01-02")
		ov.DailyTrend = append(ov.DailyTrend, *dayMap[d])
	}

	// 2. Province distribution (normalize empty province in SQL to prevent duplicate "未知地区")
	pRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT CASE WHEN province = '' THEN '未知地区' ELSE province END AS prov,
		       COUNT(DISTINCT visitor_hash) AS uv,
		       COUNT(*) AS cnt
		FROM usage_events
		GROUP BY prov
		ORDER BY uv DESC, cnt DESC
		LIMIT 35;`)
	if err != nil {
		return ov, err
	}
	var totalProvUV int64
	temp := make([]ProvinceStat, 0)
	for pRows.Next() {
		var p ProvinceStat
		if err := pRows.Scan(&p.Province, &p.UniqueVisitors, &p.Events); err == nil {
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

	// 3. Client type breakdown
	cRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT client_type, COUNT(DISTINCT visitor_hash)
		FROM usage_events
		GROUP BY client_type
		ORDER BY COUNT(DISTINCT visitor_hash) DESC;`)
	if err != nil {
		return ov, err
	}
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

	// 4. Event type breakdown
	eRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT event_type, COUNT(*)
		FROM usage_events
		GROUP BY event_type
		ORDER BY COUNT(*) DESC;`)
	if err != nil {
		return ov, err
	}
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

	// 4b. Hourly activity distribution (00..23 Beijing time across selected window)
	hourMap := make(map[string]*HourlyPoint, 24)
	for h := 0; h < 24; h++ {
		key := twoDigitHour(h)
		hourMap[key] = &HourlyPoint{Hour: key + ":00"}
	}
	if hRows, hErr := s.db.SQL().QueryContext(ctx, `
		SELECT substr(datetime(created_at, '+8 hours'), 12, 2) AS hr,
		       COUNT(DISTINCT visitor_hash),
		       COUNT(*)
		FROM usage_events
		WHERE created_at >= ?
		GROUP BY hr;`, cutoffISO); hErr == nil {
		for hRows.Next() {
			var hr string
			var uv, cnt int64
			if err := hRows.Scan(&hr, &uv, &cnt); err == nil {
				if pt, ok := hourMap[hr]; ok {
					pt.UniqueVisitors = uv
					pt.TotalEvents = cnt
				}
			}
		}
		hRows.Close()
	}
	for h := 0; h < 24; h++ {
		ov.HourlyTrend = append(ov.HourlyTrend, *hourMap[twoDigitHour(h)])
	}

	// 4c. OS / Browser / Referrer / Screen Resolution / Action breakdowns
	ov.OSStats = s.queryTopBreakdown(ctx, `
		SELECT os_name AS k, COUNT(DISTINCT visitor_hash) AS c
		FROM usage_events WHERE os_name <> '' GROUP BY k ORDER BY c DESC LIMIT 8;`)
	ov.BrowserStats = s.queryTopBreakdown(ctx, `
		SELECT browser_name AS k, COUNT(DISTINCT visitor_hash) AS c
		FROM usage_events WHERE browser_name <> '' GROUP BY k ORDER BY c DESC LIMIT 8;`)
	ov.ReferrerStats = s.queryTopBreakdown(ctx, `
		SELECT CASE WHEN referrer_host = '' THEN '直接访问' ELSE referrer_host END AS k, COUNT(*) AS c
		FROM usage_events
		WHERE event_type IN ('web_visit', 'transfer_enter', 'apk_download', 'download_click')
		GROUP BY k ORDER BY c DESC LIMIT 8;`)
	ov.ResolutionStats = s.queryTopBreakdown(ctx, `
		SELECT screen_res AS k, COUNT(DISTINCT visitor_hash) AS c
		FROM usage_events WHERE screen_res <> '' GROUP BY k ORDER BY c DESC LIMIT 8;`)
	ov.ActionStats = s.queryTopBreakdown(ctx, `
		SELECT CASE WHEN action_detail = '' THEN path ELSE action_detail END AS k, COUNT(*) AS c
		FROM usage_events WHERE (action_detail <> '' OR path <> '') GROUP BY k ORDER BY c DESC LIMIT 10;`)

	// 4d. 4-step visitor conversion funnel
	var fAll, fEngaged, fToolOrTransfer, fDownloadOrApp int64
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events;`).Scan(&fAll)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events WHERE dwell_sec >= 5 OR event_type <> 'web_visit';`).Scan(&fEngaged)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events WHERE event_type IN ('tool_use', 'signal_connect', 'transfer_enter', 'relay_connect') OR path LIKE '/transfer%';`).Scan(&fToolOrTransfer)
	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash) FROM usage_events WHERE event_type IN ('apk_download', 'download_click', 'app_launch');`).Scan(&fDownloadOrApp)
	ov.FunnelStats = []BreakdownItem{
		{Key: "visit", Label: "全部独立访客", Count: fAll},
		{Key: "engaged", Label: "有效浏览互动", Count: fEngaged},
		{Key: "feature", Label: "体验工具或互传", Count: fToolOrTransfer},
		{Key: "convert", Label: "下载或使用客户端", Count: fDownloadOrApp},
	}

	// 5. Recent visits list (latest 100, optionally filtered by province server-side)
	prov := strings.TrimSpace(provinceFilter)
	var vRows *sql.Rows
	if prov != "" {
		vRows, err = s.db.SQL().QueryContext(ctx, `
			SELECT u.id, u.visitor_hash, u.ip, u.country, u.province, u.city, u.isp, u.event_type, u.client_type, u.app_version, u.path,
			       u.os_name, u.browser_name, u.device_model, u.screen_res, u.referrer_host, u.language, u.timezone, u.network_type, u.hardware_spec, u.dwell_sec, u.action_detail,
			       (SELECT COUNT(*) FROM usage_events u2 WHERE u2.visitor_hash = u.visitor_hash) AS vcnt,
			       u.created_at
			FROM usage_events u
			WHERE u.province = ? OR (? = '未知地区' AND u.province = '')
			ORDER BY u.id DESC
			LIMIT 100;`, prov, prov)
	} else {
		vRows, err = s.db.SQL().QueryContext(ctx, `
			SELECT u.id, u.visitor_hash, u.ip, u.country, u.province, u.city, u.isp, u.event_type, u.client_type, u.app_version, u.path,
			       u.os_name, u.browser_name, u.device_model, u.screen_res, u.referrer_host, u.language, u.timezone, u.network_type, u.hardware_spec, u.dwell_sec, u.action_detail,
			       (SELECT COUNT(*) FROM usage_events u2 WHERE u2.visitor_hash = u.visitor_hash) AS vcnt,
			       u.created_at
			FROM usage_events u
			ORDER BY u.id DESC
			LIMIT 100;`)
	}
	if err != nil {
		return ov, err
	}
	for vRows.Next() {
		var v RecentVisit
		if err := vRows.Scan(
			&v.ID, &v.VisitorHash, &v.IP, &v.Country, &v.Province, &v.City, &v.ISP,
			&v.EventType, &v.ClientType, &v.AppVersion, &v.Path,
			&v.OSName, &v.BrowserName, &v.DeviceModel, &v.ScreenRes, &v.ReferrerHost,
			&v.Language, &v.Timezone, &v.NetworkType, &v.HardwareSpec, &v.DwellSec, &v.ActionDetail,
			&v.VisitCount, &v.CreatedAt,
		); err == nil {
			ov.RecentVisits = append(ov.RecentVisits, v)
		}
	}
	vRows.Close()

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
			s.memCache = make(map[string]cachedGeo)
			s.mu.Unlock()
		}
	}
	return deleted, nil
}

func (s *Service) lookupCachedGeo(ip string) (GeoInfo, bool) {
	if isLocalOrPrivateIP(ip) {
		return GeoInfo{Country: "本地", Province: "局域网", City: "内网设备", ISP: "局域网"}, true
	}
	now := time.Now()
	s.mu.RLock()
	if cg, ok := s.memCache[ip]; ok && now.Before(cg.expiresAt) {
		s.mu.RUnlock()
		return cg.info, true
	}
	s.mu.RUnlock()

	var g GeoInfo
	err := s.db.SQL().QueryRow(`SELECT country, province, city, isp FROM ip_geo_cache WHERE ip = ?;`, ip).
		Scan(&g.Country, &g.Province, &g.City, &g.ISP)
	if err == nil && g.Province != "" && g.Province != "未知地区" {
		s.putMemCache(ip, g, 12*time.Hour)
		return g, true
	}
	return GeoInfo{}, false
}

func (s *Service) putMemCache(ip string, g GeoInfo, ttl time.Duration) {
	now := time.Now()
	s.mu.Lock()
	if len(s.memCache) > 4096 {
		for k, v := range s.memCache {
			if now.After(v.expiresAt) {
				delete(s.memCache, k)
			}
		}
		if len(s.memCache) > 4096 {
			s.memCache = make(map[string]cachedGeo)
		}
	}
	s.memCache[ip] = cachedGeo{info: g, expiresAt: now.Add(ttl)}
	s.mu.Unlock()
}

func (s *Service) startGeoWorkers() {
	s.geoOnce.Do(func() {
		for i := 0; i < 4; i++ {
			go func() {
				for ip := range s.geoQueue {
					s.processGeoLookup(ip)
				}
			}()
		}
	})
}

func (s *Service) processGeoLookup(ip string) {
	defer func() {
		s.mu.Lock()
		delete(s.inflight, ip)
		s.mu.Unlock()
	}()
	geo, ok := s.queryGeoProviders(ip)
	now := time.Now().UTC().Format(time.RFC3339)
	if ok {
		s.putMemCache(ip, geo, 24*time.Hour)
		_, _ = s.db.SQL().Exec(
			`INSERT OR REPLACE INTO ip_geo_cache (ip, country, province, city, isp, updated_at) VALUES (?, ?, ?, ?, ?, ?);`,
			ip, geo.Country, geo.Province, geo.City, geo.ISP, now,
		)
	} else {
		// Cache transient failure briefly in RAM (30 min) without poisoning persistent ip_geo_cache
		s.putMemCache(ip, geo, 30*time.Minute)
	}
	_, _ = s.db.SQL().Exec(
		`UPDATE usage_events SET country = ?, province = ?, city = ?, isp = ? WHERE ip = ? AND (province = '解析中' OR province = '');`,
		geo.Country, geo.Province, geo.City, geo.ISP, ip,
	)
}

func (s *Service) resolveGeoAsync(ip string) {
	s.mu.Lock()
	if s.disableNet || s.inflight[ip] {
		s.mu.Unlock()
		return
	}
	s.inflight[ip] = true
	s.mu.Unlock()

	s.startGeoWorkers()
	select {
	case s.geoQueue <- ip:
	default:
		s.mu.Lock()
		delete(s.inflight, ip)
		s.mu.Unlock()
	}
}

func (s *Service) queryGeoProviders(ip string) (GeoInfo, bool) {
	// Provider 1: domestic UTF-8 Chinese IP API (fast & reliable inside China)
	if g, ok := s.queryVoreTop(ip); ok {
		return g, true
	}
	// Provider 2: ip-api.com (Chinese locale JSON fallback)
	if g, ok := s.queryIPAPI(ip); ok {
		return g, true
	}
	return GeoInfo{Country: "未知", Province: "未知地区", City: "", ISP: ""}, false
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
			Info1 string `json:"info1"` // province or overseas country
			Info2 string `json:"info2"` // city
			ISP   string `json:"isp"`
		} `json:"ipdata"`
		ADCode struct {
			N string `json:"n"`
		} `json:"adcode"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16*1024)).Decode(&payload); err != nil || payload.Code != 200 {
		return GeoInfo{}, false
	}
	rawProv := strings.TrimSpace(payload.IPData.Info1)
	if rawProv == "" {
		return GeoInfo{}, false
	}
	prov := NormalizeProvince(rawProv)
	country := "中国"
	if strings.TrimSpace(payload.ADCode.N) == "" && prov == rawProv && !strings.HasSuffix(prov, "省") && !strings.HasSuffix(prov, "市") && !strings.Contains(prov, "自治区") && !strings.Contains(prov, "特别行政区") {
		country = rawProv
	}
	return GeoInfo{
		Country:  country,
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
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16*1024)).Decode(&payload); err != nil || payload.Status != "success" {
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
	case "tool_use":
		return "在线本地工具使用"
	case "transfer_enter":
		return "进入网页互传工作台"
	case "download_click":
		return "点击下载安卓版"
	case "apk_download":
		return "安装包拉取下载"
	case "signal_connect":
		return "局域网互传建连"
	case "app_launch":
		return "安卓端启动检查"
	case "relay_connect":
		return "跨网加密转发建连"
	case "diagnostic_upload":
		return "诊断日志上报"
	default:
		return k
	}
}

func (s *Service) queryTopBreakdown(ctx context.Context, query string) []BreakdownItem {
	out := []BreakdownItem{}
	rows, err := s.db.SQL().QueryContext(ctx, query)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		var cnt int64
		if err := rows.Scan(&k, &cnt); err == nil && strings.TrimSpace(k) != "" {
			out = append(out, BreakdownItem{Key: k, Label: k, Count: cnt})
		}
	}
	return out
}

func twoDigitHour(h int) string {
	if h < 10 {
		return "0" + string(rune('0'+h))
	}
	return string(rune('0'+h/10)) + string(rune('0'+h%10))
}

func parseUserAgentMeta(ua string) (osName, browserName, deviceModel string) {
	if strings.TrimSpace(ua) == "" {
		return "", "", ""
	}
	l := strings.ToLower(ua)
	switch {
	case strings.Contains(l, "harmonyos") || strings.Contains(l, "openharmony"):
		osName = "鸿蒙系统"
	case strings.Contains(l, "okhttp") || strings.Contains(l, "liuxia-android"):
		osName = "安卓系统"
	case strings.Contains(l, "android"):
		osName = "安卓系统"
		if idx := strings.Index(l, "android "); idx >= 0 {
			rest := ua[idx+8:]
			ver := strings.TrimSpace(strings.Split(strings.Split(rest, ";")[0], " ")[0])
			if ver != "" && len(ver) <= 6 {
				osName = "安卓 " + ver
			}
		}
	case strings.Contains(l, "iphone") || strings.Contains(l, "ipad") || strings.Contains(l, "ipod"):
		osName = "苹果移动端"
	case strings.Contains(l, "windows nt 10.0"):
		osName = "Windows 10/11"
	case strings.Contains(l, "windows nt"):
		osName = "Windows 系统"
	case strings.Contains(l, "mac os x") || strings.Contains(l, "macintosh"):
		osName = "苹果桌面端"
	case strings.Contains(l, "linux"):
		osName = "Linux 系统"
	default:
		osName = "其他系统"
	}

	switch {
	case strings.Contains(l, "okhttp") || strings.Contains(l, "liuxia-android"):
		browserName = "流匣安卓端"
	case strings.Contains(l, "micromessenger"):
		browserName = "微信内置"
	case strings.Contains(l, "qq/") || strings.Contains(l, "mqqbrowser"):
		browserName = "QQ 浏览器"
	case strings.Contains(l, "quark"):
		browserName = "夸克浏览器"
	case strings.Contains(l, "edg/"):
		browserName = "微软 Edge"
	case strings.Contains(l, "firefox/"):
		browserName = "火狐浏览器"
	case strings.Contains(l, "opr/") || strings.Contains(l, "opera"):
		browserName = "欧朋浏览器"
	case strings.Contains(l, "chrome/") || strings.Contains(l, "crios"):
		browserName = "谷歌内核浏览器"
	case strings.Contains(l, "safari/"):
		browserName = "苹果浏览器"
	default:
		browserName = "其他浏览器"
	}

	switch {
	case strings.Contains(l, "iphone"):
		deviceModel = "苹果手机"
	case strings.Contains(l, "ipad"):
		deviceModel = "苹果平板"
	case strings.Contains(l, "android"):
		if bIdx := strings.Index(ua, " Build/"); bIdx > 0 {
			prefix := ua[:bIdx]
			if semi := strings.LastIndex(prefix, ";"); semi >= 0 {
				candidate := strings.TrimSpace(prefix[semi+1:])
				if candidate != "" && len(candidate) <= 36 {
					deviceModel = candidate
				}
			}
		}
		if deviceModel == "" {
			deviceModel = "安卓手机"
		}
	case strings.Contains(l, "macintosh"):
		deviceModel = "苹果电脑"
	case strings.Contains(l, "windows"):
		deviceModel = "Windows 电脑"
	case strings.Contains(l, "okhttp") || strings.Contains(l, "liuxia-android"):
		deviceModel = "安卓客户端"
	default:
		deviceModel = "通用终端"
	}
	return osName, browserName, deviceModel
}

func normalizeReferrer(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "直接访问"
	}
	u, err := url.Parse(s)
	host := s
	if err == nil && u.Host != "" {
		host = strings.ToLower(u.Hostname())
	} else {
		host = strings.ToLower(strings.TrimPrefix(strings.TrimPrefix(s, "https://"), "http://"))
		host = strings.Split(host, "/")[0]
	}
	if host == "" || host == "localhost" || host == "127.0.0.1" || strings.HasSuffix(host, "bbaai.top") {
		return "直接访问"
	}
	switch {
	case strings.Contains(host, "github.com"):
		return "开源代码库跳转"
	case strings.Contains(host, "baidu.com"):
		return "百度搜索"
	case strings.Contains(host, "bing.com"):
		return "必应搜索"
	case strings.Contains(host, "google."):
		return "谷歌搜索"
	case strings.Contains(host, "zhihu.com"):
		return "知乎推荐"
	case strings.Contains(host, "bilibili.com"):
		return "哔哩哔哩"
	case strings.Contains(host, "weixin") || strings.Contains(host, "qq.com"):
		return "微信或 QQ 分享"
	case strings.Contains(host, "xiaohongshu.com"):
		return "小红书"
	case strings.Contains(host, "douyin.com"):
		return "抖音"
	default:
		return host
	}
}

func normalizeLanguage(raw string) string {
	l := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case l == "":
		return ""
	case strings.HasPrefix(l, "zh-cn") || strings.HasPrefix(l, "zh-hans") || l == "zh":
		return "简体中文"
	case strings.HasPrefix(l, "zh-tw") || strings.HasPrefix(l, "zh-hk") || strings.HasPrefix(l, "zh-hant"):
		return "繁体中文"
	case strings.HasPrefix(l, "en"):
		return "英文环境"
	case strings.HasPrefix(l, "ja"):
		return "日文环境"
	default:
		return raw
	}
}

func normalizeNetwork(raw string) string {
	l := strings.ToLower(strings.TrimSpace(raw))
	switch l {
	case "":
		return ""
	case "wifi":
		return "无线网络"
	case "ethernet":
		return "有线宽带"
	case "5g":
		return "5G 网络"
	case "4g":
		return "高速宽带 / 4G"
	case "3g":
		return "3G 网络"
	case "2g", "slow-2g":
		return "弱网环境"
	default:
		return raw
	}
}

func inferActionDetail(eventType, path string) string {
	switch eventType {
	case "apk_download", "download_click":
		return "下载安卓安装包"
	case "signal_connect":
		return "建立局域网直连信令"
	case "relay_connect":
		return "建立跨网加密转发"
	case "app_launch":
		return "安卓端启动更新检测"
	case "diagnostic_upload":
		return "主动上传诊断日志"
	}
	if strings.HasPrefix(path, "/transfer") {
		return "打开网页互传工作台"
	}
	if path == "/" || path == "" {
		return "访问流匣官网首页"
	}
	return path
}

func trimMax(s string, max int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) > max {
		return string(runes[:max])
	}
	return s
}
