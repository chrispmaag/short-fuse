/**
 * BroadcastChannel transport for same-browser tabs (and e2e tests).
 *
 * All tabs at one table share channel 'sf-' + code. Every envelope is tagged
 * with the sender's role, so each side ignores its own role's traffic, and a
 * per-guest session id (`sid`) so the host can address one guest and keep
 * guests apart. A 'bye' envelope signals close (also sent on pagehide).
 */
import type { NetMessage } from './protocol';
import { BaseTransport, type Transport, type TransportListener } from './transport';

type Role = 'host' | 'guest';

interface Envelope {
  sf: 1;
  from: Role;
  /** Guest session id: the sender's for guest→host, the addressee's for host→guest. */
  sid: string;
  msg?: NetMessage;
  bye?: true;
}

export function channelName(code: string): string {
  return 'sf-' + code;
}

function isEnvelope(x: unknown): x is Envelope {
  return !!x && typeof x === 'object' && (x as Envelope).sf === 1 && typeof (x as Envelope).sid === 'string';
}

function randomSid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** Runs `fn` when the page is being hidden for good (tab closed / navigated). No-op outside browsers. */
function onPageHide(fn: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  window.addEventListener('pagehide', fn);
  return () => window.removeEventListener('pagehide', fn);
}

class ChannelEnd extends BaseTransport {
  constructor(
    private readonly post: (env: Envelope) => void,
    private readonly role: Role,
    private readonly sid: string,
    private readonly onClosed: () => void,
  ) {
    super();
  }
  protected sendRaw(msg: NetMessage): void {
    this.post({ sf: 1, from: this.role, sid: this.sid, msg });
  }
  protected closeRaw(): void {
    this.post({ sf: 1, from: this.role, sid: this.sid, bye: true });
    this.onClosed();
  }
  receive(msg: NetMessage): void {
    this.deliver(msg);
  }
  remoteClosed(): void {
    this.markClosed();
    this.onClosed();
  }
}

/** Guest side: talks to whichever host listens on the code's channel. */
export function broadcastConnect(code: string): Transport {
  const ch = new BroadcastChannel(channelName(code));
  const sid = randomSid();
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    removePageHide();
    ch.close();
  };
  const end = new ChannelEnd((env) => !disposed && ch.postMessage(env), 'guest', sid, dispose);
  ch.onmessage = (ev: MessageEvent) => {
    const env = ev.data;
    if (!isEnvelope(env) || env.from !== 'host' || env.sid !== sid) return;
    if (env.bye) end.remoteClosed();
    else if (env.msg) end.receive(env.msg);
  };
  const removePageHide = onPageHide(() => end.close());
  return end;
}

/**
 * Host side: one channel, one transport per guest sid (created on the first
 * message from an unknown sid). Sids that said 'bye' are never re-admitted;
 * a reloaded guest tab gets a fresh sid and connects anew.
 */
export function broadcastListen(code: string): TransportListener {
  const ch = new BroadcastChannel(channelName(code));
  const ends = new Map<string, ChannelEnd>();
  const finished = new Set<string>();
  const cbs = new Set<(t: Transport) => void>();
  let closed = false;
  const post = (env: Envelope): void => {
    if (!closed) ch.postMessage(env);
  };

  ch.onmessage = (ev: MessageEvent) => {
    const env = ev.data;
    if (!isEnvelope(env) || env.from !== 'guest' || finished.has(env.sid)) return;
    let end = ends.get(env.sid);
    if (env.bye) {
      end?.remoteClosed();
      finished.add(env.sid);
      return;
    }
    if (!end) {
      const sid = env.sid;
      end = new ChannelEnd(post, 'host', sid, () => {
        ends.delete(sid);
        finished.add(sid);
      });
      ends.set(sid, end);
      for (const cb of cbs) cb(end);
    }
    if (env.msg) end.receive(env.msg);
  };

  const shutdown = (): void => {
    if (closed) return;
    for (const end of [...ends.values()]) end.close();
    closed = true;
    cbs.clear();
    removePageHide();
    ch.close();
  };
  const removePageHide = onPageHide(shutdown);

  return {
    onConnection(cb) {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    close: shutdown,
  };
}
