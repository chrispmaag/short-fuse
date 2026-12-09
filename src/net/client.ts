/**
 * Guest side of an online game. Wraps a Transport to the host as a GameSession.
 * The guest only ever holds its own PlayerView and the public seat list; the
 * host decides everything. Guests cannot start games (no start()).
 * Chat: the host assigns ids/times and echoes every line (ours included) back;
 * onChat subscribers always get the full history.
 *
 * Status: 'waiting' once seated, 'connected' from the first game view on,
 * 'disconnected' once the link to the host is lost.
 */
import {
  MAX_PLAYERS,
  PRESETS,
  SESSION_PLAYERS,
  type ChatMessage,
  type GameSession,
  type Intent,
  type PlayerId,
  type PlayerView,
  type SessionStatus,
  type SetupConfig,
  type TableSeat,
} from '../engine/types';
import { cloneSetup } from '../engine/setup';
import {
  CHAT_HISTORY_LIMIT,
  networkError,
  rejectMessage,
  sanitizeChat,
  sanitizeSeats,
  sanitizeTableSize,
  type ActResult,
  type NetMessage,
} from './protocol';
import type { Transport } from './transport';

export interface ClientOptions {
  name: string;
  /** Resend hello until welcomed (covers a host that is not listening yet). */
  helloRetryMs?: number;
  /** Give up joining after this long. */
  joinTimeoutMs?: number;
  /** Fail an act() that gets no ack within this long. */
  ackTimeoutMs?: number;
}

/** Resolves once the host has seated us (welcome + seat list); rejects on timeout, rejection or disconnect. */
export function connectClient(transport: Transport, opts: ClientOptions): Promise<GameSession> {
  const helloRetryMs = opts.helloRetryMs ?? 500;
  const joinTimeoutMs = opts.joinTimeoutMs ?? 15000;
  const ackTimeoutMs = opts.ackTimeoutMs ?? 20000;

  let me: PlayerId | null = null;
  let latest: PlayerView | null = null;
  let seats: TableSeat[] | null = null;
  let status: SessionStatus = 'waiting';
  let setup: SetupConfig = cloneSetup(PRESETS.find((p) => p.id === 'standard')!.setup);
  let chat: ChatMessage[] = [];
  let tableSize = SESSION_PLAYERS;
  let nextId = 1;
  const sizeSubs = new Set<(n: number) => void>();
  const viewSubs = new Set<(v: PlayerView) => void>();
  const seatSubs = new Set<(s: TableSeat[]) => void>();
  const statusSubs = new Set<(s: SessionStatus) => void>();
  const chatSubs = new Set<(m: ChatMessage[]) => void>();
  const emitChat = (): void => {
    for (const cb of [...chatSubs]) cb(chat.map((m) => ({ ...m })));
  };
  const pending = new Map<number, { resolve: (r: ActResult) => void; timer: ReturnType<typeof setTimeout> }>();

  const setStatus = (s: SessionStatus): void => {
    if (status === s) return;
    status = s;
    for (const cb of [...statusSubs]) cb(s);
  };

  const settle = (id: number, result: ActResult): void => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(result);
  };

  const session: GameSession = {
    /** Our seat (the lowest open seat when we joined). */
    get me(): PlayerId {
      return me ?? 1;
    },
    get tableSize(): number {
      return tableSize;
    },
    onTableSize(cb) {
      sizeSubs.add(cb);
      cb(tableSize);
      return () => sizeSubs.delete(cb);
    },
    get setupConfig(): SetupConfig {
      return cloneSetup(setup);
    },
    subscribe(cb) {
      viewSubs.add(cb);
      if (latest) cb(latest);
      return () => viewSubs.delete(cb);
    },
    onStatus(cb) {
      statusSubs.add(cb);
      cb(status);
      return () => statusSubs.delete(cb);
    },
    onSeats(cb) {
      seatSubs.add(cb);
      if (seats) cb(seats);
      return () => seatSubs.delete(cb);
    },
    onChat(cb) {
      chatSubs.add(cb);
      cb(chat.map((m) => ({ ...m })));
      return () => chatSubs.delete(cb);
    },
    sendChat(text: string) {
      const clean = sanitizeChat(text);
      if (clean !== null && !transport.closed) transport.send({ t: 'chat', text: clean });
    },
    act(intent: Intent) {
      if (transport.closed) return Promise.resolve(networkError('Disconnected from the host.'));
      const id = nextId++;
      return new Promise<ActResult>((resolve) => {
        const timer = setTimeout(() => settle(id, networkError('The host did not respond.')), ackTimeoutMs);
        pending.set(id, { resolve, timer });
        transport.send({ t: 'act', id, intent });
      });
    },
    dispose() {
      transport.close();
    },
  };

  return new Promise<GameSession>((resolve, reject) => {
    /** True once the join promise is settled (either way). */
    let joined = false;
    const sendHello = (): void => transport.send({ t: 'hello', name: opts.name });
    const retry = setInterval(sendHello, helloRetryMs);
    const giveUp = setTimeout(() => fail(new Error('Timed out joining the table.')), joinTimeoutMs);
    const stopJoining = (): void => {
      clearInterval(retry);
      clearTimeout(giveUp);
    };
    const fail = (err: Error): void => {
      if (joined) return;
      joined = true;
      stopJoining();
      // Reject before closing: close() fires onClose synchronously, which calls fail() again.
      reject(err);
      transport.close();
    };
    const maybeJoined = (): void => {
      if (joined || me === null || seats === null) return;
      joined = true;
      stopJoining();
      resolve(session);
    };

    transport.onMessage((msg: NetMessage) => {
      switch (msg.t) {
        case 'welcome':
          if (typeof msg.me !== 'number' || !Number.isInteger(msg.me) || msg.me < 0 || msg.me >= MAX_PLAYERS) break;
          me = msg.me;
          maybeJoined();
          break;
        case 'seats': {
          const clean = sanitizeSeats(msg.seats);
          if (!clean) break;
          seats = clean;
          for (const cb of [...seatSubs]) cb(clean.map((s) => ({ ...s })));
          maybeJoined();
          break;
        }
        case 'tableSize': {
          const size = sanitizeTableSize(msg.size);
          if (size === null || size === tableSize) break;
          tableSize = size;
          for (const cb of [...sizeSubs]) cb(size);
          break;
        }
        case 'view':
          latest = msg.view;
          me = msg.view.me;
          setStatus('connected');
          for (const cb of [...viewSubs]) cb(msg.view);
          break;
        case 'ack':
          settle(msg.id, msg.result);
          break;
        case 'setup':
          setup = cloneSetup(msg.setup);
          break;
        case 'chatLog': {
          if (!Array.isArray(msg.messages)) break;
          const known = new Set((msg.replace ? [] : chat).map((m) => m.id));
          const fresh = msg.messages.filter((m) => !known.has(m.id));
          chat = (msg.replace ? fresh : [...chat, ...fresh]).slice(-CHAT_HISTORY_LIMIT);
          emitChat();
          break;
        }
        case 'reject':
          fail(new Error(rejectMessage(msg.reason)));
          break;
      }
    });
    transport.onClose(() => {
      for (const id of [...pending.keys()]) settle(id, networkError('Disconnected from the host.'));
      setStatus('disconnected');
      fail(new Error('Connection closed before joining.'));
    });
    sendHello();
  });
}
