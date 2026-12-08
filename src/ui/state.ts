import type { CutValue, OwnRef, SessionStatus, TableSeat, WireRef } from '../engine/types';

/** Local, per-game UI state. Never sent over the network. */
export interface UiState {
  /** Teammate wires selected for a dual cut (1, or up to 2 with the scanner). */
  targets: WireRef[];
  /** Dual Scanner armed for the next cut. */
  scanner: boolean;
  /** Value chosen in the picker. */
  value: CutValue | null;
  /** Own wire picked by clicking it (optional; engine defaults to the leftmost match). */
  own: OwnRef | null;
  /** An act() call is in flight. */
  busy: boolean;
  toast: string | null;
  connection: SessionStatus;
  seats: TableSeat[];
  /** True if this browser can start games (vs-AI human or online host). */
  isHost: boolean;
  /** Wire keys that became cut in the latest view (animated once). */
  justCut: Set<string>;
}

export function createUiState(): UiState {
  return {
    targets: [],
    scanner: false,
    value: null,
    own: null,
    busy: false,
    toast: null,
    connection: 'connected',
    seats: [],
    isHost: false,
    justCut: new Set(),
  };
}

export function clearSelection(ui: UiState): void {
  ui.targets = [];
  ui.scanner = false;
  ui.value = null;
  ui.own = null;
}

export interface TableHandlers {
  /** Click on any enabled wire tile. */
  clickWire(ref: WireRef): void;
  toggleScanner(): void;
  pickValue(v: CutValue): void;
  confirmCut(): void;
  cancelCut(): void;
  solo(v: CutValue): void;
  revealReds(): void;
  choose(option: 0 | 1): void;
  dismissToast(): void;
  playAgain(): void;
  backToLobby(): void;
}
