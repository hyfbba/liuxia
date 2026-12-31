export interface ReleaseInfo {
  id: number;
  versionName: string;
  versionCode: number;
  abi: string;
  channel: string;
  fileSize: number;
  sha256: string;
  changelog: string;
  minOsSdk: number;
  forceUpdate: boolean;
  rolloutPercent: number;
  targetModels: string[];
  status: string;
  downloadCount: number;
  downloadUrl: string;
  createdAt: string;
}

export interface ResourcePackInfo {
  id: number;
  packKey: string;
  name: string;
  category: string;
  version: string;
  fileSize: number;
  sha256: string;
  enabled: boolean;
  downloadCount: number;
  downloadUrl: string;
  updatedAt: string;
}

export interface CloudConfigRule {
  id: number;
  ruleName: string;
  brandPattern: string;
  modelPattern: string;
  minSdk: number;
  maxSdk: number;
  configJson: string;
  priority: number;
  enabled: boolean;
  updatedAt: string;
}

export interface StackFrame {
  raw: string;
  isAppFrame: boolean;
}

export interface CrashReportInfo {
  id: number;
  appVersion: string;
  versionCode: number;
  deviceBrand: string;
  deviceModel: string;
  androidSdk: number;
  module: string;
  errorType: string;
  stackTrace: string;
  durationMs: number;
  severity: string;
  category: string;
  fingerprint: string;
  rootCauseFrame: string;
  diagnosisSummary: string;
  suggestedFix: string;
  userNote: string;
  status: string;
  adminNote: string;
  recommendCloudRule: boolean;
  highlightedFrames?: StackFrame[];
  createdAt: string;
  updatedAt: string;
}

export interface IssueGroupInfo {
  fingerprint: string;
  category: string;
  severity: string;
  errorType: string;
  rootCauseFrame: string;
  diagnosisSummary: string;
  suggestedFix: string;
  count: number;
  openCount: number;
  affectedModels: number;
  latestVersion: string;
  firstSeen: string;
  lastSeen: string;
  sampleId: number;
}

export interface DiagnosticsSummary {
  totalCount: number;
  openCount: number;
  fatalCount: number;
  resolvedCount: number;
  uniqueGroups: number;
}

export interface ParsedLogAnalysis {
  severity: string;
  category: string;
  exceptionClass: string;
  rootCauseFrame: string;
  fingerprint: string;
  diagnosisSummary: string;
  suggestedFix: string;
  recommendCloudRule: boolean;
  highlightedFrames: StackFrame[];
}

export interface AuditLogInfo {
  id: number;
  adminUser: string;
  action: string;
  target: string;
  detailJson: string;
  ip: string;
  createdAt: string;
}

export interface LiveEventInfo {
  id: number;
  kind: 'visit' | 'download' | 'signal' | 'relay' | 'diagnostic' | 'admin' | 'presence' | string;
  level: 'info' | 'success' | 'warn' | string;
  title: string;
  detail: string;
  createdAt: string;
}

export interface OnlineDeviceInfo {
  deviceId: string;
  deviceName: string;
  clientType: 'android' | 'desktop' | 'mobile' | string;
  brand?: string;
  model?: string;
  osName?: string;
  browserName?: string;
  appVersion?: string;
  versionCode?: number;
  abi?: string;
  screenRes?: string;
  hardwareSpec?: string;
  networkType?: string;
  batteryLevel: number;
  isCharging: boolean;
  currentView: string;
  ip: string;
  province: string;
  city?: string;
  isp?: string;
  signalOnline: boolean;
  paired: boolean;
  pairedWithName?: string;
  peerId?: string;
  lanRoomTag?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  onlineSec: number;
  source: 'presence' | 'signal' | 'both' | string;
}

export interface OnlineSummaryInfo {
  totalOnline: number;
  androidOnline: number;
  desktopOnline: number;
  mobileOnline: number;
  signalOnline: number;
  pairedCount: number;
}

export interface OnlineDevicesResponse {
  summary: OnlineSummaryInfo;
  devices: OnlineDeviceInfo[];
  serverTime: string;
}

export interface DeviceCommandInfo {
  id: string;
  type: 'request_diag' | 'toast_notice' | string;
  message?: string;
  issuedAt: string;
}

