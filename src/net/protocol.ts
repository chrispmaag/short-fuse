/**
 * Wire protocol between the authoritative host and a guest.
 *
 *   guest → host   {t:'hello', name}          ask for a seat (resent until welcomed; idempotent)
 *                  {t:'act', id, intent}      submit an intent for the guest's own seat
 *                  {t:'chat', text}           say something at the table
 *   host → guest   {t:'welcome', me}          seat assignment
 *                  {t:'seats', seats}         the whole table (TableSeat[]) after every change
 *                  {t:'setup', setup}         the setup the next start() will use
 *                  {t:'view', view}           latest PlayerView for the guest's seat
 *                  {t:'ack', id, result}      rule result for act `id` (sent after the view)
 *                  {t:'chatLog', messages, replace}  new chat lines (replace = full history, sent on join)
 *                  {t:'reject', reason}       'full' or 'started'; the link then closes
 *   either way     {t:'ping'}                 heartbeat (consumed by withHeartbeat)
 *
 * The guest never names a player id: the host always acts for the seat bound
 * to the connection, so a guest cannot act for another seat.
 */
import {
  MAX_CHAT_LENGTH,
  SESSION_PLAYERS,
  type ChatMessage,
  type CutValue,
  type Intent,
  type OwnRef,
  type PlayerId,
  type PlayerView,
  type RuleErrorCode,
  type SetupConfig,
  type TableSeat,
  type WireRef,
} from '../engine/types';

/** Chat messages kept per table (older ones are dropped). */
export const CHAT_HISTORY_LIMIT = 200;

export type ActResult = { ok: true } | { ok: false; code: RuleErrorCode | 'NETWORK'; error: string };

export type GuestToHost =
  | { t: 'hello'; name: string }
  | { t: 'act'; id: number; intent: Intent }
  | { t: 'chat'; text: string };

export type HostToGuest =
  | { t: 'welcome'; me: PlayerId }
  | { t: 'seats'; seats: TableSeat[] }
  | { t: 'setup'; setup: SetupConfig }
  | { t: 'view'; view: PlayerView }
  | { t: 'ack'; id: number; result: ActResult }
  | { t: 'chatLog'; messages: ChatMessage[]; replace: boolean }
  | { t: 'reject'; reason: RejectReason };

export type RejectReason = 'full' | 'started';

/** User-facing text for a rejection (joinOnline rejects with an Error carrying this message). */
export function rejectMessage(reason: string): string {
  if (reason === 'full') return `This table is full (${SESSION_PLAYERS} players).`;
  if (reason === 'started') return 'This game has already started.';
  return `The host refused the connection (${reason}).`;
}

export type PingMessage = { t: 'ping' };

export type NetMessage = GuestToHost | HostToGuest | PingMessage;

export function networkError(error: string): ActResult {
  return { ok: false, code: 'NETWORK', error };
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function sanitizeOwnRef(raw: unknown): OwnRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return isNum(r.stand) && isNum(r.slot) ? { stand: r.stand, slot: r.slot } : null;
}

function sanitizeWireRef(raw: unknown): WireRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return isNum(r.player) && isNum(r.stand) && isNum(r.slot)
    ? { player: r.player as PlayerId, stand: r.stand, slot: r.slot }
    : null;
}

function sanitizeCutValue(raw: unknown): CutValue | null {
  return raw === 'yellow' || isNum(raw) ? raw : null;
}

/**
 * Runtime check + normalisation of an intent arriving from an untrusted peer.
 * Copies only known fields with the right primitive types; returns null if
 * the shape is unusable. Ranges (seat ids, slots, values) are checked by the
 * rules engine, which returns proper rule codes. Any `player` field is dropped.
 */
export function sanitizeIntent(raw: unknown): Intent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  switch (r.type) {
    case 'setupInfo': {
      const wire = sanitizeOwnRef(r.wire);
      return wire ? { type: 'setupInfo', wire } : null;
    }
    case 'dualCut': {
      const value = sanitizeCutValue(r.value);
      // More than 2 targets is invalid anyway; cap the copy (3 still fails validation as BAD_TARGET).
      if (value === null || !Array.isArray(r.targets) || r.targets.length > 3) return null;
      const targets = r.targets.map(sanitizeWireRef);
      if (targets.some((t) => t === null)) return null;
      const intent: Intent = { type: 'dualCut', targets: targets as WireRef[], value };
      if (r.own !== undefined && r.own !== null) {
        const own = sanitizeOwnRef(r.own);
        if (!own) return null;
        intent.own = own;
      }
      return intent;
    }
    case 'soloCut': {
      const value = sanitizeCutValue(r.value);
      return value === null ? null : { type: 'soloCut', value };
    }
    case 'revealReds':
      return { type: 'revealReds' };
    case 'choose':
      return r.option === 0 || r.option === 1 ? { type: 'choose', option: r.option } : null;
    default:
      return null;
  }
}

/**
 * Cleans untrusted chat text: control characters become spaces, whitespace
 * runs collapse, the result is trimmed and capped at MAX_CHAT_LENGTH.
 * Returns null if nothing is left. (The UI must still render it as text.)
 */
export function sanitizeChat(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  // Cap in UTF-16 units (like an input's maxlength) without splitting a surrogate pair.
  return text.slice(0, MAX_CHAT_LENGTH).replace(/[\ud800-\udbff]$/, '').trim() || null;
}

/** Loose structural check of an incoming message's tag. */
export function messageTag(msg: unknown): string | null {
  return msg && typeof msg === 'object' && typeof (msg as { t?: unknown }).t === 'string' ? (msg as { t: string }).t : null;
}
