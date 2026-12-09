import { EQUIPMENT, type EquipmentId } from '../../src/engine/types';
import type {
  ChatMessage,
  GameSession,
  Intent,
  PlayerId,
  PlayerView,
  RuleErrorCode,
  SessionStatus,
  SetupConfig,
  SlotView,
  StartResult,
  TableResult,
  TableSeat,
  Wire,
} from '../../src/engine/types';
import type { TableHandlers } from '../../src/ui/state';
import { vi, type Mock } from 'vitest';

/**
 * Hand-built PlayerView fixtures (no engine involved).
 *
 * Setup: blue 1–4, 1 red (certain, 3.5), 2 yellow (certain, 2.1 and 3.1). 19 wires.
 * Seat 0 "Ada" (me, captain): A [1, 1, 2, Y2, 3]   B [3, 4(cut), 4, 4]
 * Seat 1 "Bob":                A [1, 1, 2, 2, 2]    B [3, 3, Y3, R3, 4(cut)]
 * Turn 1: Ada named 2 on Bob's B2 (a 3): wrong → mistakes 1, info token 3 on B2.
 * Turn 2: Bob named 4 on Ada's B2: correct → Ada B2 and Bob B5 cut.
 * Now: turn 3, Ada to play. Ada holds both remaining 4s → solo 4 is legal.
 * Equipment: Marker Pen (4, unlocked: two 4s are cut) and Triple Scanner (3, locked).
 */
export const SETUP: SetupConfig = { blueMax: 4, red: { inPlay: 1, drawn: 1 }, yellow: { inPlay: 2, drawn: 2 } };

/** Spec: number = blue; 'Y2' = yellow sort 2.1; 'R3' = red sort 3.5. */
export type Spec = number | `Y${number}` | `R${number}`;
export function w(spec: Spec): Wire {
  if (typeof spec === 'number') return { color: 'blue', sort: spec };
  const k = Number(spec.slice(1));
  return spec[0] === 'Y' ? { color: 'yellow', sort: k + 0.1 } : { color: 'red', sort: k + 0.5 };
}

export const ADA: Spec[][] = [
  [1, 1, 2, 'Y2', 3],
  [3, 4, 4, 4],
];
export const BOB: Spec[][] = [
  [1, 1, 2, 2, 2],
  [3, 3, 'Y3', 'R3', 4],
];

/** Build SlotViews: `visible` = the viewer may see uncut wires (own hand); cut wires are always face-up. */
export function slots(hand: Spec[][], cut: [number, number][], visible: boolean): SlotView[][] {
  return hand.map((stand, s) =>
    stand.map((spec, i) => {
      const isCut = cut.some(([cs, ci]) => cs === s && ci === i);
      return { cut: isCut, wire: isCut || visible ? w(spec) : null };
    }),
  );
}

