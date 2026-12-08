/**
 * PeerJS (WebRTC data channel) transport.
 *   host:  new Peer('sf-' + code), accepts incoming DataConnections
 *   guest: new Peer() then peer.connect('sf-' + code)
 * PeerJS is imported lazily so it is only downloaded for online games and
 * never loaded in unit tests.
 */
import type { DataConnection, Peer as PeerType } from 'peerjs';
import type { NetMessage } from './protocol';
import { BaseTransport, type Transport, type TransportListener } from './transport';

export function peerIdFor(code: string): string {
  return 'sf-' + code;
}

/** Error thrown when the host id for a code is already registered. */
export class CodeTakenError extends Error {
  constructor(code: string) {
    super(`Table code ${code} is already in use`);
    this.name = 'CodeTakenError';
  }
}

async function loadPeer(): Promise<typeof PeerType> {
  const mod = await import('peerjs');
  return mod.Peer;
}

class PeerConnTransport extends BaseTransport {
  constructor(
    private readonly conn: DataConnection,
    private readonly onClosed: () => void = () => {},
  ) {
    super();
    conn.on('data', (data) => this.deliver(data as NetMessage));
    conn.on('close', () => this.remoteGone());
    conn.on('error', () => this.remoteGone());
    // Some browsers never fire 'close' on the data channel; watch ICE too.
    conn.on('iceStateChanged', (state) => {
      if (state === 'failed' || state === 'closed') this.remoteGone();
    });
  }
  protected sendRaw(msg: NetMessage): void {
    void this.conn.send(msg);
  }
  protected closeRaw(): void {
    // flush: deliver anything still queued (e.g. a final 'reject') before closing.
    this.conn.close({ flush: true });
    this.onClosed();
  }
  private remoteGone(): void {
    if (this.closed) return;
    this.markClosed();
    this.onClosed();
  }
}

/** Waits for a DataConnection to open (or fail). */
function whenOpen(conn: DataConnection, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (conn.open) return resolve();
    const timer = setTimeout(() => reject(new Error('Timed out opening the connection')), timeoutMs);
    conn.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    conn.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Registers as the host for `code`. Rejects with CodeTakenError if another
 * host already owns it, or with the PeerJS error if the signalling server
 * is unreachable.
 */
export async function peerListen(code: string, timeoutMs = 15000): Promise<TransportListener> {
  const Peer = await loadPeer();
  const peer = new Peer(peerIdFor(code), { debug: 0 });
  const cbs = new Set<(t: Transport) => void>();
  const transports = new Set<PeerConnTransport>();

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      peer.destroy();
      reject(new Error('Timed out reaching the matchmaking server'));
    }, timeoutMs);
    peer.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    peer.once('error', (err) => {
      clearTimeout(timer);
      peer.destroy();
      reject(err.type === 'unavailable-id' ? new CodeTakenError(code) : err);
    });
  });

  // After opening, errors are about individual connections or the signalling
  // socket; keep running and try to stay registered for late joiners.
  peer.on('error', (err) => console.warn('[short-fuse] peer error', err.type, err));
  peer.on('disconnected', () => {
    if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1000);
  });
  peer.on('connection', (conn) => {
    whenOpen(conn, timeoutMs).then(
      () => {
        const t = new PeerConnTransport(conn, () => transports.delete(t));
        transports.add(t);
        for (const cb of cbs) cb(t);
      },
      () => conn.close(),
    );
  });

  return {
    onConnection(cb) {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    close() {
      for (const t of [...transports]) t.close();
      cbs.clear();
      peer.destroy();
    },
  };
}

/** Connects to the host for `code`. Rejects if no such table exists or it times out. */
export async function peerConnect(code: string, timeoutMs = 15000): Promise<Transport> {
  const Peer = await loadPeer();
  const peer = new Peer({ debug: 0 });
  try {
    const conn = await new Promise<DataConnection>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to the table')), timeoutMs);
      peer.once('error', (err) => {
        clearTimeout(timer);
        reject(err.type === 'peer-unavailable' ? new Error(`No table found with code ${code}`) : err);
      });
      peer.once('open', () => {
        const conn = peer.connect(peerIdFor(code), { serialization: 'json', reliable: true });
        whenOpen(conn, timeoutMs).then(
          () => {
            clearTimeout(timer);
            resolve(conn);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    });
    peer.on('error', (err) => console.warn('[short-fuse] peer error', err.type, err));
    return new PeerConnTransport(conn, () => peer.destroy());
  } catch (err) {
    peer.destroy();
    throw err;
  }
}
