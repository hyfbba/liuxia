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
	"sort"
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
	TotalUniqueUsers     int64        `json:"totalUniqueUsers"`
	TodayUniqueUsers     int64        `json:"todayUniqueUsers"`
	YesterdayUniqueUsers int64        `json:"yesterdayUniqueUsers"`
	WeekUniqueUsers      int64        `json:"weekUniqueUsers"`
	TotalEvents          int64        `json:"totalEvents"`
	TodayEvents          int64        `json:"todayEvents"`
	YesterdayEvents      int64        `json:"yesterdayEvents"`
	ProvinceCount        int64        `json:"provinceCount"`
	AvgDwellSec          int64        `json:"avgDwellSec"`
	ReturnVisitorRate    float64      `json:"returnVisitorRate"`
	TotalDownloads       int64        `json:"totalDownloads"`
	TodayDownloads       int64        `json:"todayDownloads"`
	YesterdayDownloads   int64        `json:"yesterdayDownloads"`
	ToolUses             int64        `json:"toolUses"`
	Sparkline7d          []DailyPoint `json:"sparkline7d"`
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

// IsAutomatedClient identifies search engines, AI crawlers, vulnerability scanners, and CLI HTTP probes
// so they do not pollute real visitor counts, geographic heatmaps, or APK download metrics.
// Native LiuXia Android clients (OkHttp / liuxia-android) and standard browsers always return false.
func IsAutomatedClient(userAgent string) bool {
	ua := strings.TrimSpace(userAgent)
	if ua == "" {
		return false
	}
	l := strings.ToLower(ua)
	// Never filter our own Android client
	if strings.Contains(l, "liuxia-android") || strings.Contains(l, "okhttp") {
		return false
	}
	botTokens := []string{
		"googlebot", "bingbot", "bingpreview", "baiduspider", "bytespider", "sogou",
		"360spider", "yisouspider", "petalbot", "yandex", "duckduckbot", "applebot",
		"gptbot", "claudebot", "anthropic-ai", "ccbot", "oai-searchbot", "perplexitybot",
		"semrush", "ahrefs", "mj12bot", "dotbot", "screaming frog", "slurp",
		"facebookexternalhit", "twitterbot", "linkedinbot", "slackbot", "telegrambot", "discordbot",
		"headlesschrome", "phantomjs", "selenium", "playwright", "puppeteer",
		"curl/", "wget/", "python-requests", "python-urllib", "aiohttp/", "httpx/",
		"go-http-client", "java/", "apache-httpclient", "libwww-perl", "scrapy",
		"zgrab", "masscan", "censys", "shodan", "nuclei", "nikto", "sqlmap", "nmap",
		"postmanruntime", "insomnia/", "uptime", "statuscake", "pingdom", "google-safety",
		"bot/", "; bot", "spider/", "crawler",
	}
	for _, tok := range botTokens {
		if strings.Contains(l, tok) {
			return true
		}
	}
	return false
}