export interface PresenceHeartbeatPayload {
  deviceId?: string;
  status?: 'online' | 'background' | 'offline';
  deviceName?: string;
  clientType?: 'android' | 'desktop' | 'mobile' | string;
  brand?: string;
  model?: string;
  osName?: string;
  screenRes?: string;
  hardwareSpec?: string;
  networkType?: string;
  currentView?: string;
}

export interface FeedbackItemInfo {
  id: number;
  category: 'bug' | 'feature' | 'experience' | 'other' | string;
  content: string;
  contact: string;
  clientType: string;
  appVersion: string;
  deviceModel: string;
  ip: string;
  province: string;
  status: 'open' | 'reviewing' | 'resolved' | 'closed' | string;
  adminReply: string;
  createdAt: string;
  updatedAt: string;
}

export interface BlockedIpInfo {
  id: number;
  ip: string;
  reason: string;
  hitCount: number;
  lastHitAt: string;
  expiresAt: string;
  createdAt: string;
  expired?: boolean;
  isCidr?: boolean;
  isDevice?: boolean;
  kickedConnections?: number;
  selfIpMatched?: boolean;
}

export interface BlocklistCheckResult {
  ip: string;
  blocked: boolean;
  matchedRule: BlockedIpInfo | null;
}

export interface AlertConfigInfo {
  enabled: boolean;
  provider: 'feishu' | 'dingtalk' | 'wecom' | 'generic' | string;
  webhookUrl: string;
  notifyCrash: boolean;
  notifyLoginFail: boolean;
  notifyFeedback: boolean;
  notifyRelay: boolean;
  // Email SMTP + Scheduled Status Report
  emailEnabled?: boolean;
  smtpProvider?: '163' | 'qq' | '126' | 'aliyun' | 'gmail' | 'outlook' | 'custom' | string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: 'ssl' | 'starttls' | string;
  smtpUsername?: string;
  smtpPassword?: string;
  smtpPasswordSet?: boolean;
  clearSmtpPassword?: boolean;
  emailFrom?: string;
  emailTo?: string;
  notifyAdminLogin?: boolean;
  notifyHostWarn?: boolean;
  notifyStartup?: boolean;
  dailyReportEnabled?: boolean;
  dailyReportHour?: number;
  lastDailyReportDate?: string;
  lastEmailStatus?: '' | 'ok' | 'error' | string;
  lastEmailError?: string;
  lastEmailAt?: string;
  updatedAt?: string;
}

export interface EmailAlertUpdatePayload {
  emailEnabled: boolean;
  smtpProvider: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: string;
  smtpUsername: string;
  smtpPassword?: string;
  clearSmtpPassword?: boolean;
  emailFrom: string;
  emailTo: string;
  notifyCrash?: boolean;
  notifyLoginFail?: boolean;
  notifyFeedback?: boolean;
  notifyRelay?: boolean;
  notifyAdminLogin: boolean;
  notifyHostWarn: boolean;
  notifyStartup: boolean;
  dailyReportEnabled: boolean;
  dailyReportHour: number;
}

export interface AlertHistoryInfo {
  id: number;
  channel?: 'webhook' | 'email' | string;
  eventType: string;
  title: string;
  content: string;
  status: string;
  errorMsg: string;
  createdAt: string;
}

export interface RetentionSettingsInfo {
  usageDays: number;
  auditDays: number;
  crashDays: number;
  alertDays: number;
  autoEnabled: boolean;
  lastPrunedAt?: string;
  updatedAt?: string;
}

export interface PruneResultInfo {
  usageDeleted: number;
  auditDeleted: number;
  crashDeleted: number;
  alertDeleted: number;
  prunedAt: string;
}

export interface AdminSessionEntry {
  id: string;
  username: string;
  ip: string;
  lastSeenAt: string;
  expiresAt: string;
}

export interface AdminSessionSummary {
  username: string;
  tokenVersion: number;
  lastLoginAt: string;
  activeCount: number;
  currentSessionId?: string;
  sessions: AdminSessionEntry[];
}

