import type { CutValue, EquipmentId, OwnRef, PlayerId, SessionStatus, TableSeat, WireRef } from '../engine/types';

export type CutDetector = 'scanner' | 'triple' | 'sweep';

/** An equipment card being used through the equipment panel (not the cut builder). */
export interface EquipMode {
  id: EquipmentId;
  /** Wire Swap: the wire I give. */
  give?: OwnRef;
  /** Recharge: seats picked so far. */
  seats: PlayerId[];
}

/** Local, per-game UI state. Never sent over the network. */
export interface UiState {
  /** Teammate wires selected for a dual cut. */
  targets: WireRef[];
  /** Detector armed for the next cut (null = plain single-wire cut). */
  detector: CutDetector | null;
  /** Either-Or Probe armed: the picker takes a second value. */
  probe: boolean;
  /** Value chosen in the picker. */
  value: CutValue | null;
  /** Second value (Either-Or Probe). */
  value2: CutValue | null;
  /** Own wire picked by clicking it (optional; engine defaults to the leftmost match). */
  own: OwnRef | null;
  /** Equipment card in use, if any. */
  equip: EquipMode | null;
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
    detector: null,
    probe: false,
    value: null,
    value2: null,
    own: null,
    equip: null,
    busy: false,
    toast: null,
    connection: 'connected',
    seats: [],
    isHost: false,
    justCut: new Set(),
  };
}

/** Clear the dual-cut builder (targets, detector, probe, values). */
export function clearSelection(ui: UiState): void {
  ui.targets = [];
  ui.detector = null;
  ui.probe = false;
  ui.value = null;
  ui.value2 = null;
  ui.own = null;
}

/** How many targets a cut needs (sweep: the whole stand, checked separately). */
export function targetsNeeded(d: CutDetector | null): number {
  return d === 'scanner' ? 2 : d === 'triple' ? 3 : 1;
}

export interface TableHandlers {
  /** Click on any enabled wire tile. */
  clickWire(ref: WireRef): void;
  /** Select / deselect a detector in the dual-cut builder. */
  setDetector(d: CutDetector): void;
  toggleProbe(): void;
  pickValue(v: CutValue): void;
  pickValue2(v: CutValue): void;
  confirmCut(): void;
  cancelCut(): void;
  solo(v: CutValue): void;
  revealReds(): void;
  choose(option: number): void;
  /** Click on a card's Use button. */
  equip(id: EquipmentId): void;
  /** Seat picked in the equipment panel (Recharge / Hand Off / Wire Swap). */
  equipSeat(p: PlayerId): void;
  equipConfirm(): void;
  equipCancel(): void;
  pingValue(n: number): void;
  dismissToast(): void;
  playAgain(): void;
  backToLobby(): void;
}
