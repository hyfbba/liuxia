import { useEffect, useState } from 'react';
import { api, type AuditLogInfo, type CrashReportInfo } from '../../api/client';

export function CrashesPanel() {
  const [crashes, setCrashes] = useState<CrashReportInfo[]>([]);
  const [logs, setLogs] = useState<AuditLogInfo[]>([]);

  useEffect(() => {
    api.adminListCrashes().then((res) => setCrashes(res.crashes || [])).catch(() => {});
    api.adminListAuditLogs().then((res) => setLogs(res.logs || [])).catch(() => {});
  }, []);

  return (
    <div style={{ display: 'grid', gap: 24 }}>
      <div>
        <h1 style={{ fontSize: 24 }}>脱敏诊断反馈与管理审计</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-tertiary)' }}>
          仅收录用户主动授权并自动脱敏本地路径后的诊断日志，以及全部后台管理操作留痕
        </p>
      </div>

      <section style={{ display: 'grid', gap: 12 }}>
        <h2 style={{ fontSize: 18 }}>客户端诊断与耗时记录（{crashes.length}）</h2>
        <div tabIndex={0} role="region" aria-label="客户端诊断日志表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>版本</th>
                <th>机型与系统</th>
                <th>模块</th>
                <th>异常类型</th>
                <th>耗时</th>
              </tr>
            </thead>
            <tbody>
              {crashes.map((c) => (
                <tr key={c.id}>
                  <th>{c.createdAt.replace('T', ' ').slice(0, 19)}</th>
                  <td data-label="版本">v{c.appVersion}</td>
                  <td data-label="机型与系统">
                    {c.deviceBrand} {c.deviceModel}（API {c.androidSdk}）
                  </td>
                  <td data-label="模块">{c.module}</td>
                  <td data-label="异常类型">{c.errorType}</td>
                  <td data-label="耗时">{c.durationMs} 毫秒</td>
                </tr>
              ))}
              {crashes.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                    暂无客户端诊断上报
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ display: 'grid', gap: 12 }}>
        <h2 style={{ fontSize: 18 }}>后台操作审计日志（{logs.length}）</h2>
        <div tabIndex={0} role="region" aria-label="后台审计日志表" className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>管理员</th>
                <th>操作项</th>
                <th>目标</th>
                <th>来源地址</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <th>{l.createdAt.replace('T', ' ').slice(0, 19)}</th>
                  <td data-label="管理员">{l.adminUser}</td>
                  <td data-label="操作项" className="mono">{l.action}</td>
                  <td data-label="目标">{l.target}</td>
                  <td data-label="来源地址" className="mono">{l.ip}</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-tertiary)', padding: 24 }}>
                    暂无审计日志
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