export interface RelaySettingsInfo {
  relayEnabled: boolean;
  maxConcurrentSessions: number;
  maxBytesPerSec: number;
  globalMaxBytesPerSec?: number;
  idleTimeoutSec: number;
  updatedAt?: string;
}

export interface ActiveRelaySessionInfo {
  sessionId: string;
  durationSec: number;
  forwardedBytes: number;
}

export interface LivePeerInfo {
  peerId: string;
  clientId?: string;
  visitorId?: string;
  name: string;
  deviceType: string;
  ip?: string;
  appVersion?: string;
  deviceModel?: string;
  osName?: string;
  lanRoomTag: string;
  connectedSec: number;
  paired: boolean;
  pairedWithName?: string;
}

export interface AnnouncementInfo {
  id: number;
  title: string;
  content: string;
  level: 'info' | 'warning' | 'urgent';
  targetVersion: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AnalyticsSummary {
  totalUniqueUsers: number;
  todayUniqueUsers: number;
  yesterdayUniqueUsers?: number;
  weekUniqueUsers: number;
  totalEvents: number;
  todayEvents: number;
  yesterdayEvents?: number;
  provinceCount: number;
  avgDwellSec?: number;
  returnVisitorRate?: number;
  totalDownloads?: number;
  todayDownloads?: number;
  yesterdayDownloads?: number;
  toolUses?: number;
  sparkline7d?: DailyTrendPoint[];
}

export interface RuntimeSampleInfo {
  timeLabel: string;
  heapMB: number;
  goroutines: number;
  onlinePeers: number;
  relayMBps: number;
}

export interface HealthCheckItem {
  key: string;
  title: string;
  status: 'ok' | 'warn' | 'error';
  detail: string;
  actionTab: string;
}

export interface HostMetricsInfo {
  os: string;
  arch: string;
  cpuCores: number;
  cpuPercent: number;
  load1: number;
  load5: number;
  load15: number;
  memTotalBytes: number;
  memUsedBytes: number;
  memAvailBytes: number;
  memUsedPercent: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  diskAvailBytes: number;
  diskUsedPercent: number;
  hostUptimeSec: number;
  supported: boolean;
}

export interface SSLCertInfo {
  domain: string;
  issuer: string;
  notAfter: string;
  daysRemaining: number;
  status: 'ok' | 'warn' | 'critical' | 'unknown' | string;
  error?: string;
  checkedAt: string;
}

export interface HealthCheckupInfo {
  score: number;
  storedUserBytes: number;
  host?: HostMetricsInfo;
  sslCert?: SSLCertInfo;
  checks: HealthCheckItem[];
  checkedAt: string;
}

export interface DailyTrendPoint {
  date: string;
  uniqueVisitors: number;
  totalEvents: number;
  downloads: number;
}

export interface HourlyTrendPoint {
  hour: string;
  uniqueVisitors: number;
  totalEvents: number;
}

export interface ProvinceStat {
  province: string;
  uniqueVisitors: number;
  events: number;
  sharePercent: number;
}

export interface BreakdownItem {
  key: string;
  label: string;
  count: number;
}

export interface RecentVisitInfo {
  id: number;
  visitorHash?: string;
  ip: string;
  country: string;
  province: string;
  city: string;
  isp: string;
  eventType: string;
  clientType: string;
  appVersion: string;
  path: string;
  osName?: string;
  browserName?: string;
  deviceModel?: string;
  screenRes?: string;
  referrerHost?: string;
  language?: string;
  timezone?: string;
  networkType?: string;
  hardwareSpec?: string;
  dwellSec?: number;
  actionDetail?: string;
  visitCount?: number;
  createdAt: string;
}

export interface AnalyticsOverview {
  summary: AnalyticsSummary;
  dailyTrend: DailyTrendPoint[];
  hourlyTrend?: HourlyTrendPoint[];
  provinceStats: ProvinceStat[];
  clientStats: BreakdownItem[];
  eventStats: BreakdownItem[];
  osStats?: BreakdownItem[];
  browserStats?: BreakdownItem[];
  referrerStats?: BreakdownItem[];
  resolutionStats?: BreakdownItem[];
  actionStats?: BreakdownItem[];
  funnelStats?: BreakdownItem[];
  recentVisits: RecentVisitInfo[];
}

export interface PingVisitPayload {
  path: string;
  eventType?: 'web_visit' | 'tool_use' | 'transfer_enter' | 'download_click' | 'page_dwell';
  clientType?: string;
  appVersion?: string;
  visitorId?: string;
  actionDetail?: string;
  referrer?: string;
  screenRes?: string;
  language?: string;
  timezone?: string;
  networkType?: string;
  hardwareSpec?: string;
  deviceModel?: string;
  dwellSec?: number;
}

export interface DashboardData {
  signaling: {
    onlinePeers: number;
    activeLanRooms: number;
    pairedSessions: number;
  };
  livePeers: LivePeerInfo[];
  onlineDevices?: OnlineDeviceInfo[];
  onlineSummary?: OnlineSummaryInfo;
  relay: {
    relayEnabled?: boolean;
    activeSessions: number;
    totalForwardedBytes: number;
    currentBytesPerSec: number;
    storedUserBytes: number;
    maxConcurrentSessions: number;
    maxBytesPerSec: number;
    globalMaxBytesPerSec?: number;
    idleTimeoutSec: number;
    sessions?: ActiveRelaySessionInfo[];
  };
  totalDownloads: number;
  crashCount: number;
  diagnostics?: DiagnosticsSummary;
  analytics?: AnalyticsSummary;
  activeAnnouncements?: number;
  openFeedbackCount?: number;
  blockedIpCount?: number;
  runtimeHistory?: RuntimeSampleInfo[];
  host?: HostMetricsInfo;
  sslCert?: SSLCertInfo;
  system?: {
    uptimeSec: number;
    goroutines: number;
    heapAllocBytes: number;
    diskReleasesBytes: number;
    diskResourcesBytes: number;
    diskDbBytes: number;
    goVersion: string;
  };
  serverTime: string;
}

type UnauthorizedHandler = () => void;
const unauthorizedListeners = new Set<UnauthorizedHandler>();

export function onAdminUnauthorized(fn: UnauthorizedHandler): () => void {
  unauthorizedListeners.add(fn);
  return () => {
    unauthorizedListeners.delete(fn);
  };
}

export function formatLocalTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso.replace('T', ' ').slice(0, 19);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function requestJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init
  });
  if (res.status === 401 && url.startsWith('/api/v1/admin/') && !url.endsWith('/login') && !url.endsWith('/me')) {
    unauthorizedListeners.forEach((fn) => fn());
  }
  if (!res.ok) {
    let msg = `请求失败（${res.status}）`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export function uploadFormWithProgress<T>(
  url: string,
  form: FormData,
  onProgress?: (info: { loaded: number; total: number; ratio: number; bytesPerSec: number }) => void
): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    const startMs = performance.now();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        const elapsedSec = Math.max(0.05, (performance.now() - startMs) / 1000);
        onProgress({
          loaded: ev.loaded,
          total: ev.total,
          ratio: ev.total > 0 ? Math.min(1, ev.loaded / ev.total) : 0,
          bytesPerSec: Math.round(ev.loaded / elapsedSec)
        });
      }
    };
    xhr.onload = () => {
      if (xhr.status === 401 && url.startsWith('/api/v1/admin/')) {
        unauthorizedListeners.forEach((fn) => fn());
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          reject(new Error('服务器返回格式异常'));
        }
        return;
      }
      let msg = `上传失败（${xhr.status}）`;
      try {
        const body = JSON.parse(xhr.responseText);
        if (body?.error) msg = body.error;
      } catch {
        // ignore
      }
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error('网络中断，上传失败'));
    xhr.onabort = () => reject(new Error('已取消上传'));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