export function makeView(overrides: Partial<PlayerView> = {}): PlayerView {
  const adaCut: [number, number][] = [[1, 1]];
  const bobCut: [number, number][] = [[1, 4]];
  return {
    me: 0,
    playerCount: 2,
    seats: [
      { id: 0, name: 'Ada', isCaptain: true, stands: slots(ADA, adaCut, true), scannerUsed: false, remaining: 8 },
      { id: 1, name: 'Bob', isCaptain: false, stands: slots(BOB, bobCut, false), scannerUsed: false, remaining: 9 },
    ],
    setup: SETUP,
    markers: [
      { color: 'yellow', sort: 2.1, certain: true },
      { color: 'yellow', sort: 3.1, certain: true },
      { color: 'red', sort: 3.5, certain: true },
    ],
    infoTokens: [
      { at: { player: 0, stand: 0, slot: 2 }, value: 2 },
      { at: { player: 1, stand: 0, slot: 0 }, value: 1 },
      { at: { player: 1, stand: 1, slot: 1 }, value: 3 },
    ],
    captain: 0,
    current: 0,
    phase: 'play',
    turn: 3,
    equipment: [
      { id: 'markerPen', value: 4, used: false, unlocked: true },
      { id: 'tripleScanner', value: 3, used: false, unlocked: false },
    ],
    labels: [],
    stabilized: false,
    mistakes: 1,
    mistakeLimit: 2,
    validated: [],
    pending: null,
    outcome: null,
    log: [
      { type: 'setupInfo', turn: 0, player: 0, at: { player: 0, stand: 0, slot: 2 }, value: 2 },
      { type: 'setupInfo', turn: 0, player: 1, at: { player: 1, stand: 0, slot: 0 }, value: 1 },
      {
        type: 'dualCut',
        turn: 1,
        player: 0,
        targets: [{ player: 1, stand: 1, slot: 1 }],
        value: 2,
        success: false,
        info: { at: { player: 1, stand: 1, slot: 1 }, value: 3 },
        mistakes: 1,
      },
      {
        type: 'dualCut',
        turn: 2,
        player: 1,
        targets: [{ player: 0, stand: 1, slot: 1 }],
        value: 4,
        success: true,
        cutTarget: { player: 0, stand: 1, slot: 1 },
        cutOwn: { player: 1, stand: 1, slot: 4 },
        mistakes: 1,
      },
    ],
    ...overrides,
  };
}

/** Same table seen from Bob's seat (me = 1). */
export function makeBobView(overrides: Partial<PlayerView> = {}): PlayerView {
  const base = makeView();
  return {
    ...base,
    me: 1,
    seats: [
      { ...base.seats[0], stands: slots(ADA, [[1, 1]], false) },
      { ...base.seats[1], stands: slots(BOB, [[1, 4]], true) },
    ],
    ...overrides,
  };
}

/** Fresh game in setup, Ada to place her token. */
export function makeSetupView(overrides: Partial<PlayerView> = {}): PlayerView {
  const base = makeView();
  return {
    ...base,
    seats: [
      { ...base.seats[0], stands: slots(ADA, [], true), remaining: 9 },
      { ...base.seats[1], stands: slots(BOB, [], false), remaining: 10 },
    ],
    infoTokens: [],
    phase: 'setup',
    turn: 0,
    mistakes: 0,
    log: [],
    ...overrides,
  };
}

/** Game over: Bob pointed at... no, Ada pointed at Bob's red. Everything revealed via `final`. */
export function makeOverView(overrides: Partial<PlayerView> = {}): PlayerView {
  const base = makeView();
  return {
    ...base,
    phase: 'over',
    outcome: { result: 'lose', reason: 'red' },
    final: {
      stands: [ADA.map((s) => s.map(w)), BOB.map((s) => s.map(w))],
      setAside: [w('R7'), w('Y9')],
    },
    log: [...base.log, { type: 'end', turn: 3, outcome: { result: 'lose', reason: 'red' } }],
    ...overrides,
  };
}

export function seat(id: PlayerId, name: string, extra: Partial<TableSeat> = {}): TableSeat {
  return { id, name, isHost: id === 0, isAI: false, connected: true, ...extra };
}

export type MockHandlers = { [K in keyof TableHandlers]: Mock<TableHandlers[K]> };

