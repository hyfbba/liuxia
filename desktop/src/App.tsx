import { useCallback, useEffect, useRef, useState } from 'react';
import './styles/global.css';
import {
  applyThemeToDocument,
  resolveEffectiveDark,
  type ThemePresetKey,
} from './theme/themeTokens';
import {
  FALLBACK_BOOTSTRAP,
  isMiniRoute,
  isTauriRuntime,
  tauriInvoke,
  tauriListen,
  upsertTransferItem,
  type ActiveSessionSummary,
  type AppConfig,
  type BootstrapState,
  type ClipEntry,
  type DiscoveredPeer,
  type IncomingOfferEvent,
  type LegacyFileItem,
  type NavTab,
  type SasPromptEvent,
  type TransferProgress,
  type TrustedPeer,
  type VaultProgressEvent,
} from './state/appStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { PairModal } from './components/PairModal';
import { TransferView } from './views/TransferView';
import { ClipboardView } from './views/ClipboardView';
import { VaultVerifyView } from './views/VaultVerifyView';
import { SettingsView } from './views/SettingsView';
import { MiniDropView } from './views/MiniDropView';

export function App() {
  const miniMode =
    typeof window !== 'undefined' &&
    isMiniRoute(window.location.hash, window.location.pathname);

  const [boot, setBoot] = useState<BootstrapState>(FALLBACK_BOOTSTRAP);
  const [activeTab, setActiveTab] = useState<NavTab>('transfer');
  const activeTabRef = useRef<NavTab>('transfer');
  activeTabRef.current = activeTab;
  const [pairOpen, setPairOpen] = useState(false);
  const [legacyFiles, setLegacyFiles] = useState<LegacyFileItem[]>([]);
  const [incomingOffer, setIncomingOffer] = useState<IncomingOfferEvent | null>(null);
  const [sasPrompt, setSasPrompt] = useState<SasPromptEvent | null>(null);
  const [vaultProgress, setVaultProgress] = useState<VaultProgressEvent | null>(null);
  const [droppedVaultPath, setDroppedVaultPath] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [sysDark, setSysDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Follow OS color-scheme live (Modern Web Guidance)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSysDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const dark = resolveEffectiveDark(boot.config.colorMode, sysDark);
    applyThemeToDocument(
      boot.config.themePreset as ThemePresetKey,
      dark,
      boot.config.customAccentHex,
      boot.config.micaEnabled
    );
  }, [boot.config.themePreset, boot.config.colorMode, boot.config.customAccentHex, boot.config.micaEnabled, sysDark]);

  // Initial bootstrap + periodic memory readout + Tauri events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    void tauriInvoke<BootstrapState>('get_bootstrap_state')
      .then((state) => {
        if (!alive) return;
        setBoot(state);
        if (state.pendingOffers && state.pendingOffers.length > 0) {
          setIncomingOffer(state.pendingOffers[0]);
        }
        if (state.pendingSas && state.pendingSas.length > 0) {
          setSasPrompt(state.pendingSas[0]);
        }
      })
      .catch(() => {});

    const memTimer = window.setInterval(() => {
      void tauriInvoke<number>('get_process_memory_mb_cmd')
        .then((mb) => {
          if (alive) setBoot((prev) => ({ ...prev, memoryMb: mb }));
        })
        .catch(() => {});
    }, 5000);

    const unsubs: Array<Promise<() => void>> = [
      tauriListen<TransferProgress>('liuxia://transfer-progress', (p) => {
        setBoot((prev) => ({ ...prev, transfers: upsertTransferItem(prev.transfers, p) }));
      }),
      tauriListen<DiscoveredPeer[]>('liuxia://peers-updated', (peers) => {
        setBoot((prev) => ({ ...prev, peers }));
      }),
      tauriListen<ClipEntry[]>('liuxia://clipboard-updated', (clipboard) => {
        setBoot((prev) => ({ ...prev, clipboard }));
      }),
      tauriListen<ActiveSessionSummary>('liuxia://session-updated', (activeSession) => {
        setBoot((prev) => ({ ...prev, activeSession }));
      }),
      tauriListen<IncomingOfferEvent>('liuxia://incoming-offer', (offer) => {
        setIncomingOffer(offer);
      }),
      tauriListen<SasPromptEvent>('liuxia://sas-prompt', (prompt) => {
        setSasPrompt(prompt);
      }),
      tauriListen<VaultProgressEvent>('liuxia://vault-progress', (vp) => {
        setVaultProgress(vp);
      }),
      tauriListen<{ windowLabel: string; paths: string[] }>('liuxia://native-drop', (ev) => {
        if (ev.paths.length === 0) return;
        const myLabel = miniMode ? 'mini' : 'main';
        if (ev.windowLabel !== myLabel) return;
        if (!miniMode && activeTabRef.current === 'vault') {
          setDroppedVaultPath(ev.paths[0]);
          return;
        }
        void tauriInvoke('send_paths_to_peer', { paths: ev.paths }).catch((e) =>
          notify(String(e))
        );
      }),
    ];

    return () => {
      alive = false;
      window.clearInterval(memTimer);
      unsubs.forEach((p) => void p.then((fn) => fn()));
    };
  }, [miniMode, notify]);

  const handleSaveConfig = useCallback(
    async (next: AppConfig) => {
      let previous: AppConfig | null = null;
      setBoot((prev) => {
        previous = prev.config;
        return { ...prev, config: next };
      });
      if (!isTauriRuntime()) return;
      try {
        const saved = await tauriInvoke<AppConfig>('update_config', { next });
        setBoot((prev) => ({ ...prev, config: saved }));
      } catch (e) {
        if (previous) {
          const rollback = previous;
          setBoot((prev) => ({ ...prev, config: rollback }));
        }
        notify(String(e));
      }
    },
    [notify]
  );

  const handleSendPaths = useCallback(
    (paths: string[]) => {
      void tauriInvoke('send_paths_to_peer', { paths })
        .then(() => notify(`已开始千兆直传（${paths.length} 项）`))
        .catch((e) => notify(String(e)));
    },
    [notify]
  );

  const handleToggleMini = useCallback(
    (show?: boolean) => {
      void tauriInvoke<boolean>('toggle_mini_window', { show: show ?? null })
        .then((opened) =>
          setBoot((prev) => ({
            ...prev,
            config: { ...prev.config, miniWindowEnabled: opened },
          }))
        )
        .catch((e) => notify(String(e)));
    },
    [notify]
  );

  // Global desktop keyboard shortcuts
  useEffect(() => {
    if (miniMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault();
        setActiveTab('settings');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        void tauriInvoke('close_to_tray_or_exit').catch(() => {});
      } else if (e.ctrlKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        if (isTauriRuntime()) {
          const pickDir = e.shiftKey;
          void import('@tauri-apps/plugin-dialog').then(async ({ open }) => {
            const selected = await open({ multiple: !pickDir, directory: pickDir });
            if (!selected) return;
            const paths = Array.isArray(selected) ? selected : [selected];
            if (paths.length > 0) handleSendPaths(paths);
          });
        }
      } else if (e.ctrlKey && !inEditable && e.key.toLowerCase() === 'v' && (activeTab === 'transfer' || activeTab === 'clipboard')) {
        e.preventDefault();
        void tauriInvoke('send_current_clipboard')
          .then(() => notify('已快捷发送当前剪贴板'))
          .catch((err) => notify(String(err)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [miniMode, activeTab, notify]);

  if (miniMode) {
    return (
      <MiniDropView
        activeSession={boot.activeSession}
        latestTransfer={boot.transfers[0] ?? null}
        notice={toast}
        onSendPaths={handleSendPaths}
      />
    );
  }

  const refreshLegacyFiles = () => {
    void tauriInvoke<LegacyFileItem[]>('list_legacy_files')
      .then(setLegacyFiles)
      .catch((e) => notify(String(e)));
  };

  const handleConnectPeer = (peer: DiscoveredPeer) => {
    void tauriInvoke('connect_lan_v2_peer', {
      ips: peer.lanIps,
      port: peer.tcpPort,
      expectedFp16: peer.certFp16,
      pin: null,
      qrUri: null,
    })
      .then(async (info) => {
        const typed = info as { deviceId: string; trusted: boolean; name: string };
        if (!typed.trusted) {
          notify(`已连接 ${typed.name}，正在发起 6 位安全码核验…`);
          await tauriInvoke('start_sas_pairing', { deviceId: typed.deviceId });
          notify(`已信任并直连 ${typed.name}`);
        } else {
          notify(`已千兆直连 ${typed.name}`);
        }
      })
      .catch((e) => notify(String(e)));
  };

  const statusText =
    boot.activeSession.mode !== 'none'
      ? `千兆局域网直连 · ${boot.activeSession.peerName || '已连接'} · 零云流量`
      : '千兆局域网直连 · 零云流量';

  return (
    <div className="lx-shell">
      <TitleBar
        statusText={statusText}
        miniOpen={boot.config.miniWindowEnabled}
        onToggleMini={() => handleToggleMini()}
      />

      <div className="lx-body">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          memoryMb={boot.memoryMb}
          closeToTray={boot.config.closeToTray}
          bufferMb={boot.config.writeBufferMb}
        />

        <main className="lx-main">
          {activeTab === 'transfer' && (
            <TransferView
              peers={boot.peers}
              trustedPeers={boot.trustedPeers}
              activeSession={boot.activeSession}
              transfers={boot.transfers}
              legacyFiles={legacyFiles}
              incomingOffer={incomingOffer}
              sasPrompt={sasPrompt}
              onOpenPairModal={() => setPairOpen(true)}
              onConnectPeer={handleConnectPeer}
              onDisconnect={() => {
                void tauriInvoke('disconnect_peer', { deviceId: null })
                  .then(() => {
                    setLegacyFiles([]);
                    notify('已断开当前设备连接');
                  })
                  .catch((e) => notify(String(e)));
              }}
              onSendPaths={handleSendPaths}
              onRefreshLegacyFiles={refreshLegacyFiles}
              onDownloadLegacy={(item) => {
                void tauriInvoke('download_legacy_file', { item })
                  .then(() => notify(`已完成接收：${item.name}`))
                  .catch((e) => notify(String(e)));
              }}
              onOfferDecision={(transferId, accept) => {
                const cmd = accept ? 'accept_incoming_transfer' : 'reject_incoming_transfer';
                void tauriInvoke(cmd, { transferId }).catch(() => {});
                setIncomingOffer(null);
              }}
              onSasDecision={(deviceId, accept) => {
                void tauriInvoke('confirm_pair_sas', { deviceId, accept }).catch(() => {});
                setSasPrompt(null);
              }}
              onNotify={notify}
            />
          )}

          {activeTab === 'clipboard' && (
            <ClipboardView
              activeSession={boot.activeSession}
              entries={boot.clipboard}
              autoSync={boot.config.clipboardAutoSync}
              onToggleAutoSync={(enabled) =>
                void handleSaveConfig({ ...boot.config, clipboardAutoSync: enabled })
              }
              onEntriesUpdated={(clipboard) => setBoot((prev) => ({ ...prev, clipboard }))}
              onNotify={notify}
            />
          )}

          {activeTab === 'vault' && (
            <VaultVerifyView
              vaultProgress={vaultProgress}
              droppedVaultPath={droppedVaultPath}
              onConsumeDroppedPath={() => setDroppedVaultPath(null)}
              onNotify={notify}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              config={boot.config}
              trustedPeers={boot.trustedPeers}
              portableMode={boot.portableMode}
              appVersion={boot.appVersion}
              onSaveConfig={(next) => void handleSaveConfig(next)}
              onTrustedUpdated={(trustedPeers: TrustedPeer[]) =>
                setBoot((prev) => ({ ...prev, trustedPeers }))
              }
              onToggleMini={(show) => handleToggleMini(show)}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <PairModal
        open={pairOpen}
        onClose={() => setPairOpen(false)}
        onConnected={(msg, mode) => {
          notify(msg);
          if (mode === 'legacy_http') {
            void tauriInvoke<LegacyFileItem[]>('list_legacy_files')
              .then(setLegacyFiles)
              .catch(() => {});
          } else {
            setLegacyFiles([]);
          }
        }}
      />

      {toast && (
        <div className="lx-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
export default App;
