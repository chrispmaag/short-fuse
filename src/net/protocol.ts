/**
 * Wire protocol between the authoritative host and a guest.
 *
 *   guest → host   {t:'hello', name}          ask for a seat (resent until welcomed; idempotent)
 *                  {t:'act', id, intent}      submit an intent for the guest's own seat
 *                  {t:'chat', text}           say something at the table
 *   host → guest   {t:'welcome', me}          seat assignment
 *                  {t:'seats', seats}         the filled seats (TableSeat[]) after every change
 *                  {t:'tableSize', size}      number of seats (2..5), on join and after every change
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
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MIN_PLAYERS,
  type ChatMessage,
  type CutValue,
  type Detector,
  type EquipmentUse,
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
  | { t: 'tableSize'; size: number }
  | { t: 'setup'; setup: SetupConfig }
  | { t: 'view'; view: PlayerView }
  | { t: 'ack'; id: number; result: ActResult }
  | { t: 'chatLog'; messages: ChatMessage[]; replace: boolean }
  | { t: 'reject'; reason: RejectReason };

export type RejectReason = 'full' | 'started';

/** User-facing text for a rejection (joinOnline rejects with an Error carrying this message). */
export function rejectMessage(reason: string): string {
  if (reason === 'full') return 'This table is full.';
  if (reason === 'started') return 'This game has already started.';
  return `The host refused the connection (${reason}).`;
}

export type PingMessage = { t: 'ping' };

export type NetMessage = GuestToHost | HostToGuest | PingMessage;

export function networkError(error: string): ActResult {
  return { ok: false, code: 'NETWORK', error };
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A table size from an untrusted peer: an integer MIN_PLAYERS..MAX_PLAYERS, else null. */
export function sanitizeTableSize(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= MIN_PLAYERS && raw <= MAX_PLAYERS ? raw : null;
}

/**
 * A seat list from an untrusted host: well-formed entries only (id an integer
 * 0..MAX_PLAYERS-1, unique), names cleaned; null if it is not an array.
 */
export function sanitizeSeats(raw: unknown): TableSeat[] | null {
  if (!Array.isArray(raw)) return null;
  const out: TableSeat[] = [];
  for (const s of raw.slice(0, 64)) {
    if (out.length >= MAX_PLAYERS) break;
    if (!s || typeof s !== 'object') continue;
    const r = s as Record<string, unknown>;
    const id = r.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= MAX_PLAYERS || out.some((x) => x.id === id)) continue;
    out.push({
      id: id as PlayerId,
      // eslint-disable-next-line no-control-regex
      name: typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, MAX_NAME_LENGTH) : '',
      isHost: r.isHost === true,
      isAI: r.isAI === true,
      connected: r.connected === true,
    });
  }
  return out.sort((a, b) => a.id - b.id);
}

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

/** Cap on dualCut targets accepted from a peer (a Stand Sweep lists one whole stand). */
const MAX_TARGETS = 64;
const DETECTORS: readonly Detector[] = ['scanner', 'triple', 'sweep'];
/** Cap on Recharge seats accepted from a peer (the card takes 1–2). */
const MAX_RECHARGE_SEATS = 8;

/** Copies only the parameters of the named card; ranges are left to the engine. */
function sanitizeEquipmentUse(raw: unknown): EquipmentUse | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  switch (r.id) {
    case 'mismatchTag':
    case 'matchTag':
    case 'markerPen': {
      const at = sanitizeOwnRef(r.at);
      return at ? { id: r.id, at } : null;
    }
    case 'wireSwap': {
      const give = sanitizeOwnRef(r.give);
      return give && isNum(r.with) ? { id: 'wireSwap', give, with: r.with as PlayerId } : null;
    }
    case 'fuseRewind':
    case 'shockAbsorber':
      return { id: r.id };
    case 'recharge':
      return Array.isArray(r.seats) && r.seats.length <= MAX_RECHARGE_SEATS && r.seats.every(isNum)
        ? { id: 'recharge', seats: r.seats.slice() as PlayerId[] }
        : null;
    case 'teamPing':
      return isNum(r.value) ? { id: 'teamPing', value: r.value } : null;
    case 'handOff':
      return isNum(r.next) ? { id: 'handOff', next: r.next as PlayerId } : null;
    default:
      return null;
  }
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
      // A Stand Sweep names every uncut wire of one stand; cap the copy well above any real stand.
      if (value === null || !Array.isArray(r.targets) || r.targets.length > MAX_TARGETS) return null;
      const targets = r.targets.map(sanitizeWireRef);
      if (targets.some((t) => t === null)) return null;
      const intent: Intent = { type: 'dualCut', targets: targets as WireRef[], value };
      if (r.own !== undefined && r.own !== null) {
        const own = sanitizeOwnRef(r.own);
        if (!own) return null;
        intent.own = own;
      }
      if (r.detector !== undefined && r.detector !== null) {
        if (!DETECTORS.includes(r.detector as Detector)) return null;
        intent.detector = r.detector as Detector;
      }
      if (r.value2 !== undefined && r.value2 !== null) {
        const value2 = sanitizeCutValue(r.value2);
        if (value2 === null) return null;
        intent.value2 = value2;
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
      // Any index; the engine rejects one outside pending.options.
      return Number.isInteger(r.option) && (r.option as number) >= 0 ? { type: 'choose', option: r.option as number } : null;
    case 'useEquipment': {
      const use = sanitizeEquipmentUse(r.use);
      return use ? { type: 'useEquipment', use } : null;
    }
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
