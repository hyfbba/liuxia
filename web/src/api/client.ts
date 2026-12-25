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

export interface RelaySettingsInfo {
  maxConcurrentSessions: number;
  maxBytesPerSec: number;
  idleTimeoutSec: number;
  updatedAt?: string;
}

export interface LivePeerInfo {
  peerId: string;
  name: string;
  deviceType: string;
  lanRoomTag: string;
  connectedSec: number;
  paired: boolean;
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
  weekUniqueUsers: number;
  totalEvents: number;
  todayEvents: number;
  provinceCount: number;
}

export interface DailyTrendPoint {
  date: string;
  uniqueVisitors: number;
  totalEvents: number;
  downloads: number;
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
  ip: string;
  country: string;
  province: string;
  city: string;
  isp: string;
  eventType: string;
  clientType: string;
  appVersion: string;
  path: string;
  createdAt: string;
}

export interface AnalyticsOverview {
  summary: AnalyticsSummary;
  dailyTrend: DailyTrendPoint[];
  provinceStats: ProvinceStat[];
  clientStats: BreakdownItem[];
  eventStats: BreakdownItem[];
  recentVisits: RecentVisitInfo[];
}

export interface DashboardData {
  signaling: {
    onlinePeers: number;
    activeLanRooms: number;
    pairedSessions: number;
  };
  livePeers: LivePeerInfo[];
  relay: {
    activeSessions: number;
    totalForwardedBytes: number;
    currentBytesPerSec: number;
    storedUserBytes: number;
    maxConcurrentSessions: number;
    maxBytesPerSec: number;
    idleTimeoutSec: number;
  };
  totalDownloads: number;
  crashCount: number;
  diagnostics?: DiagnosticsSummary;
  analytics?: AnalyticsSummary;
  activeAnnouncements?: number;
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

async function requestJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init
  });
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

export const api = {
  pingVisit: (path: string) =>
    fetch('/api/v1/public/ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    }).catch(() => {}),

  getLatestRelease: (abi = 'arm64-v8a') =>
    requestJSON<ReleaseInfo>(`/api/v1/public/latest?abi=${encodeURIComponent(abi)}`),
  getPublicReleases: () => requestJSON<{ releases: ReleaseInfo[] }>('/api/v1/public/releases'),
  getActiveAnnouncements: () => requestJSON<{ announcements: AnnouncementInfo[] }>('/api/v1/client/announcements'),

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
  adminAnalytics: (days = 14) => requestJSON<AnalyticsOverview>(`/api/v1/admin/analytics?days=${days}`),
  adminDeleteVisit: (id: number) =>
    requestJSON<{ status: string }>(`/api/v1/admin/analytics/visits/${id}`, { method: 'DELETE' }),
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

  adminListAuditLogs: () => requestJSON<{ logs: AuditLogInfo[] }>('/api/v1/admin/audit-logs')
};
