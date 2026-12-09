import type { GameSession, Intent, PlayerId, PlayerView, TableSeat } from '../engine/types';
import { buildCutIntent, pickerValues } from './cut';
import { equipUsable, rechargeableSeats } from './equipment';
import { mountChat } from './chat';
import { captureFocus, clear, h, restoreFocus } from './dom';
import { canPlaceSetupToken, heldValues, isMyPlayTurn, labelPairs, refKey, sameRef, uncutOnStand } from './rules';
import { clearSelection, createUiState, targetsNeeded, type TableHandlers, type UiState } from './state';
import { renderLog, renderTable } from './table';
import { isMyMove } from './format';

/** How long the "Your turn" pop-up stays on screen. */
export const TURN_BANNER_MS = 1600;
const BASE_TITLE = 'Short Fuse';

export interface GameCallbacks {
  backToLobby(): void;
}

/**
 * Whether this browser may start games: the session exposes start() and,
 * if seats are known, the host seat is mine.
 */
export function isHostSession(session: GameSession, seats: TableSeat[], myId: PlayerId): boolean {
  if (typeof session.start !== 'function') return false;
  const host = seats.find((s) => s.isHost);
  return !host || host.id === myId;
}

export interface GameController {
  view(): PlayerView | null;
  ui: UiState;
  dispose(): void;
}

const TOAST_MS = 6000;

function cutKeys(view: PlayerView): Set<string> {
  const out = new Set<string>();
  view.seats.forEach((seat) =>
    seat.stands.forEach((stand, s) =>
      stand.forEach((slot, i) => {
        if (slot.cut) out.add(refKey({ player: seat.id, stand: s, slot: i }));
      }),
    ),
  );
  return out;
}

/**
 * Owns one session's table UI: subscribes to the session, keeps the local
 * UiState (selection, scanner, toast) and re-renders on every change. The chat
 * panel is mounted once and never re-rendered.
 */