export function makeHandlers(): MockHandlers {
  return {
    clickWire: vi.fn<TableHandlers['clickWire']>(),
    setDetector: vi.fn<TableHandlers['setDetector']>(),
    toggleProbe: vi.fn<TableHandlers['toggleProbe']>(),
    pickValue: vi.fn<TableHandlers['pickValue']>(),
    pickValue2: vi.fn<TableHandlers['pickValue2']>(),
    confirmCut: vi.fn<TableHandlers['confirmCut']>(),
    cancelCut: vi.fn<TableHandlers['cancelCut']>(),
    solo: vi.fn<TableHandlers['solo']>(),
    revealReds: vi.fn<TableHandlers['revealReds']>(),
    choose: vi.fn<TableHandlers['choose']>(),
    equip: vi.fn<TableHandlers['equip']>(),
    equipSeat: vi.fn<TableHandlers['equipSeat']>(),
    equipConfirm: vi.fn<TableHandlers['equipConfirm']>(),
    equipCancel: vi.fn<TableHandlers['equipCancel']>(),
    pingValue: vi.fn<TableHandlers['pingValue']>(),
    dismissToast: vi.fn<TableHandlers['dismissToast']>(),
    playAgain: vi.fn<TableHandlers['playAgain']>(),
    backToLobby: vi.fn<TableHandlers['backToLobby']>(),
  };
}

type ActResult = { ok: true } | { ok: false; code: RuleErrorCode | 'NETWORK'; error: string };

export interface FakeOptions {
  me?: PlayerId;
  status?: SessionStatus;
  seats?: TableSeat[];
  /** Give the session a start() (host / vs-AI). */
  host?: boolean;
  setup?: SetupConfig;
  /** Table size (exposes tableSize/onTableSize; with `host`, also setTableSize/setSeatAI). */
  size?: number;
}

/** A scriptable in-memory GameSession. Like the real one, subscribe/onStatus/onSeats/onChat fire immediately. */
export class FakeSession implements GameSession {
  me: PlayerId;
  intents: Intent[] = [];
  sentChat: string[] = [];
  disposed = false;
  nextResult: ActResult = { ok: true };
  startResult: StartResult = { ok: true };
  start?: Mock<(setup?: SetupConfig) => StartResult>;
  setTableSize?: Mock<(size: number) => TableResult>;
  setSeatAI?: Mock<(seat: PlayerId, ai: boolean) => TableResult>;
  tableResult: TableResult = { ok: true };
  tableSize?: number;
  onTableSize?: (cb: (size: number) => void) => () => void;
  private sizeCbs = new Set<(n: number) => void>();
  setupConfig: SetupConfig;
  private viewCbs = new Set<(v: PlayerView) => void>();
  private statusCbs = new Set<(s: SessionStatus) => void>();
  private seatCbs = new Set<(s: TableSeat[]) => void>();
  private chatCbs = new Set<(m: ChatMessage[]) => void>();
  private current: PlayerView | null;
  private currentStatus: SessionStatus;
  private currentSeats: TableSeat[];
  private messages: ChatMessage[] = [];

  constructor(view: PlayerView | null = makeView(), opts: FakeOptions = {}) {
    this.current = view;
    this.me = opts.me ?? view?.me ?? 0;
    this.currentStatus = opts.status ?? 'connected';
    this.currentSeats = opts.seats ?? [];
    this.setupConfig = opts.setup ?? SETUP;
    if (opts.host) this.start = vi.fn(() => this.startResult);
    if (opts.size !== undefined) {
      this.tableSize = opts.size;
      this.onTableSize = (cb) => {
        this.sizeCbs.add(cb);
        cb(this.tableSize!);
        return () => this.sizeCbs.delete(cb);
      };
      if (opts.host) {
        this.setTableSize = vi.fn(() => this.tableResult);
        this.setSeatAI = vi.fn(() => this.tableResult);
      }
    }
  }
  resize(n: number): void {
    this.tableSize = n;
    [...this.sizeCbs].forEach((cb) => cb(n));
  }