func (s *Service) RecordEventWithMeta(ip, userAgent, eventType, clientType, appVersion, path, visitorSeed string, meta VisitMeta) {
	if s == nil || s.db == nil {
		return
	}
	if IsAutomatedClient(userAgent) {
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
				WHERE visitor_hash = ? AND event_type IN ('web_visit', 'transfer_enter') AND created_at >= ?
				ORDER BY id DESC LIMIT 1
			 );`,
			dwell, dwell, visitorHash, cutoff,
		)
		return
	}

	parsedOS, parsedBrowser, parsedModel := parseUserAgentMeta(userAgent)
	osName := normalizeOSName(strings.TrimSpace(meta.OSName))
	if osName == "" {
		osName = parsedOS
	}
	browserName := normalizeBrowserName(strings.TrimSpace(meta.BrowserName))
	if browserName == "" {
		browserName = parsedBrowser
	}
	deviceModel := normalizeDeviceModel(strings.TrimSpace(meta.DeviceModel))
	if deviceModel == "" {
		deviceModel = parsedModel
	}
	refHost := normalizeReferrer(meta.Referrer)
	lang := normalizeLanguage(meta.Language)
	tz := normalizeTimezone(meta.Timezone)
	netType := normalizeNetwork(meta.NetworkType)
	hwSpec := normalizeHardwareSpec(meta.HardwareSpec)
	dwell := meta.DwellSec
	if dwell < 0 {
		dwell = 0
	}
	if dwell > 7200 {
		dwell = 7200
	}
	actionDetail := humanizeActionDetail(eventType, path, meta.ActionDetail)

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
		trimMax(refHost, 64), trimMax(lang, 24), trimMax(tz, 40), trimMax(netType, 32),
		trimMax(hwSpec, 48), dwell, trimMax(actionDetail, 64), now,
	)

	if !cached {
		s.resolveGeoAsync(cleanIP)
	}
}

func (s *Service) Summary(ctx context.Context) Summary {
	var out Summary
	nowCN := time.Now().In(cnZone)
	todayStartCN := time.Date(nowCN.Year(), nowCN.Month(), nowCN.Day(), 0, 0, 0, 0, cnZone)
	yesterdayStartCN := todayStartCN.AddDate(0, 0, -1)
	weekStartCN := todayStartCN.AddDate(0, 0, -6)

	todayStartUTC := todayStartCN.UTC().Format(time.RFC3339)
	yesterdayStartUTC := yesterdayStartCN.UTC().Format(time.RFC3339)
	weekStartUTC := weekStartCN.UTC().Format(time.RFC3339)

	_ = s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(DISTINCT visitor_hash), COUNT(*) FROM usage_events;`).
		Scan(&out.TotalUniqueUsers, &out.TotalEvents)
	_ = s.db.SQL().QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT visitor_hash),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN event_type IN ('apk_download', 'download_click') THEN 1 ELSE 0 END), 0)
		FROM usage_events WHERE created_at >= ?;`, todayStartUTC).
		Scan(&out.TodayUniqueUsers, &out.TodayEvents, &out.TodayDownloads)
	_ = s.db.SQL().QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT visitor_hash),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN event_type IN ('apk_download', 'download_click') THEN 1 ELSE 0 END), 0)
		FROM usage_events WHERE created_at >= ? AND created_at < ?;`, yesterdayStartUTC, todayStartUTC).
		Scan(&out.YesterdayUniqueUsers, &out.YesterdayEvents, &out.YesterdayDownloads)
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

	// 7-day sparkline points in Beijing time
	dayMap := make(map[string]*DailyPoint, 7)
	for i := 0; i < 7; i++ {
		d := weekStartCN.AddDate(0, 0, i).Format("2006-01-02")
		dayMap[d] = &DailyPoint{Date: d}
	}
	if rows, err := s.db.SQL().QueryContext(ctx, `
		SELECT substr(datetime(created_at, '+8 hours'), 1, 10) AS day,
		       COUNT(DISTINCT visitor_hash),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN event_type IN ('apk_download', 'download_click') THEN 1 ELSE 0 END), 0)
		FROM usage_events
		WHERE created_at >= ?
		GROUP BY day
		ORDER BY day ASC;`, weekStartUTC); err == nil {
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
	out.Sparkline7d = make([]DailyPoint, 0, 7)
	for i := 0; i < 7; i++ {
		d := weekStartCN.AddDate(0, 0, i).Format("2006-01-02")
		out.Sparkline7d = append(out.Sparkline7d, *dayMap[d])
	}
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
		       COALESCE(SUM(CASE WHEN event_type IN ('apk_download', 'download_click') THEN 1 ELSE 0 END), 0)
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

	// 2. Province distribution (normalize empty/English overseas province labels in Go)
	pRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT country, province, visitor_hash
		FROM usage_events;`)
	if err != nil {
		return ov, err
	}
	provUsers := make(map[string]map[string]struct{})
	provEvents := make(map[string]int64)
	for pRows.Next() {
		var country, rawProv, vhash string
		if err := pRows.Scan(&country, &rawProv, &vhash); err == nil {
			prov := normalizeDisplayProvince(country, rawProv)
			if _, ok := provUsers[prov]; !ok {
				provUsers[prov] = make(map[string]struct{})
			}
			provUsers[prov][vhash] = struct{}{}
			provEvents[prov]++
		}
	}
	pRows.Close()
	var totalProvUV int64
	temp := make([]ProvinceStat, 0, len(provUsers))
	for prov, users := range provUsers {
		uv := int64(len(users))
		totalProvUV += uv
		temp = append(temp, ProvinceStat{
			Province:       prov,
			UniqueVisitors: uv,
			Events:         provEvents[prov],
		})
	}
	sort.Slice(temp, func(i, j int) bool {
		if temp[i].UniqueVisitors != temp[j].UniqueVisitors {
			return temp[i].UniqueVisitors > temp[j].UniqueVisitors
		}
		if temp[i].Events != temp[j].Events {
			return temp[i].Events > temp[j].Events
		}
		return temp[i].Province < temp[j].Province
	})
	if len(temp) > 35 {
		temp = temp[:35]
	}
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

	// 4c. OS / Browser / Referrer / Screen Resolution / Action breakdowns (normalized to pure Chinese & merged)
	ov.OSStats = s.queryNormalizedUniqueBreakdown(ctx, `
		SELECT os_name, visitor_hash FROM usage_events WHERE os_name <> '';`, normalizeOSAggregate, 8)
	ov.BrowserStats = s.queryNormalizedUniqueBreakdown(ctx, `
		SELECT browser_name, visitor_hash FROM usage_events WHERE browser_name <> '';`, normalizeBrowserName, 8)
	ov.ReferrerStats = s.queryNormalizedCountBreakdown(ctx, `
		SELECT CASE WHEN referrer_host = '' THEN '直接访问' ELSE referrer_host END AS k, COUNT(*) AS c
		FROM usage_events
		WHERE event_type IN ('web_visit', 'transfer_enter', 'apk_download', 'download_click')
		GROUP BY k;`, normalizeReferrerLabel, 8)
	ov.ResolutionStats = s.queryTopBreakdown(ctx, `
		SELECT screen_res AS k, COUNT(DISTINCT visitor_hash) AS c
		FROM usage_events WHERE screen_res <> '' GROUP BY k ORDER BY c DESC LIMIT 8;`)
	ov.ActionStats = s.queryNormalizedActionBreakdown(ctx, 10)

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

	// 5. Recent visits list (latest 100; when filtering by normalized province, scan deeply without truncating at 400)
	prov := strings.TrimSpace(provinceFilter)
	scanLimit := 400
	if prov != "" {
		scanLimit = 5000
	}
	vRows, err := s.db.SQL().QueryContext(ctx, `
		SELECT u.id, u.visitor_hash, u.ip, u.country, u.province, u.city, u.isp, u.event_type, u.client_type, u.app_version, u.path,
		       u.os_name, u.browser_name, u.device_model, u.screen_res, u.referrer_host, u.language, u.timezone, u.network_type, u.hardware_spec, u.dwell_sec, u.action_detail,
		       (SELECT COUNT(*) FROM usage_events u2 WHERE u2.visitor_hash = u.visitor_hash) AS vcnt,
		       u.created_at
		FROM usage_events u
		ORDER BY u.id DESC
		LIMIT ?;`, scanLimit)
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
			normalizeRecentVisit(&v)
			if prov != "" && v.Province != prov {
				continue
			}
			ov.RecentVisits = append(ov.RecentVisits, v)
			if len(ov.RecentVisits) >= 100 {
				break
			}
		}
	}
	vRows.Close()

	// Sync normalized province count so KPI matches deduplicated Taiwan/HK/overseas grouping
	var normProvCount int64
	for _, ps := range ov.ProvinceStats {
		if ps.Province != "" && ps.Province != "解析中" && ps.Province != "局域网" && ps.Province != "未知地区" {
			normProvCount++
		}
	}
	ov.Summary.ProvinceCount = normProvCount

	return ov, nil
}

func (s *Service) BatchDeleteVisits(ctx context.Context, ids []int64) (int64, error) {
	if s == nil || s.db == nil || len(ids) == 0 {
		return 0, nil
	}
	clean := make([]any, 0, len(ids))
	placeholders := make([]string, 0, len(ids))
	seen := make(map[int64]struct{}, len(ids))
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		clean = append(clean, id)
		placeholders = append(placeholders, "?")
		if len(clean) >= 500 {
			break
		}
	}
	if len(clean) == 0 {
		return 0, nil
	}
	query := `DELETE FROM usage_events WHERE id IN (` + strings.Join(placeholders, ",") + `);`
	res, err := s.db.SQL().ExecContext(ctx, query, clean...)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *Service) GetVisitorTrajectory(ctx context.Context, visitorHash, ip string, limit int) ([]RecentVisit, error) {
	if s == nil || s.db == nil {
		return []RecentVisit{}, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 80
	}
	vh := strings.TrimSpace(visitorHash)
	cleanIP := strings.TrimSpace(ip)
	if vh == "" && cleanIP == "" {
		return []RecentVisit{}, nil
	}
	var rows *sql.Rows
	var err error
	if vh != "" {
		rows, err = s.db.SQL().QueryContext(ctx, `
			SELECT u.id, u.visitor_hash, u.ip, u.country, u.province, u.city, u.isp, u.event_type, u.client_type, u.app_version, u.path,
			       u.os_name, u.browser_name, u.device_model, u.screen_res, u.referrer_host, u.language, u.timezone, u.network_type, u.hardware_spec, u.dwell_sec, u.action_detail,
			       (SELECT COUNT(*) FROM usage_events u2 WHERE u2.visitor_hash = u.visitor_hash) AS vcnt,
			       u.created_at
			FROM usage_events u
			WHERE u.visitor_hash = ?
			ORDER BY u.id DESC
			LIMIT ?;`, vh, limit)
	} else {
		rows, err = s.db.SQL().QueryContext(ctx, `
			SELECT u.id, u.visitor_hash, u.ip, u.country, u.province, u.city, u.isp, u.event_type, u.client_type, u.app_version, u.path,
			       u.os_name, u.browser_name, u.device_model, u.screen_res, u.referrer_host, u.language, u.timezone, u.network_type, u.hardware_spec, u.dwell_sec, u.action_detail,
			       (SELECT COUNT(*) FROM usage_events u2 WHERE u2.visitor_hash = u.visitor_hash) AS vcnt,
			       u.created_at
			FROM usage_events u
			WHERE u.ip = ?
			ORDER BY u.id DESC
			LIMIT ?;`, cleanIP, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]RecentVisit, 0, 16)
	for rows.Next() {
		var v RecentVisit
		if err := rows.Scan(
			&v.ID, &v.VisitorHash, &v.IP, &v.Country, &v.Province, &v.City, &v.ISP,
			&v.EventType, &v.ClientType, &v.AppVersion, &v.Path,
			&v.OSName, &v.BrowserName, &v.DeviceModel, &v.ScreenRes, &v.ReferrerHost,
			&v.Language, &v.Timezone, &v.NetworkType, &v.HardwareSpec, &v.DwellSec, &v.ActionDetail,
			&v.VisitCount, &v.CreatedAt,
		); err == nil {
			normalizeRecentVisit(&v)
			out = append(out, v)
		}
	}
	return out, rows.Err()
}

func normalizeRecentVisit(v *RecentVisit) {
	rawProv := v.Province
	v.Province = normalizeDisplayProvince(v.Country, rawProv)
	v.Country = normalizeCountry(v.Country)
	if v.Province == "台湾省" || v.Province == "香港特别行政区" || v.Province == "澳门特别行政区" {
		v.Country = "中国"
	}
	cityCandidate := v.City
	if strings.TrimSpace(cityCandidate) == "" && strings.TrimSpace(rawProv) != "" && rawProv != v.Province && !isPureASCII(rawProv) {
		cityCandidate = rawProv
	}
	v.City = normalizeDisplayCity(v.Province, cityCandidate)
	v.ISP = normalizeISP(v.ISP)
	v.OSName = normalizeOSName(v.OSName)
	v.BrowserName = normalizeBrowserName(v.BrowserName)
	v.DeviceModel = normalizeDeviceModel(v.DeviceModel)
	v.ReferrerHost = normalizeReferrerLabel(v.ReferrerHost)
	v.Language = normalizeLanguage(v.Language)
	v.Timezone = normalizeTimezone(v.Timezone)
	v.NetworkType = normalizeNetwork(v.NetworkType)
	v.HardwareSpec = normalizeHardwareSpec(v.HardwareSpec)
	v.ActionDetail = humanizeActionDetail(v.EventType, v.Path, v.ActionDetail)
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

// LookupGeo returns normalized province/city/ISP for an IP from cache, triggering async lookup on cache miss.
func (s *Service) LookupGeo(ip string) GeoInfo {
	if s == nil {
		return GeoInfo{}
	}
	cleanIP := strings.TrimSpace(ip)
	if cleanIP == "" {
		return GeoInfo{}
	}
	if g, ok := s.lookupCachedGeo(cleanIP); ok {
		prov := normalizeDisplayProvince(g.Country, g.Province)
		return GeoInfo{
			Country:  g.Country,
			Province: prov,
			City:     normalizeDisplayCity(prov, g.City),
			ISP:      normalizeISP(g.ISP),
		}
	}
	s.resolveGeoAsync(cleanIP)
	return GeoInfo{Country: "中国", Province: "解析中"}
}

// ParseUserAgentSummary extracts normalized Chinese OS, browser, and device model from a User-Agent string.
func ParseUserAgentSummary(userAgent string) (osName, browserName, deviceModel string) {
	osRaw, brRaw, modRaw := parseUserAgentMeta(userAgent)
	return normalizeOSName(osRaw), normalizeBrowserName(brRaw), normalizeDeviceModel(modRaw)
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

var cnProvincesSet = map[string]struct{}{
	"北京市": {}, "天津市": {}, "上海市": {}, "重庆市": {},
	"河北省": {}, "山西省": {}, "辽宁省": {}, "吉林省": {}, "黑龙江省": {},
	"江苏省": {}, "浙江省": {}, "安徽省": {}, "福建省": {}, "江西省": {},
	"山东省": {}, "河南省": {}, "湖北省": {}, "湖南省": {}, "广东省": {},
	"海南省": {}, "四川省": {}, "贵州省": {}, "云南省": {}, "陕西省": {},
	"甘肃省": {}, "青海省": {}, "台湾省": {},
	"内蒙古自治区": {}, "广西壮族自治区": {}, "西藏自治区": {},
	"宁夏回族自治区": {}, "新疆维吾尔自治区": {},
	"香港特别行政区": {}, "澳门特别行政区": {},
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
		"甘肃": "甘肃省", "青海": "青海省",
		"内蒙古": "内蒙古自治区", "广西": "广西壮族自治区", "西藏": "西藏自治区",
		"宁夏": "宁夏回族自治区", "新疆": "新疆维吾尔自治区",
		// 台湾省及全部地级市县（简繁）
		"台湾": "台湾省", "臺灣": "台湾省", "臺灣省": "台湾省",
		"台北": "台湾省", "台北市": "台湾省", "臺北": "台湾省", "臺北市": "台湾省",
		"新北": "台湾省", "新北市": "台湾省",
		"桃园": "台湾省", "桃园市": "台湾省", "桃園": "台湾省", "桃園市": "台湾省",
		"台中": "台湾省", "台中市": "台湾省", "臺中": "台湾省", "臺中市": "台湾省",
		"台南": "台湾省", "台南市": "台湾省", "臺南": "台湾省", "臺南市": "台湾省",
		"高雄": "台湾省", "高雄市": "台湾省",
		"基隆": "台湾省", "基隆市": "台湾省",
		"新竹": "台湾省", "新竹市": "台湾省", "新竹县": "台湾省", "新竹縣": "台湾省",
		"嘉义": "台湾省", "嘉义市": "台湾省", "嘉义县": "台湾省", "嘉義": "台湾省", "嘉義市": "台湾省", "嘉義縣": "台湾省",
		"苗栗": "台湾省", "苗栗县": "台湾省", "苗栗縣": "台湾省",
		"彰化": "台湾省", "彰化县": "台湾省", "彰化縣": "台湾省",
		"南投": "台湾省", "南投县": "台湾省", "南投縣": "台湾省",
		"云林": "台湾省", "云林县": "台湾省", "雲林": "台湾省", "雲林縣": "台湾省",
		"屏东": "台湾省", "屏东县": "台湾省", "屏東": "台湾省", "屏東縣": "台湾省",
		"宜兰": "台湾省", "宜兰县": "台湾省", "宜蘭": "台湾省", "宜蘭縣": "台湾省",
		"花莲": "台湾省", "花莲县": "台湾省", "花蓮": "台湾省", "花蓮縣": "台湾省",
		"台东": "台湾省", "台东县": "台湾省", "臺東": "台湾省", "臺東縣": "台湾省",
		"澎湖": "台湾省", "澎湖县": "台湾省", "澎湖縣": "台湾省",
		"金门": "台湾省", "金门县": "台湾省", "金門": "台湾省", "金門縣": "台湾省",
		"连江": "台湾省", "连江县": "台湾省", "連江": "台湾省", "連江縣": "台湾省",
		// 香港特别行政区与分区
		"香港": "香港特别行政区", "中国香港": "香港特别行政区", "香港岛": "香港特别行政区",
		"九龙": "香港特别行政区", "九龍": "香港特别行政区", "新界": "香港特别行政区",
		"中西区": "香港特别行政区", "湾仔": "香港特别行政区", "湾仔区": "香港特别行政区",
		"葵青": "香港特别行政区", "葵青区": "香港特别行政区", "沙田": "香港特别行政区", "沙田区": "香港特别行政区",
		"油尖旺": "香港特别行政区", "油尖旺区": "香港特别行政区", "元朗": "香港特别行政区", "元朗区": "香港特别行政区",
		"屯门": "香港特别行政区", "屯门区": "香港特别行政区", "观塘": "香港特别行政区", "观塘区": "香港特别行政区",
		// 澳门特别行政区
		"澳门": "澳门特别行政区", "澳門": "澳门特别行政区", "中国澳门": "澳门特别行政区",
		"氹仔": "澳门特别行政区", "路环": "澳门特别行政区",
	}
	if v, ok := aliases[s]; ok {
		return v
	}
	l := strings.ToLower(s)
	enAliases := map[string]string{
		"taiwan": "台湾省", "taipei": "台湾省", "taipei city": "台湾省", "new taipei": "台湾省",
		"taoyuan": "台湾省", "taichung": "台湾省", "tainan": "台湾省", "kaohsiung": "台湾省",
		"hsinchu": "台湾省", "hsinchu city": "台湾省", "hsinchu county": "台湾省",
		"keelung": "台湾省", "chiayi": "台湾省", "miaoli": "台湾省", "changhua": "台湾省",
		"nantou": "台湾省", "yunlin": "台湾省", "pingtung": "台湾省", "yilan": "台湾省",
		"hualien": "台湾省", "taitung": "台湾省", "penghu": "台湾省", "kinmen": "台湾省",
		"hong kong": "香港特别行政区", "kowloon": "香港特别行政区", "new territories": "香港特别行政区",
		"central and western": "香港特别行政区", "wan chai": "香港特别行政区", "sha tin": "香港特别行政区",
		"macau": "澳门特别行政区", "macao": "澳门特别行政区",
	}
	if v, ok := enAliases[l]; ok {
		return v
	}
	return s
}

func normalizeCountry(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	l := strings.ToLower(s)
	switch l {
	case "china", "cn", "prc", "中国", "中国大陆", "中国台湾", "中国香港", "中国澳门",
		"中华人民共和国", "中華人民共和國",
		"taiwan", "台湾", "台湾省", "hong kong", "香港", "香港特别行政区", "macau", "macao", "澳门", "澳门特别行政区":
		return "中国"
	case "united states", "usa", "us", "united states of america":
		return "美国"
	case "japan", "jp":
		return "日本"
	case "south korea", "korea", "republic of korea", "kr":
		return "韩国"
	case "singapore", "sg":
		return "新加坡"
	case "united kingdom", "uk", "great britain", "gb":
		return "英国"
	case "germany", "de":
		return "德国"
	case "france", "fr":
		return "法国"
	case "belgium", "be":
		return "比利时"
	case "mexico", "mx":
		return "墨西哥"
	case "canada", "ca":
		return "加拿大"
	case "australia", "au":
		return "澳大利亚"
	case "netherlands", "nl":
		return "荷兰"
	case "russia", "russian federation", "ru":
		return "俄罗斯"
	case "india", "in":
		return "印度"
	case "malaysia", "my":
		return "马来西亚"
	case "thailand", "th":
		return "泰国"
	case "vietnam", "vn":
		return "越南"
	case "indonesia", "id":
		return "印度尼西亚"
	case "philippines", "ph":
		return "菲律宾"
	case "switzerland", "ch":
		return "瑞士"
	case "sweden", "se":
		return "瑞典"
	case "italy", "it":
		return "意大利"
	case "spain", "es":
		return "西班牙"
	case "brazil", "br":
		return "巴西"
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

func sortAndCapBreakdown(counts map[string]int64, limit int) []BreakdownItem {
	out := make([]BreakdownItem, 0, len(counts))
	for k, c := range counts {
		if strings.TrimSpace(k) == "" || c <= 0 {
			continue
		}
		out = append(out, BreakdownItem{Key: k, Label: k, Count: c})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Label < out[j].Label
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

func (s *Service) queryNormalizedUniqueBreakdown(ctx context.Context, query string, norm func(string) string, limit int) []BreakdownItem {
	rows, err := s.db.SQL().QueryContext(ctx, query)
	if err != nil {
		return []BreakdownItem{}
	}
	defer rows.Close()
	seen := make(map[string]map[string]struct{})
	for rows.Next() {
		var raw, vhash string
		if err := rows.Scan(&raw, &vhash); err != nil {
			continue
		}
		label := norm(raw)
		if label == "" {
			continue
		}
		if _, ok := seen[label]; !ok {
			seen[label] = make(map[string]struct{})
		}
		seen[label][vhash] = struct{}{}
	}
	counts := make(map[string]int64, len(seen))
	for label, set := range seen {
		counts[label] = int64(len(set))
	}
	return sortAndCapBreakdown(counts, limit)
}

func (s *Service) queryNormalizedCountBreakdown(ctx context.Context, query string, norm func(string) string, limit int) []BreakdownItem {
	rows, err := s.db.SQL().QueryContext(ctx, query)
	if err != nil {
		return []BreakdownItem{}
	}
	defer rows.Close()
	counts := make(map[string]int64)
	for rows.Next() {
		var raw string
		var cnt int64
		if err := rows.Scan(&raw, &cnt); err != nil {
			continue
		}
		label := norm(raw)
		if label != "" {
			counts[label] += cnt
		}
	}
	return sortAndCapBreakdown(counts, limit)
}

func (s *Service) queryNormalizedActionBreakdown(ctx context.Context, limit int) []BreakdownItem {
	rows, err := s.db.SQL().QueryContext(ctx, `
		SELECT event_type, path, action_detail, COUNT(*)
		FROM usage_events
		WHERE (action_detail <> '' OR path <> '' OR event_type <> '')
		GROUP BY event_type, path, action_detail;`)
	if err != nil {
		return []BreakdownItem{}
	}
	defer rows.Close()
	counts := make(map[string]int64)
	for rows.Next() {
		var ev, p, det string
		var cnt int64
		if err := rows.Scan(&ev, &p, &det, &cnt); err != nil {
			continue
		}
		label := humanizeActionDetail(ev, p, det)
		if label != "" {
			counts[label] += cnt
		}
	}
	return sortAndCapBreakdown(counts, limit)
}

func twoDigitHour(h int) string {
	if h < 10 {
		return "0" + string(rune('0'+h))
	}
	return string(rune('0'+h/10)) + string(rune('0'+h%10))
}

func normalizeOSAggregate(raw string) string {
	s := normalizeOSName(raw)
	if strings.HasPrefix(s, "安卓") {
		return "安卓系统"
	}
	return s
}

func normalizeOSName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	l := strings.ToLower(s)
	switch {
	case strings.Contains(l, "windows"):
		return "微软桌面系统"
	case strings.Contains(l, "linux") || strings.Contains(l, "ubuntu") || strings.Contains(l, "debian"):
		return "开源桌面系统"
	case strings.Contains(l, "mac os") || strings.Contains(l, "macos") || strings.Contains(l, "macintosh"):
		return "苹果桌面系统"
	case strings.Contains(l, "iphone") || strings.Contains(l, "ipad") || l == "ios" || strings.HasPrefix(l, "ios "):
		return "苹果移动端"
	case strings.Contains(l, "harmony"):
		return "鸿蒙系统"
	case strings.HasPrefix(l, "android"):
		return "安卓系统"
	default:
		return s
	}
}

func normalizeBrowserName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	l := strings.ToLower(s)
	switch {
	case strings.Contains(l, "miuibrowser") || strings.Contains(l, "xiaomi"):
		return "小米浏览器"
	case strings.Contains(l, "huaweibrowser") || strings.Contains(l, "huawei"):
		return "华为浏览器"
	case strings.Contains(l, "quark"):
		return "夸克浏览器"
	case strings.Contains(l, "ucbrowser"):
		return "UC 浏览器"
	case strings.Contains(l, "vivobrowser"):
		return "vivo 浏览器"
	case strings.Contains(l, "heytapbrowser") || strings.Contains(l, "oppobrowser"):
		return "OPPO 浏览器"
	case strings.Contains(l, "samsungbrowser"):
		return "三星浏览器"
	case strings.Contains(l, "curl") || strings.Contains(l, "python") || strings.Contains(l, "go-http-client"):
		return "命令行客户端"
	case strings.Contains(l, "edge") || strings.Contains(l, "edg"):
		return "微软浏览器"
	case strings.Contains(l, "qq") && strings.Contains(s, "浏览器"):
		return "腾讯浏览器"
	case strings.Contains(l, "chrome") && !strings.Contains(s, "谷歌"):
		return "谷歌内核浏览器"
	case strings.Contains(l, "safari") && !strings.Contains(s, "苹果"):
		return "苹果浏览器"
	case strings.Contains(l, "firefox") && !strings.Contains(s, "火狐"):
		return "火狐浏览器"
	default:
		return s
	}
}

func normalizeDeviceModel(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if idx := strings.Index(s, " Build/"); idx > 0 {
		s = strings.TrimSpace(s[:idx])
	}
	l := strings.ToLower(s)
	switch {
	case s == "Windows 电脑" || strings.Contains(l, "windows"):
		return "桌面电脑"
	case strings.Contains(l, "macintosh") || strings.Contains(l, "macbook"):
		return "苹果电脑"
	case l == "x11" || l == "linux":
		return "开源桌面设备"
	default:
		return s
	}
}

func normalizeReferrerLabel(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "直接访问"
	}
	if s == "微信或 QQ 分享" {
		return "微信或社交分享"
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") || strings.Contains(s, ".") {
		return normalizeReferrer(s)
	}
	return s
}

func normalizeTimezone(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	switch s {
	case "Asia/Shanghai", "Asia/Chongqing", "Asia/Beijing", "Asia/Harbin", "Asia/Urumqi", "CST", "UTC+8", "+08:00":
		return "北京时间（上海）"
	case "Asia/Hong_Kong":
		return "中国香港时间"
	case "Asia/Taipei":
		return "中国台北时间"
	case "Asia/Macau":
		return "中国澳门时间"
	case "Asia/Tokyo":
		return "日本东京时间"
	case "Asia/Singapore":
		return "新加坡时间"
	case "Asia/Seoul":
		return "韩国首尔时间"
	case "UTC", "Etc/UTC", "GMT":
		return "世界标准时间"
	}
	if strings.HasPrefix(s, "America/") {
		return "美洲地区时区"
	}
	if strings.HasPrefix(s, "Europe/") {
		return "欧洲地区时区"
	}
	if strings.HasPrefix(s, "Asia/") {
		return "亚洲其他时区"
	}
	return s
}

func normalizeHardwareSpec(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "GB 内存", "G 内存")
	s = strings.ReplaceAll(s, "GB内存", "G 内存")
	return s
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
	case strings.Contains(l, "windows nt"):
		osName = "微软桌面系统"
	case strings.Contains(l, "mac os x") || strings.Contains(l, "macintosh"):
		osName = "苹果桌面系统"
	case strings.Contains(l, "linux"):
		osName = "开源桌面系统"
	default:
		osName = "其他系统"
	}

	switch {
	case strings.Contains(l, "okhttp") || strings.Contains(l, "liuxia-android"):
		browserName = "流匣安卓端"
	case strings.Contains(l, "micromessenger"):
		browserName = "微信内置"
	case strings.Contains(l, "qq/") || strings.Contains(l, "mqqbrowser"):
		browserName = "腾讯浏览器"
	case strings.Contains(l, "quark"):
		browserName = "夸克浏览器"
	case strings.Contains(l, "edg/"):
		browserName = "微软浏览器"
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
		deviceModel = "桌面电脑"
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
		return "微信或社交分享"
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
	case "cellular":
		return "蜂窝移动网络"
	case "5g":
		return "高速移动网络"
	case "4g", "高速宽带 / 4g":
		return "高速宽带或移动网络"
	case "3g":
		return "标准移动网络"
	case "2g", "slow-2g":
		return "弱网环境"
	default:
		return raw
	}
}

func isPureASCII(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r > 127 {
			return false
		}
	}
	return true
}

func normalizeISP(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	l := strings.ToLower(s)
	switch {
	case strings.Contains(l, "china mobile") || strings.Contains(s, "移动"):
		return "中国移动"
	case strings.Contains(l, "china telecom") || strings.Contains(l, "chinanet") || strings.Contains(s, "电信"):
		return "中国电信"
	case strings.Contains(l, "china unicom") || strings.Contains(s, "联通"):
		return "中国联通"
	case strings.Contains(l, "chunghwa") || strings.Contains(s, "中华电信") || strings.Contains(s, "中華電信"):
		return "中华电信（台湾）"
	case strings.Contains(l, "taiwan mobile") || strings.Contains(s, "台湾大哥大"):
		return "台湾大哥大"
	case strings.Contains(l, "far eastone") || strings.Contains(s, "远传"):
		return "远传电信（台湾）"
	case strings.Contains(l, "hkbn") || strings.Contains(s, "香港宽频"):
		return "香港宽频"
	case strings.Contains(l, "pccw") || strings.Contains(l, "hkt") || strings.Contains(l, "hgc"):
		return "香港电讯"
	case strings.Contains(l, "alibaba") || strings.Contains(l, "aliyun") || strings.Contains(s, "阿里"):
		return "阿里云网络"
	case strings.Contains(l, "tencent") || strings.Contains(s, "腾讯"):
		return "腾讯云网络"
	case strings.Contains(l, "huawei") || strings.Contains(s, "华为"):
		return "华为云网络"
	case strings.Contains(l, "cloudflare") || strings.Contains(l, "amazon") || strings.Contains(l, "google") || strings.Contains(l, "microsoft") || strings.Contains(l, "digitalocean") || strings.Contains(l, "oracle"):
		return "海外云节点"
	case isPureASCII(s):
		return "海外运营商"
	default:
		return s
	}
}

func normalizeDisplayProvince(country, rawProv string) string {
	p := NormalizeProvince(rawProv)
	if p == "" {
		// Check if country itself is Taiwan / HK / Macau
		if cp := NormalizeProvince(country); cp == "台湾省" || cp == "香港特别行政区" || cp == "澳门特别行政区" {
			return cp
		}
		return "未知地区"
	}
	if _, isCN := cnProvincesSet[p]; isCN {
		return p
	}
	if p == "局域网" || p == "解析中" || p == "未知地区" {
		return p
	}
	// Check if raw country indicates Taiwan / HK / Macau even if province was unrecognized
	if cp := NormalizeProvince(country); cp == "台湾省" || cp == "香港特别行政区" || cp == "澳门特别行政区" {
		return cp
	}
	normCountry := normalizeCountry(country)
	// Non-China country with a non-CN province (including Chinese-translated states like 加利福尼亚/东京)
	if normCountry != "" && normCountry != "中国" && normCountry != "本地" && normCountry != "未知" {
		if !isPureASCII(normCountry) {
			return "海外 · " + normCountry
		}
		return "海外地区"
	}
	if isPureASCII(p) {
		return "海外地区"
	}
	return p
}

func normalizeDisplayCity(province, raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || isPureASCII(s) {
		return ""
	}
	if s == province || NormalizeProvince(s) == province && (province == "北京市" || province == "上海市" || province == "天津市" || province == "重庆市" || province == "香港特别行政区" || province == "澳门特别行政区") {
		return ""
	}
	return s
}

func humanizeActionDetail(eventType, path, actionDetail string) string {
	det := strings.TrimSpace(actionDetail)
	if det != "" && !strings.HasPrefix(det, "/") {
		switch det {
		case "建立局域网直连信令":
			return "局域网设备互传配对"
		case "进入网页互传工作台":
			return "打开网页互传工作台"
		case "主动上传诊断日志":
			return "客户端诊断日志上报"
		case "安卓端启动更新检测":
			return "安卓端启动检查更新"
		}
		return det
	}
	p := strings.TrimSpace(path)
	if p == "" && strings.HasPrefix(det, "/") {
		p = det
	}
	if strings.Contains(p, "download=") {
		return "下载安卓安装包"
	}
	if qIdx := strings.IndexByte(p, '?'); qIdx >= 0 {
		p = p[:qIdx]
	}
	switch {
	case eventType == "apk_download" || eventType == "download_click" ||
		strings.HasPrefix(p, "/dl/") ||
		(strings.Contains(p, "/releases/") && strings.Contains(p, "/download")):
		return "下载安卓安装包"
	case eventType == "signal_connect" || strings.HasPrefix(p, "/api/v1/ws/signal"):
		return "局域网设备互传配对"
	case eventType == "relay_connect" || strings.HasPrefix(p, "/api/v1/ws/relay"):
		return "跨网加密转发通道"
	case eventType == "app_launch" || strings.HasPrefix(p, "/api/v1/client/check-update"):
		return "安卓端启动检查更新"
	case eventType == "diagnostic_upload" || strings.HasPrefix(p, "/api/v1/client/telemetry") || strings.HasPrefix(p, "/api/v1/client/crash"):
		return "客户端诊断日志上报"
	case strings.HasPrefix(p, "/api/v1/client/resources"):
		return "按需下载离线资源包"
	case strings.HasPrefix(p, "/api/v1/client/cloud-config"):
		return "同步机型云控策略"
	case strings.HasPrefix(p, "/api/v1/public/announcements"):
		return "拉取全局公告通知"
	case eventType == "transfer_enter" || strings.HasPrefix(p, "/transfer"):
		return "打开网页互传工作台"
	case p == "/" || p == "" || eventType == "web_visit":
		return "访问流匣官网首页"
	case strings.HasPrefix(p, "/api/"):
		return "系统服务接口访问"
	default:
		return p
	}
}

func inferActionDetail(eventType, path string) string {
	return humanizeActionDetail(eventType, path, "")
}

func trimMax(s string, max int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) > max {
		return string(runes[:max])
	}
	return s
}
