/**
 * Message transport abstraction shared by PeerJS, BroadcastChannel and the
 * in-memory pair used by tests. Messages are plain JSON-compatible objects.
 *
 * Transports buffer incoming messages until the first onMessage subscriber
 * is attached, so a freshly accepted connection never loses its first message.
 */
import type { NetMessage } from './protocol';

export interface Transport {
  send(msg: NetMessage): void;
  /** Returns an unsubscribe function. */
  onMessage(cb: (msg: NetMessage) => void): () => void;
  /** Fires once when the link closes (either side). Fires immediately if already closed. */
  onClose(cb: () => void): () => void;
  close(): void;
  readonly closed: boolean;
}

/** Host side: accepts incoming guest connections. */
export interface TransportListener {
  onConnection(cb: (t: Transport) => void): () => void;
  close(): void;
}

/** Common plumbing: subscriber sets, early-message buffering and one-shot close. */
export abstract class BaseTransport implements Transport {
  private msgCbs = new Set<(msg: NetMessage) => void>();
  private closeCbs = new Set<() => void>();
  private backlog: NetMessage[] = [];
  private _closed = false;

  get closed(): boolean {
    return this._closed;
  }

  /** Implementation-specific send; only called while open. */
  protected abstract sendRaw(msg: NetMessage): void;
  /** Implementation-specific teardown; called once by close(). */
  protected abstract closeRaw(): void;

  send(msg: NetMessage): void {
    if (this._closed) return;
    try {
      this.sendRaw(msg);
    } catch (err) {
      console.warn('[short-fuse] send failed', err);
    }
  }

  onMessage(cb: (msg: NetMessage) => void): () => void {
    this.msgCbs.add(cb);
    if (this.backlog.length > 0) {
      const pending = this.backlog;
      this.backlog = [];
      for (const m of pending) cb(m);
    }
    return () => this.msgCbs.delete(cb);
  }

  onClose(cb: () => void): () => void {
    if (this._closed) {
      cb();
      return () => {};
    }
    this.closeCbs.add(cb);
    return () => this.closeCbs.delete(cb);
  }

  close(): void {
    if (this._closed) return;
    try {
      this.closeRaw();
    } finally {
      this.markClosed();
    }
  }

  /** Called by implementations when a message arrives. */
  protected deliver(msg: NetMessage): void {
    if (this._closed) return;
    if (this.msgCbs.size === 0) {
      this.backlog.push(msg);
      return;
    }
    for (const cb of [...this.msgCbs]) {
      try {
        cb(msg);
      } catch (err) {
        console.error('[short-fuse] message handler failed', err);
      }
    }
  }

  /** Called by implementations when the remote side goes away. */
  protected markClosed(): void {
    if (this._closed) return;
    this._closed = true;
    this.backlog = [];
    const cbs = [...this.closeCbs];
    this.closeCbs.clear();
    this.msgCbs.clear();
    for (const cb of cbs) cb();
  }
}

// ---------------------------------------------------------------------------
// In-memory transport (tests)
// ---------------------------------------------------------------------------

class MemoryTransport extends BaseTransport {
  peer: MemoryTransport | null = null;
  /** Every message this end sent, after JSON round-trip (handy for test inspection). */
  readonly sent: NetMessage[] = [];

  protected sendRaw(msg: NetMessage): void {
    // JSON round-trip mimics real serialisation (no shared references, no functions).
    const copy = JSON.parse(JSON.stringify(msg)) as NetMessage;
    this.sent.push(copy);
    const peer = this.peer;
    queueMicrotask(() => peer?.receive(copy));
  }

  protected closeRaw(): void {
    const peer = this.peer;
    queueMicrotask(() => peer?.remoteClosed());
  }

  receive(msg: NetMessage): void {
    this.deliver(msg);
  }

  remoteClosed(): void {
    this.markClosed();
  }
}

export type MemoryEnd = Transport & { readonly sent: NetMessage[] };

/** Two connected in-memory ends. Delivery is asynchronous (microtask) and ordered. */
export function createMemoryPair(): [MemoryEnd, MemoryEnd] {
  const a = new MemoryTransport();
  const b = new MemoryTransport();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** In-memory listener: `connect()` creates a guest end and hands the host end to the listener. */
export function createMemoryListener(): TransportListener & { connect(): MemoryEnd } {
  const cbs = new Set<(t: Transport) => void>();
  let closed = false;
  return {
    onConnection(cb) {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    close() {
      closed = true;
      cbs.clear();
    },
    connect() {
      const [hostEnd, guestEnd] = createMemoryPair();
      if (closed) hostEnd.close();
      else for (const cb of cbs) cb(hostEnd);
      return guestEnd;
    },
  };
}

// ---------------------------------------------------------------------------
// Heartbeat wrapper
// ---------------------------------------------------------------------------

export interface HeartbeatOptions {
  intervalMs: number;
  /** Close the link if nothing at all is heard for this long. */
  timeoutMs: number;
}

/**
 * Sends {t:'ping'} periodically, swallows incoming pings, and closes the link
 * if the remote stays silent for `timeoutMs`. Catches peers that vanish
 * without a close event (crashed tab, lost network). Both sides must wrap.
 * The timeout should be generous: background tabs throttle timers heavily.
 */
export function withHeartbeat(inner: Transport, opts: HeartbeatOptions): Transport {
  let lastHeard = Date.now();
  const outer = new (class extends BaseTransport {
    protected sendRaw(msg: NetMessage): void {
      inner.send(msg);
    }
    protected closeRaw(): void {
      stop();
      inner.close();
    }
    forward(msg: NetMessage): void {
      this.deliver(msg);
    }
    end(): void {
      this.markClosed();
    }
  })();

  const timer = setInterval(() => {
    if (Date.now() - lastHeard > opts.timeoutMs) {
      inner.close();
      return;
    }
    inner.send({ t: 'ping' });
  }, opts.intervalMs);
  const stop = (): void => clearInterval(timer);

  inner.onMessage((msg) => {
    lastHeard = Date.now();
    if (msg && (msg as { t?: unknown }).t === 'ping') return;
    outer.forward(msg);
  });
  inner.onClose(() => {
    stop();
    outer.end();
  });
  return outer;
}