export const api = {
  pingVisit: (payload: string | PingVisitPayload) => {
    const body = typeof payload === 'string' ? { path: payload } : payload;
    return fetch('/api/v1/public/ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: body.eventType === 'page_dwell'
    }).catch(() => {});
  },

  sendPresence: async (payload: PresenceHeartbeatPayload): Promise<{ status?: string; deviceId?: string; commands?: DeviceCommandInfo[] } | null> => {
    try {
      const res = await fetch('/api/v1/public/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: payload.status === 'offline'
      });
      if (!res.ok) return null;
      return (await res.json()) as { status?: string; deviceId?: string; commands?: DeviceCommandInfo[] };
    } catch {
      return null;
    }
  },

  submitPublicFeedback: (body: {
    category: string;
    content: string;
    contact?: string;
    clientType?: string;
    appVersion?: string;
    deviceModel?: string;
  }) =>
    requestJSON<FeedbackItemInfo>('/api/v1/public/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),

  getLatestRelease: (abi = 'arm64-v8a') =>
    requestJSON<ReleaseInfo>(`/api/v1/public/latest?abi=${encodeURIComponent(abi)}`),
  getPublicReleases: () => requestJSON<{ releases: ReleaseInfo[] }>('/api/v1/public/releases'),
  getActiveAnnouncements: (platform: 'web' | 'all' = 'web') =>
    requestJSON<{ announcements: AnnouncementInfo[] }>(
      `/api/v1/client/announcements${platform === 'web' ? '?platform=web' : ''}`
    ),
  testCloudConfig: (brand: string, model: string, sdk: number) =>
    requestJSON<{ matchedRules: string[]; config: Record<string, unknown> }>(
      `/api/v1/client/cloud-config?brand=${encodeURIComponent(brand)}&model=${encodeURIComponent(model)}&sdk=${sdk}`
    ),

  adminMe: () => requestJSON<{ username: string }>('/api/v1/admin/me'),
  adminLogin: (username: string, password: string) =>
    requestJSON<{ username: string }>('/api/v1/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    }),
  adminLogout: () => requestJSON<{ status: string }>('/api/v1/admin/logout', { method: 'POST' }),
  adminUpdateCredentials: (body: {
    currentPassword: string;
    newUsername: string;
    newPassword: string;
  }) =>
    requestJSON<{ username: string; status: string }>('/api/v1/admin/credentials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminDashboard: () => requestJSON<DashboardData>('/api/v1/admin/dashboard'),
  adminOnlineDevices: () => requestJSON<OnlineDevicesResponse>('/api/v1/admin/devices/online'),
  adminSendDeviceCommand: (deviceId: string, body: { type: 'request_diag' | 'toast_notice'; message?: string }) =>
    requestJSON<{ status: string; deliveredLive?: boolean; command: DeviceCommandInfo }>(
      `/api/v1/admin/devices/${encodeURIComponent(deviceId)}/command`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }
    ),
  adminDisconnectSignalingPeer: (peerId: string) =>
    requestJSON<{ status: string }>(`/api/v1/admin/signaling/peers/${encodeURIComponent(peerId)}`, {
      method: 'DELETE'
    }),
  adminHealthCheckup: () => requestJSON<HealthCheckupInfo>('/api/v1/admin/health-checkup'),
  adminAnalytics: (days = 14, province = '') =>
    requestJSON<AnalyticsOverview>(
      `/api/v1/admin/analytics?days=${days}${province ? `&province=${encodeURIComponent(province)}` : ''}`
    ),
  adminDisconnectRelaySession: (sessionId: string) =>
    requestJSON<{ status: string }>(`/api/v1/admin/relay/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE'
    }),
  adminDeleteVisit: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/analytics/visits/${id}`, { method: 'DELETE' }),
  adminBatchDeleteVisits: (ids: number[]) =>
    requestJSON<{ status: string; deleted: number }>('/api/v1/admin/analytics/visits/batch-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    }),
  adminVisitorTrajectory: (visitorHash?: string, ip?: string, limit = 80) => {
    const sp = new URLSearchParams();
    if (visitorHash) sp.set('visitorHash', visitorHash);
    if (ip) sp.set('ip', ip);
    sp.set('limit', String(limit));
    return requestJSON<{ visits: RecentVisitInfo[] }>(`/api/v1/admin/analytics/visitor?${sp.toString()}`);
  },
  adminRecentEvents: () => requestJSON<{ events: LiveEventInfo[] }>('/api/v1/admin/events/recent'),
  adminSessions: () => requestJSON<AdminSessionSummary>('/api/v1/admin/sessions'),
  adminRevokeOtherSessions: () =>
    requestJSON<{ status: string; tokenVersion: number }>('/api/v1/admin/sessions/revoke-others', {
      method: 'POST'
    }),
  adminClearAnalytics: (body: {
    mode: 'all' | 'older_than' | 'ip';
    olderThanDays?: number;
    ip?: string;
    clearGeoCache?: boolean;
  }) =>
    requestJSON<{ status: string; deleted: number }>('/api/v1/admin/analytics/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminUpdateRelaySettings: (settings: RelaySettingsInfo) =>
    requestJSON<RelaySettingsInfo>('/api/v1/admin/relay-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    }),

  adminListReleases: () => requestJSON<{ releases: ReleaseInfo[] }>('/api/v1/admin/releases'),
  adminCreateRelease: (form: FormData) =>
    requestJSON<ReleaseInfo>('/api/v1/admin/releases', { method: 'POST', body: form }),
  adminUpdateRelease: (id: number, body: Record<string, unknown>) =>
    requestJSON<ReleaseInfo>(`/api/v1/admin/releases/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminDeleteRelease: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/releases/${id}`, { method: 'DELETE' }),

  adminListResources: () => requestJSON<{ resources: ResourcePackInfo[] }>('/api/v1/admin/resources'),
  adminUpsertResource: (form: FormData) =>
    requestJSON<ResourcePackInfo>('/api/v1/admin/resources', { method: 'POST', body: form }),
  adminToggleResource: (packKey: string, enabled: boolean) =>
    requestJSON<ResourcePackInfo>(`/api/v1/admin/resources/${encodeURIComponent(packKey)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    }),
  adminDeleteResource: (packKey: string) =>
    requestJSON<{ status: string }>(`/api/v1/admin/resources/${encodeURIComponent(packKey)}`, {
      method: 'DELETE'
    }),

  adminListCloudConfigs: () => requestJSON<{ rules: CloudConfigRule[] }>('/api/v1/admin/cloud-configs'),
  adminCreateCloudConfig: (rule: Omit<CloudConfigRule, 'id' | 'updatedAt'>) =>
    requestJSON<CloudConfigRule>('/api/v1/admin/cloud-configs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rule)
    }),
  adminUpdateCloudConfig: (id: number, rule: Omit<CloudConfigRule, 'id' | 'updatedAt'>) =>
    requestJSON<CloudConfigRule>(`/api/v1/admin/cloud-configs/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rule)
    }),
  adminDeleteCloudConfig: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/cloud-configs/${id}`, { method: 'DELETE' }),

  adminListCrashes: (params?: {
    severity?: string;
    status?: string;
    fingerprint?: string;
    q?: string;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.severity) sp.set('severity', params.severity);
    if (params?.status) sp.set('status', params.status);
    if (params?.fingerprint) sp.set('fingerprint', params.fingerprint);
    if (params?.q) sp.set('q', params.q);
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return requestJSON<{
      crashes: CrashReportInfo[];
      groups: IssueGroupInfo[];
      summary: DiagnosticsSummary;
    }>(`/api/v1/admin/crashes${qs ? `?${qs}` : ''}`);
  },
  adminAnalyzeLog: (body: { module?: string; errorType?: string; stackTrace: string; userNote?: string }) =>
    requestJSON<ParsedLogAnalysis>('/api/v1/admin/crashes/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminUpdateCrashStatus: (id: number, status: string, adminNote: string) =>
    requestJSON<{ status: string }>(`/api/v1/admin/crashes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, adminNote })
    }),
  adminBatchUpdateCrashes: (ids: number[], status: string, adminNote: string) =>
    requestJSON<{ status: string; affected: number }>('/api/v1/admin/crashes/batch-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, status, adminNote })
    }),
  adminUpdateCrashGroupStatus: (fp: string, status: string, adminNote: string) =>
    requestJSON<{ status: string; affected: number }>(`/api/v1/admin/crashes/groups/${encodeURIComponent(fp)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, adminNote })
    }),
  adminDeleteCrash: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/crashes/${id}`, { method: 'DELETE' }),
  adminPruneResolvedCrashes: () =>
    requestJSON<{ deleted: number }>('/api/v1/admin/crashes/prune', { method: 'POST' }),

  adminListAnnouncements: () => requestJSON<{ announcements: AnnouncementInfo[] }>('/api/v1/admin/announcements'),
  adminCreateAnnouncement: (body: Omit<AnnouncementInfo, 'id' | 'createdAt' | 'updatedAt'>) =>
    requestJSON<AnnouncementInfo>('/api/v1/admin/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminUpdateAnnouncement: (id: number, body: Omit<AnnouncementInfo, 'id' | 'createdAt' | 'updatedAt'>) =>
    requestJSON<AnnouncementInfo>(`/api/v1/admin/announcements/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminDeleteAnnouncement: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/announcements/${id}`, { method: 'DELETE' }),

  adminListAuditLogs: () => requestJSON<{ logs: AuditLogInfo[] }>('/api/v1/admin/audit-logs'),

  adminListFeedback: (status = 'all', limit = 150) =>
    requestJSON<{ items: FeedbackItemInfo[]; openCount: number }>(
      `/api/v1/admin/feedback?status=${encodeURIComponent(status)}&limit=${limit}`
    ),
  adminUpdateFeedback: (id: number, body: { status: string; adminReply: string }) =>
    requestJSON<FeedbackItemInfo>(`/api/v1/admin/feedback/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminDeleteFeedback: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/feedback/${id}`, { method: 'DELETE' }),

  adminListBlocklist: () => requestJSON<{ items: BlockedIpInfo[]; activeCount: number }>('/api/v1/admin/security/blocklist'),
  adminAddBlocklist: (body: { ip: string; reason: string; ttlHours?: number; allowSelfIp?: boolean }) =>
    requestJSON<BlockedIpInfo>('/api/v1/admin/security/blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
  adminRemoveBlocklist: (id: number) =>
    requestJSON<{ status: string; ip: string }>(`/api/v1/admin/security/blocklist/${id}`, { method: 'DELETE' }),
  adminPruneExpiredBlocklist: () =>
    requestJSON<{ status: string; deleted: number; activeCount: number }>('/api/v1/admin/security/blocklist/prune-expired', {
      method: 'POST'
    }),
  adminCheckBlocklistIp: (ip: string) =>
    requestJSON<BlocklistCheckResult>(`/api/v1/admin/security/blocklist/check?ip=${encodeURIComponent(ip)}`),

  adminGetAlertConfig: () => requestJSON<AlertConfigInfo>('/api/v1/admin/alerts/config'),
  adminUpdateAlertConfig: (cfg: AlertConfigInfo) =>
    requestJSON<AlertConfigInfo>('/api/v1/admin/alerts/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg)
    }),
  adminTestAlert: () => requestJSON<{ status: string }>('/api/v1/admin/alerts/test', { method: 'POST' }),
  adminUpdateEmailAlertConfig: (payload: EmailAlertUpdatePayload) =>
    requestJSON<AlertConfigInfo>('/api/v1/admin/alerts/email', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  adminTestEmailAlert: () => requestJSON<{ status: string }>('/api/v1/admin/alerts/email/test', { method: 'POST' }),
  adminSendStatusReportNow: () =>
    requestJSON<{ status: string; healthScore: number }>('/api/v1/admin/alerts/email/report-now', { method: 'POST' }),
  adminListAlertHistory: (limit = 60) =>
    requestJSON<{ items: AlertHistoryInfo[] }>(`/api/v1/admin/alerts/history?limit=${limit}`),
  adminDeleteAlertHistoryItem: (id: number) =>
    requestJSON<{ status: string; id: number }>(`/api/v1/admin/alerts/history/${id}`, { method: 'DELETE' }),
  adminDeleteAlertHistoryBatch: (body: { ids?: number[]; channel?: 'all' | 'email' | 'webhook' }) =>
    requestJSON<{ status: string; deleted: number }>('/api/v1/admin/alerts/history/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),

  adminGetRetention: () => requestJSON<RetentionSettingsInfo>('/api/v1/admin/maintenance/retention'),
  adminUpdateRetention: (cfg: RetentionSettingsInfo) =>
    requestJSON<RetentionSettingsInfo>('/api/v1/admin/maintenance/retention', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg)
    }),
  adminPruneData: () => requestJSON<PruneResultInfo>('/api/v1/admin/maintenance/prune', { method: 'POST' })
};