export function mountGame(root: HTMLElement, session: GameSession, callbacks: GameCallbacks): GameController {
  const ui = createUiState();
  let latest: PlayerView | null = null;
  let prevCut: Set<string> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let bannerTimer: ReturnType<typeof setTimeout> | undefined;

  clear(root);
  const main = h('div', { class: 'game-main' });
  const logHost = h('div', { class: 'log-host' });
  const chatHost = h('div', { class: 'chat-host' });
  root.appendChild(h('div', { class: 'game', testid: 'game' }, main, h('aside', { class: 'game-side', 'aria-label': 'Log and chat' }, logHost, chatHost)));
  const unmountChat = mountChat(chatHost, session);
  // Lives outside `main` so table re-renders don't remove it mid-animation.
  const bannerHost = h('div', { class: 'turn-banner-host' });
  root.appendChild(bannerHost);

  /** Brief, non-blocking "Your turn" pop-up (clicks pass through it). */
  const flashTurnBanner = (text: string) => {
    clear(bannerHost);
    clearTimeout(bannerTimer);
    bannerHost.appendChild(h('div', { class: 'turn-banner', testid: 'your-turn-banner', role: 'status', 'aria-live': 'assertive', text }));
    bannerTimer = setTimeout(() => clear(bannerHost), TURN_BANNER_MS);
  };

  const render = () => {
    if (disposed) return;
    const focus = captureFocus(main);
    if (!latest) {
      clear(main);
      clear(logHost);
      main.appendChild(
        ui.connection === 'disconnected'
          ? h(
              'div',
              { class: 'panel banner-error center', role: 'alert', testid: 'disconnected' },
              h('h2', { text: 'Connection lost' }),
              h('p', { text: 'Could not reach the table.' }),
              h('button', { type: 'button', class: 'btn', testid: 'back-to-lobby', onclick: () => callbacks.backToLobby(), text: 'Back to lobby' }),
            )
          : h('div', { class: 'panel center', role: 'status', testid: 'connecting', text: 'Connecting to the table…' }),
      );
      return;
    }
    renderTable(main, latest, ui, handlers);
    renderLog(logHost, latest);
    restoreFocus(main, focus);
  };

  const showToast = (message: string) => {
    ui.toast = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast = null;
      render();
    }, TOAST_MS);
    render();
  };

  const act = async (intent: Intent) => {
    clearSelection(ui);
    ui.equip = null;
    ui.busy = true;
    render();
    try {
      const res = await session.act(intent);
      ui.busy = false;
      if (!res.ok) showToast(res.error || res.code);
      else render();
    } catch (err) {
      ui.busy = false;
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handlers: TableHandlers = {
    clickWire(ref) {
      const view = latest;
      if (!view || ui.busy) return;
      const slot = view.seats[ref.player]?.stands[ref.stand]?.[ref.slot];
      if (!slot) return;
      const mine = ref.player === view.me;
      const own = { stand: ref.stand, slot: ref.slot };

      // Wire Swap / reveal-choice prompt addressed to me: clicking an offered wire answers it.
      const p = view.pending;
      if (p) {
        if ((p.kind === 'swapGive' || p.kind === 'ownCut') && p.chooser === view.me) {
          const idx = p.options.findIndex((o) => sameRef(o, ref));
          if (idx >= 0) void act({ type: 'choose', option: idx });
        }
        return;
      }

      // Equipment card waiting for a wire of mine.
      if (ui.equip) {
        if (!mine) return;
        const id = ui.equip.id;
        if (id === 'markerPen' && !slot.cut && slot.wire?.color === 'blue') void act({ type: 'useEquipment', use: { id, at: own } });
        else if (id === 'matchTag' || id === 'mismatchTag') {
          if (labelPairs(view, id === 'matchTag' ? 'equal' : 'notEqual').some((o) => o.stand === own.stand && o.slot === own.slot)) {
            void act({ type: 'useEquipment', use: { id, at: own } });
          }
        } else if (id === 'wireSwap' && !slot.cut) {
          ui.equip.give = own;
          render();
        }
        return;
      }

      if (slot.cut) return;
      if (canPlaceSetupToken(view)) {
        if (mine && slot.wire?.color === 'blue') void act({ type: 'setupInfo', wire: own });
        return;
      }
      if (!isMyPlayTurn(view)) return;
      if (!mine) {
        if (ui.detector === 'sweep') {
          const already = ui.targets.length > 0 && ui.targets[0].player === ref.player && ui.targets[0].stand === ref.stand;
          ui.targets = already ? [] : uncutOnStand(view, ref.player, ref.stand);
        } else {
          const idx = ui.targets.findIndex((t) => sameRef(t, ref));
          const cap = targetsNeeded(ui.detector);
          // Detector targets must all be on ONE teammate: another seat restarts the selection.
          if (ui.targets.length && ui.targets[0].player !== ref.player) ui.targets = [ref];
          else if (idx >= 0) ui.targets.splice(idx, 1);
          else if (cap === 1) ui.targets = [ref];
          else ui.targets = [...ui.targets, ref].slice(-cap);
        }
        if (ui.targets.length === 0) {
          ui.value = null;
          ui.value2 = null;
        }
      }
      render();
    },
    setDetector(d) {
      const view = latest;
      if (!view || ui.busy) return;
      if (ui.detector === d) {
        ui.detector = null;
        ui.targets = d === 'sweep' ? [] : ui.targets.slice(0, 1);
      } else {
        const prev = ui.detector;
        ui.detector = d;
        if (d === 'sweep' || prev === 'sweep') ui.targets = [];
        else ui.targets = ui.targets.slice(0, targetsNeeded(d));
      }
      ui.equip = null;
      const allowed = pickerValues(view, ui);
      if (ui.value !== null && !allowed.includes(ui.value)) ui.value = null;
      if (ui.value2 !== null && !allowed.includes(ui.value2)) ui.value2 = null;
      render();
    },
    toggleProbe() {
      ui.probe = !ui.probe;
      ui.value2 = null;
      ui.equip = null;
      render();
    },
    pickValue(v) {
      ui.value = v;
      if (ui.value2 === v) ui.value2 = null;
      render();
    },
    pickValue2(v) {
      if (v === ui.value) return;
      ui.value2 = v;
      render();
    },
    confirmCut() {
      if (!latest) return;
      const intent = buildCutIntent(latest, ui);
      if (intent) void act(intent);
    },
    cancelCut() {
      clearSelection(ui);
      render();
    },
    solo(value) {
      void act({ type: 'soloCut', value });
    },
    revealReds() {
      void act({ type: 'revealReds' });
    },
    choose(option) {
      void act({ type: 'choose', option });
    },
    equip(id) {
      const view = latest;
      if (!view || ui.busy) return;
      // Cut-builder cards toggle a detector / the probe.
      if (id === 'tripleScanner' || id === 'standSweep') return handlers.setDetector(id === 'tripleScanner' ? 'triple' : 'sweep');
      if (id === 'eitherOrProbe') {
        if (ui.probe || equipUsable(view, id)) handlers.toggleProbe();
        return;
      }
      if (ui.equip?.id === id) return handlers.equipCancel();
      if (!equipUsable(view, id)) return;
      if (id === 'fuseRewind' || id === 'shockAbsorber') {
        void act({ type: 'useEquipment', use: { id } });
        return;
      }
      clearSelection(ui);
      ui.equip = { id, seats: id === 'recharge' ? rechargeableSeats(view).slice(0, 2) : [] };
      render();
    },
    equipSeat(p) {
      const mode = ui.equip;
      if (!mode || ui.busy) return;
      if (mode.id === 'recharge') {
        mode.seats = mode.seats.includes(p) ? mode.seats.filter((s) => s !== p) : [...mode.seats, p].slice(-2);
        render();
      } else if (mode.id === 'handOff') {
        void act({ type: 'useEquipment', use: { id: 'handOff', next: p } });
      } else if (mode.id === 'wireSwap' && mode.give) {
        void act({ type: 'useEquipment', use: { id: 'wireSwap', give: mode.give, with: p } });
      }
    },
    equipConfirm() {
      const mode = ui.equip;
      if (mode?.id === 'recharge' && mode.seats.length >= 1) void act({ type: 'useEquipment', use: { id: 'recharge', seats: [...mode.seats].sort((a, b) => a - b) } });
    },
    equipCancel() {
      ui.equip = null;
      render();
    },
    pingValue(n) {
      if (ui.equip?.id === 'teamPing') void act({ type: 'useEquipment', use: { id: 'teamPing', value: n } });
    },
    dismissToast() {
      clearTimeout(toastTimer);
      ui.toast = null;
      render();
    },
    playAgain() {
      if (!session.start) return;
      try {
        const res = session.start();
        if (!res.ok) showToast(res.error);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    backToLobby: () => callbacks.backToLobby(),
  };

  const refreshHost = () => {
    ui.isHost = isHostSession(session, ui.seats, latest?.me ?? session.me);
  };

  const unsubView = session.subscribe((view) => {
    const prev = latest;
    // Your-move cues: pop-up when the move passes TO me, and a tab-title marker
    // so it is visible even from another tab.
    const nowMine = isMyMove(view);
    if (nowMine && !(prev && isMyMove(prev))) {
      const text = view.pending ? 'Your decision' : view.phase === 'setup' ? 'Place your info token' : 'Your turn';
      flashTurnBanner(text);
    }
    if (typeof document !== 'undefined') document.title = nowMine ? `● Your turn · ${BASE_TITLE}` : BASE_TITLE;
    const newGame = !!prev && ((prev.phase === 'over' && view.phase !== 'over') || view.log.length < prev.log.length);
    if (newGame) {
      clearSelection(ui);
      ui.equip = null;
      prevCut = null;
    }
    const nowCut = cutKeys(view);
    ui.justCut = prevCut ? new Set([...nowCut].filter((k) => !prevCut!.has(k))) : new Set();
    prevCut = nowCut;

    // Drop a selection that no longer makes sense.
    if (!isMyPlayTurn(view)) clearSelection(ui);
    else {
      if (ui.detector === 'scanner' && view.seats[view.me]?.scannerUsed) ui.detector = null;
      if (ui.detector === 'triple' && !equipUsable(view, 'tripleScanner')) ui.detector = null;
      if (ui.detector === 'sweep' && !equipUsable(view, 'standSweep')) ui.detector = null;
      if (ui.probe && !equipUsable(view, 'eitherOrProbe')) ui.probe = false;
      ui.targets = ui.targets.filter((t) => !view.seats[t.player]?.stands[t.stand]?.[t.slot]?.cut).slice(0, ui.detector === 'sweep' ? undefined : targetsNeeded(ui.detector));
      const held = heldValues(view);
      if (ui.value !== null && !held.includes(ui.value)) ui.value = null;
      if (!ui.probe || (ui.value2 !== null && !held.includes(ui.value2))) ui.value2 = null;
    }
    if (ui.equip && !equipUsable(view, ui.equip.id)) ui.equip = null;

    latest = view;
    refreshHost();
    render();
    ui.justCut = new Set();
  });
  const unsubStatus = session.onStatus((status) => {
    ui.connection = status;
    render();
  });
  const unsubSeats = session.onSeats((seats) => {
    ui.seats = seats;
    refreshHost();
    render();
  });
  refreshHost();
  render();

  return {
    view: () => latest,
    ui,
    dispose() {
      disposed = true;
      clearTimeout(toastTimer);
      clearTimeout(bannerTimer);
      if (typeof document !== 'undefined') document.title = BASE_TITLE;
      unsubView();
      unsubStatus();
      unsubSeats();
      unmountChat();
    },
  };
}
