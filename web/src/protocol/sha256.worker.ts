import { StreamingSha256 } from './sha256';

type WorkerRequest =
  | { type: 'init'; id: number }
  | { type: 'update'; id: number; buffer: ArrayBuffer }
  | { type: 'finalize'; id: number }
  | { type: 'abort'; id: number };

const sessions = new Map<number, StreamingSha256>();

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;
  switch (msg.type) {
    case 'init':
      sessions.set(msg.id, new StreamingSha256());
      break;
    case 'update': {
      const hasher = sessions.get(msg.id);
      if (hasher && msg.buffer) {
        hasher.update(new Uint8Array(msg.buffer));
      }
      break;
    }
    case 'finalize': {
      const hasher = sessions.get(msg.id);
      sessions.delete(msg.id);
      const hex = hasher ? hasher.hex() : new StreamingSha256().hex();
      self.postMessage({ type: 'digest', id: msg.id, hex });
      break;
    }
    case 'abort':
      sessions.delete(msg.id);
      break;
  }
};