  subscribe(cb: (view: PlayerView) => void): () => void {
    this.viewCbs.add(cb);
    if (this.current) cb(this.current);
    return () => this.viewCbs.delete(cb);
  }
  onStatus(cb: (status: SessionStatus) => void): () => void {
    this.statusCbs.add(cb);
    cb(this.currentStatus);
    return () => this.statusCbs.delete(cb);
  }
  onSeats(cb: (seats: TableSeat[]) => void): () => void {
    this.seatCbs.add(cb);
    cb(this.currentSeats);
    return () => this.seatCbs.delete(cb);
  }
  onChat(cb: (messages: ChatMessage[]) => void): () => void {
    this.chatCbs.add(cb);
    cb(this.messages);
    return () => this.chatCbs.delete(cb);
  }
  sendChat(text: string): void {
    this.sentChat.push(text);
  }
  async act(intent: Intent): Promise<ActResult> {
    this.intents.push(intent);
    return this.nextResult;
  }
  dispose(): void {
    this.disposed = true;
  }
  emit(view: PlayerView): void {
    this.current = view;
    [...this.viewCbs].forEach((cb) => cb(view));
  }
  status(s: SessionStatus): void {
    this.currentStatus = s;
    [...this.statusCbs].forEach((cb) => cb(s));
  }
  seats(list: TableSeat[]): void {
    this.currentSeats = list;
    [...this.seatCbs].forEach((cb) => cb(list));
  }
  chat(msg: Omit<ChatMessage, 'id' | 'at'>): void {
    this.messages = [...this.messages, { ...msg, id: this.messages.length + 1, at: Date.now() }];
    [...this.chatCbs].forEach((cb) => cb(this.messages));
  }
}

export const q = (root: ParentNode, testid: string) => root.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

export function click(root: ParentNode, testid: string): void {
  const el = q(root, testid);
  if (!el) throw new Error(`no element ${testid}`);
  el.click();
}

export function typeInto(root: ParentNode, testid: string, value: string): void {
  const el = q(root, testid) as HTMLInputElement | null;
  if (!el) throw new Error(`no input ${testid}`);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export const flush = () => new Promise((r) => setTimeout(r, 0));

/** An equipment card for view.equipment (unlocked and unused unless overridden). */
export function card(id: EquipmentId, extra: Partial<{ used: boolean; unlocked: boolean }> = {}): PlayerView['equipment'][number] {
  return { id, value: EQUIPMENT.find((e) => e.id === id)!.value, used: false, unlocked: true, ...extra };
}

/**
 * A 3–5 seat table built from hands (one entry per seat: its stands). Nothing cut yet.
 * Hands are only visible for `me`; `names[i]` names seat i.
 */
export function makeMultiView(hands: Spec[][][], me: PlayerId, names: string[], overrides: Partial<PlayerView> = {}): PlayerView {
  const n = hands.length;
  const captain = (overrides.captain ?? 0) as PlayerId;
  return {
    ...makeView(),
    me,
    playerCount: n,
    seats: hands.map((hand, p) => ({
      id: p as PlayerId,
      name: names[p],
      isCaptain: p === captain,
      stands: slots(hand, [], p === me),
      scannerUsed: false,
      remaining: hand.flat().length,
    })),
    infoTokens: [],
    captain,
    current: me,
    turn: 4,
    mistakes: 0,
    mistakeLimit: n,
    log: [],
    equipment: [],
    labels: [],
    ...overrides,
  };
}

/** 4 seats, one stand each. Me = seat 1 ("Cy"); clockwise after me: Dee (2), Eli (3), Ana (0). */
export const HANDS4: Spec[][][] = [
  [[1, 2, 3, 4, 4]],
  [[1, 2, 'Y2', 3, 4]],
  [[1, 2, 3, 'R3', 4]],
  [[1, 2, 'Y3', 3]],
];
export const NAMES4 = ['Ana', 'Cy', 'Dee', 'Eli'];

/** 5 seats, one stand each. Me = seat 0 ("Ana"). */
export const HANDS5: Spec[][][] = [
  [[1, 2, 3, 4]],
  [[1, 2, 'Y2', 4]],
  [[1, 3, 'R3', 4]],
  [[2, 3, 'Y3', 4]],
  [[1, 2, 3]],
];
export const NAMES5 = ['Ana', 'Bob', 'Cy', 'Dee', 'Eli'];
