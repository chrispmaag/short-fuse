/**
 * projectView: the slice of GameState one seat is allowed to know (R-visibility).
 * I see my whole hand, every cut wire, every info token and marker, the log and
 * the public counters (equipment, tags, Shock Absorber). Other seats' uncut wires, the set-aside wires, the seed
 * and the RNG state are never included until the game is over (`final`).
 * Wire Swap log entries carry positions only, so they never leak values.
 * Every array/object is copied so a view never aliases engine state.
 */
import {
  BLUE_COPIES,
  detonatorLimit,
  type CutValue,
  type GameState,
  type PendingChoice,
  type PlayerId,
  type PlayerView,
  type SeatView,
} from './types';
import { cloneLogEntry, clonePending, equipmentOf, isUnlocked, labelsOf } from './game';
import { cloneSetup } from './setup';

/** R-validated: blue values with all copies cut, plus 'yellow' once every in-play yellow is cut. */
export function validatedValues(state: GameState): CutValue[] {
  const blueCut = new Map<number, number>();
  let yellowCut = 0;
  let yellowUncut = 0;
  for (const p of state.players) {
    for (const s of p.stands) {
      s.wires.forEach((w, i) => {
        if (w.color === 'yellow') {
          if (s.cut[i]) yellowCut++;
          else yellowUncut++;
        } else if (w.color === 'blue' && s.cut[i]) blueCut.set(w.sort, (blueCut.get(w.sort) ?? 0) + 1);
      });
    }
  }
  const out: CutValue[] = [];
  for (let n = 1; n <= state.setup.blueMax; n++) if ((blueCut.get(n) ?? 0) >= BLUE_COPIES) out.push(n);
  // Checked against the stands themselves: no yellow wire anywhere may still be uncut.
  if (state.setup.yellow.inPlay > 0 && yellowUncut === 0 && yellowCut >= state.setup.yellow.inPlay) out.push('yellow');
  return out;
}

export function projectView(state: GameState, player: PlayerId): PlayerView {
  if (!state.players[player]) throw new RangeError(`Unknown player: ${String(player)}`);

  const seats: SeatView[] = state.players.map((p) => ({
    id: p.id,
    name: p.name,
    isCaptain: p.id === state.captain,
    scannerUsed: p.scannerUsed,
    remaining: p.stands.reduce((n, s) => n + s.cut.filter((c) => !c).length, 0),
    stands: p.stands.map((s) =>
      s.wires.map((w, i) => ({
        cut: s.cut[i],
        wire: p.id === player || s.cut[i] ? { color: w.color, sort: w.sort } : null,
      })),
    ),
  }));

  const view: PlayerView = {
    me: player,
    playerCount: state.players.length,
    seats,
    setup: cloneSetup(state.setup),
    markers: state.markers.map((m) => ({ ...m })),
    infoTokens: state.infoTokens.map((t) => ({ at: { ...t.at }, value: t.value })),
    captain: state.captain,
    current: state.current,
    phase: state.phase,
    turn: state.turn,
    mistakes: state.mistakes,
    mistakeLimit: detonatorLimit(state.players.length),
    validated: validatedValues(state),
    pending: state.pending ? viewPending(state.pending, player) : null,
    outcome: state.outcome ? { ...state.outcome } : null,
    log: state.log.map(cloneLogEntry),
    equipment: equipmentOf(state).map((c) => ({ id: c.id, value: c.value, used: c.used, unlocked: isUnlocked(state, c) })),
    labels: labelsOf(state).map((l) => ({ ...l })),
    stabilized: state.stabilized === true,
  };
  if (state.phase === 'over') {
    view.final = {
      stands: state.players.map((p) => p.stands.map((s) => s.wires.map((w) => ({ ...w })))),
      setAside: state.setAside.map((w) => ({ ...w })),
    };
  }
  return view;
}

/** Ruling 20: the positions offered in an ownCut are private to its chooser. */
function viewPending(p: PendingChoice, me: PlayerId): PendingChoice {
  const copy = clonePending(p);
  if (copy.kind === 'ownCut' && copy.chooser !== me) copy.options = [];
  return copy;
}
