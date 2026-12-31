import { StreamingSha256 } from './sha256';

interface PendingDigest {
  resolve: (hex: string) => void;
  reject: (err: Error) => void;
}

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let nextSessionId = 1;
const pendingDigests = new Map<number, PendingDigest>();

function getSha256Worker(): Worker | null {
  if (workerUnavailable || typeof Worker === 'undefined') {
    return null;
  }
  if (sharedWorker) {
    return sharedWorker;
  }
  try {
    const w = new Worker(new URL('./sha256.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<{ type?: string; id?: number; hex?: string }>) => {
      const data = ev.data;
      if (data?.type === 'digest' && typeof data.id === 'number') {
        const pending = pendingDigests.get(data.id);
        if (pending) {
          pendingDigests.delete(data.id);
          pending.resolve(String(data.hex || ''));
        }
      }
    };
    w.onerror = () => {
      workerUnavailable = true;
      sharedWorker = null;
      for (const [id, pending] of pendingDigests.entries()) {
        pendingDigests.delete(id);
        pending.reject(new Error('SHA-256 后台工作线程异常'));
      }
      try {
        w.terminate();
      } catch {
        // ignore
      }
    };
    sharedWorker = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/**
 * Off-main-thread incremental SHA-256 session backed by a same-origin module Web Worker
 * with transparent main-thread fallback when Web Workers are unavailable (e.g. Node/Vitest).
 */
export class AsyncStreamingSha256 {
  private readonly worker: Worker | null;
  private readonly sessionId: number;
  private readonly fallback: StreamingSha256 | null;
  private finished = false;

  constructor() {
    const w = getSha256Worker();
    if (w) {
      this.worker = w;
      this.sessionId = nextSessionId++;
      this.fallback = null;
      w.postMessage({ type: 'init', id: this.sessionId });
    } else {
      this.worker = null;
      this.sessionId = 0;
      this.fallback = new StreamingSha256();
    }
  }

  /** Transfers ownership of buffer zero-copy into the background SHA-256 worker. */
  updateTransfer(buffer: ArrayBuffer): void {
    if (this.finished) return;
    if (this.worker) {
      this.worker.postMessage({ type: 'update', id: this.sessionId, buffer }, [buffer]);
    } else {
      this.fallback?.update(new Uint8Array(buffer));
    }
  }

  /** Copies a Uint8Array slice and offloads hashing to the worker without detaching caller buffers. */
  updateCopy(bytes: Uint8Array): void {
    if (this.finished || bytes.byteLength === 0) return;
    if (this.worker) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const buf = copy.buffer;
      this.worker.postMessage({ type: 'update', id: this.sessionId, buffer: buf }, [buf]);
    } else {
      this.fallback?.update(bytes);
    }
  }

  async finalize(): Promise<string> {
    if (this.finished) {
      return new StreamingSha256().hex();
    }
    this.finished = true;
    if (this.worker) {
      return new Promise<string>((resolve, reject) => {
        pendingDigests.set(this.sessionId, { resolve, reject });
        this.worker!.postMessage({ type: 'finalize', id: this.sessionId });
      });
    }
    return this.fallback ? this.fallback.hex() : new StreamingSha256().hex();
  }

  abort(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.worker) {
      pendingDigests.delete(this.sessionId);
      try {
        this.worker.postMessage({ type: 'abort', id: this.sessionId });
      } catch {
        // ignore
      }
    }
  }
}
