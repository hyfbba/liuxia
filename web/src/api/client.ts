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
  createdAt: string;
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

export interface DashboardData {
  signaling: {
    onlinePeers: number;
    activeLanRooms: number;
    pairedSessions: number;
  };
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
  getLatestRelease: (abi = 'arm64-v8a') =>
    requestJSON<ReleaseInfo>(`/api/v1/public/latest?abi=${encodeURIComponent(abi)}`),
  getPublicReleases: () => requestJSON<{ releases: ReleaseInfo[] }>('/api/v1/public/releases'),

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

  adminListCrashes: () => requestJSON<{ crashes: CrashReportInfo[] }>('/api/v1/admin/crashes'),
  adminListAuditLogs: () => requestJSON<{ logs: AuditLogInfo[] }>('/api/v1/admin/audit-logs')
};
