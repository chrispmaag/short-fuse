import { wireValue, type GameSession, type Intent, type PlayerId, type PlayerView, type TableSeat } from '../engine/types';
import { mountChat } from './chat';
import { captureFocus, clear, h, restoreFocus } from './dom';
import { canPlaceSetupToken, heldValues, isMyPlayTurn, refKey, sameRef } from './rules';
import { clearSelection, createUiState, type TableHandlers, type UiState } from './state';
import { renderLog, renderTable } from './table';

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

  clear(root);
  const main = h('div', { class: 'game-main' });
  const logHost = h('div', { class: 'log-host' });
  const chatHost = h('div', { class: 'chat-host' });
  root.appendChild(h('div', { class: 'game', testid: 'game' }, main, h('aside', { class: 'game-side', 'aria-label': 'Log and chat' }, logHost, chatHost)));
  const unmountChat = mountChat(chatHost, session);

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
      if (!slot || slot.cut) return;
      const mine = ref.player === view.me;
      if (canPlaceSetupToken(view)) {
        if (mine && slot.wire?.color === 'blue') void act({ type: 'setupInfo', wire: { stand: ref.stand, slot: ref.slot } });
        return;
      }
      if (!isMyPlayTurn(view)) return;
      if (!mine) {
        const idx = ui.targets.findIndex((t) => sameRef(t, ref));
        if (idx >= 0) ui.targets.splice(idx, 1);
        else if (!ui.scanner) ui.targets = [ref];
        else ui.targets = [...ui.targets, ref].slice(-2);
        if (ui.targets.length === 0) {
          ui.value = null;
          ui.own = null;
        }
      } else if (ui.targets.length > 0 && slot.wire && slot.wire.color !== 'red') {
        if (ui.own && ui.own.stand === ref.stand && ui.own.slot === ref.slot) {
          ui.own = null;
        } else {
          ui.own = { stand: ref.stand, slot: ref.slot };
          ui.value = wireValue(slot.wire) as number | 'yellow';
        }
      }
      render();
    },
    toggleScanner() {
      ui.scanner = !ui.scanner;
      if (!ui.scanner && ui.targets.length > 1) ui.targets = ui.targets.slice(0, 1);
      render();
    },
    pickValue(v) {
      ui.value = v;
      if (ui.own && latest) {
        const w = latest.seats[latest.me]?.stands[ui.own.stand]?.[ui.own.slot]?.wire;
        if (!w || wireValue(w) !== v) ui.own = null;
      }
      render();
    },
    confirmCut() {
      const need = ui.scanner ? 2 : 1;
      if (ui.targets.length !== need || ui.value === null) return;
      const intent: Intent = { type: 'dualCut', targets: ui.targets.map((t) => ({ ...t })), value: ui.value };
      if (ui.own) intent.own = { ...ui.own };
      void act(intent);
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
    const newGame = !!prev && ((prev.phase === 'over' && view.phase !== 'over') || view.log.length < prev.log.length);
    if (newGame) {
      clearSelection(ui);
      prevCut = null;
    }
    const nowCut = cutKeys(view);
    ui.justCut = prevCut ? new Set([...nowCut].filter((k) => !prevCut!.has(k))) : new Set();
    prevCut = nowCut;

    // Drop a selection that no longer makes sense.
    if (!isMyPlayTurn(view)) clearSelection(ui);
    else {
      ui.targets = ui.targets.filter((t) => !view.seats[t.player]?.stands[t.stand]?.[t.slot]?.cut);
      if (ui.value !== null && !heldValues(view).includes(ui.value)) ui.value = null;
      if (ui.own && view.seats[view.me]?.stands[ui.own.stand]?.[ui.own.slot]?.cut) ui.own = null;
      if (view.seats[view.me]?.scannerUsed) ui.scanner = false;
    }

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
      unsubView();
      unsubStatus();
      unsubSeats();
      unmountChat();
    },
  };
}
