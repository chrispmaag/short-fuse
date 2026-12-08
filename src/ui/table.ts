import type { CutValue, PlayerId, PlayerView, WireRef } from '../engine/types';
import { renderPendingDialog, renderToast } from './dialogs';
import { append, clear, h } from './dom';
import { logSentence, outcomeDetail, outcomeTitle, phaseLabel, turnText } from './format';
import {
  STAND_LETTERS,
  canPlaceSetupToken,
  canRevealReds,
  cutCount,
  heldValues,
  isMyPlayTurn,
  posLabel,
  refKey,
  sameRef,
  seatName,
  setupSummary,
  soloValues,
  teammateOf,
  tokensAt,
  valueId,
  valueLabel,
  wireText,
} from './rules';
import type { TableHandlers, UiState } from './state';
import { COLOR_GLYPH, COLOR_LETTER, renderToken, renderWireTile, wireFace } from './wire';

export type { TableHandlers, UiState } from './state';

/** Full re-render of the main table area for one PlayerView. All player text goes through textContent. */
export function renderTable(root: HTMLElement, view: PlayerView, ui: UiState, handlers: TableHandlers): void {
  clear(root);
  const mate = teammateOf(view);
  const myTurn = view.current === view.me && view.phase !== 'over';
  const table = h('div', {
    class: `table phase-${view.phase}${myTurn ? ' is-my-turn' : ''}`,
    testid: 'table',
    'data-phase': view.phase,
    'data-my-turn': myTurn ? 'true' : 'false',
  });

  append(table, [
    renderHud(view),
    view.phase === 'over' ? renderOutcome(view, ui, handlers) : null,
    ui.connection === 'disconnected' && view.phase !== 'over' ? renderDisconnected(handlers) : null,
    renderSeat(view, mate, 'top', ui, handlers),
    renderTrack(view),
    renderSeat(view, view.me, 'bottom', ui, handlers),
    view.phase === 'over' ? null : renderControls(view, ui, handlers),
  ]);
  root.appendChild(table);

  const dialog = renderPendingDialog(view, handlers, ui.busy);
  if (dialog) root.appendChild(dialog);
  if (ui.toast) root.appendChild(renderToast(ui.toast, handlers));
}

// ---------------------------------------------------------------------------
// HUD: phase, turn indicator, detonator gauge
// ---------------------------------------------------------------------------

function renderHud(view: PlayerView): HTMLElement {
  const myTurn = view.current === view.me && view.phase !== 'over';
  const pendingMine = view.pending?.chooser === view.me;
  return h(
    'header',
    { class: 'hud' },
    h('span', { class: `phase-chip phase-${view.phase}`, testid: 'phase', 'data-phase': view.phase, text: phaseLabel(view) }),
    h('div', {
      class: `turn-indicator${(myTurn && !view.pending) || pendingMine ? ' is-mine' : ''}`,
      testid: 'turn-indicator',
      'data-current': view.current,
      role: 'status',
      'aria-live': 'polite',
      text: turnText(view),
    }),
    renderDetonator(view),
  );
}

function renderDetonator(view: PlayerView): HTMLElement {
  const { mistakes, mistakeLimit: limit } = view;
  const left = Math.max(0, limit - mistakes);
  const segs = Array.from({ length: limit }, (_, i) =>
    h('span', { class: `det-seg${i < mistakes ? ' is-lit' : ''}${i === limit - 1 ? ' is-last' : ''}`, 'aria-hidden': 'true' }),
  );
  const sub =
    view.outcome?.result === 'lose' && view.outcome.reason === 'detonator'
      ? 'Detonated'
      : left === 1
        ? 'Next mistake detonates!'
        : `${left} mistakes to detonation`;
  return h(
    'div',
    {
      class: `detonator${left <= 1 ? ' is-critical' : ''}`,
      testid: 'mistakes',
      'data-mistakes': mistakes,
      'data-limit': limit,
      role: 'meter',
      'aria-label': 'Detonator',
      'aria-valuemin': 0,
      'aria-valuemax': limit,
      'aria-valuenow': mistakes,
      'aria-valuetext': `${mistakes} of ${limit} mistakes. ${sub}`,
    },
    h('span', { class: 'det-label' }, 'Detonator ', h('strong', { text: `${mistakes}/${limit}` })),
    h('span', { class: 'det-track' }, segs),
    h('span', { class: 'det-sub', text: sub }),
  );
}

// ---------------------------------------------------------------------------
// Seats and stands
// ---------------------------------------------------------------------------

function wireClickable(view: PlayerView, ui: UiState, ref: WireRef, cut: boolean, color: string | undefined): boolean {
  if (ui.busy || cut) return false;
  const mine = ref.player === view.me;
  if (canPlaceSetupToken(view)) return mine && color === 'blue';
  if (!isMyPlayTurn(view)) return false;
  if (!mine) return true;
  return ui.targets.length > 0 && (color === 'blue' || color === 'yellow');
}

function renderSeat(view: PlayerView, p: PlayerId, pos: 'top' | 'bottom', ui: UiState, handlers: TableHandlers): HTMLElement {
  const seat = view.seats[p];
  const mine = p === view.me;
  const isCurrent = view.current === p && view.phase !== 'over';
  const name = seatName(view, p);

  const head = h(
    'div',
    { class: 'seat-head' },
    h('span', { class: `turn-dot${isCurrent ? ' is-on' : ''}`, 'aria-hidden': 'true' }),
    h('h2', { class: 'seat-name', testid: `seat-name-${p}` }, name, mine ? h('span', { class: 'you', text: ' (you)' }) : null),
    seat?.isCaptain ? h('span', { class: 'badge badge-captain', testid: `captain-${p}`, title: 'Captain: starts the round', text: '★ Captain' }) : null,
    h('span', {
      class: `badge badge-scanner${seat?.scannerUsed ? ' is-used' : ''}`,
      testid: `scanner-${p}`,
      'data-used': seat?.scannerUsed ? 'true' : 'false',
      text: seat?.scannerUsed ? 'Scanner used' : 'Scanner ready',
    }),
    h('span', { class: 'seat-left muted', testid: `remaining-${p}`, text: `${seat?.remaining ?? 0} wire${seat?.remaining === 1 ? '' : 's'} left` }),
  );

  const stands = (seat?.stands ?? []).map((stand, s) => {
    const cells = stand.map((slot, i) => {
      const ref: WireRef = { player: p, stand: s, slot: i };
      const finalWire = view.final?.stands[p]?.[s]?.[i] ?? null;
      const wire = slot.wire ?? finalWire;
      const tokens = slot.cut ? [] : tokensAt(view, ref);
      const clickable = wireClickable(view, ui, ref, slot.cut, wire?.color);
      const selected = mine
        ? !!ui.own && ui.own.stand === s && ui.own.slot === i
        : ui.targets.some((t) => sameRef(t, ref));
      const tile = renderWireTile({
        ref,
        wire,
        cut: slot.cut,
        mine,
        revealed: !slot.wire && !!finalWire,
        tokens,
        clickable,
        selected,
        option: !!view.pending?.options.some((o) => sameRef(o, ref)),
        justCut: ui.justCut.has(refKey(ref)),
        onClick: (r) => handlers.clickWire(r),
      });
      const tokenSlot = h('span', { class: 'token-slot' }, tokens.map((t) => renderToken(ref, t)));
      return h('div', { class: 'cell' }, pos === 'top' ? [tokenSlot, tile] : [tile, tokenSlot]);
    });
    return h(
      'div',
      { class: 'stand', testid: `stand-${p}-${s}` },
      h('span', { class: 'stand-label', 'aria-hidden': 'true', text: STAND_LETTERS[s] }),
      h('div', { class: 'wires', role: 'group', 'aria-label': `${mine ? 'Your' : `${name}'s`} stand ${STAND_LETTERS[s]}`, style: `--n:${stand.length}` }, cells),
    );
  });

  return h(
    'section',
    {
      class: `seat seat-${pos}${mine ? ' is-me' : ''}${isCurrent ? ' is-current' : ''}`,
      testid: `seat-${p}`,
      'aria-label': mine ? 'Your stands' : `${name}'s stands`,
    },
    pos === 'top' ? [head, h('div', { class: 'stands' }, stands)] : [h('div', { class: 'stands' }, stands), head],
  );
}

// ---------------------------------------------------------------------------
// Value track with validation + red/yellow markers
// ---------------------------------------------------------------------------

function renderTrack(view: PlayerView): HTMLElement {
  type Item = { sort: number; el: HTMLElement };
  const items: Item[] = [];
  const validated = new Set(view.validated.map(String));
  for (let n = 1; n <= view.setup.blueMax; n++) {
    const done = validated.has(String(n));
    const cut = Math.min(4, cutCount(view, n));
    items.push({
      sort: n,
      el: h(
        'li',
        {
          class: `track-num${done ? ' is-validated' : ''}`,
          testid: `track-${n}`,
          'data-validated': done ? 'true' : 'false',
          'data-cut-count': cut,
          'aria-label': `Value ${n}: ${done ? 'validated, all four cut' : `${cut} of 4 cut`}`,
        },
        h('span', { class: 'track-n', text: n }),
        h('span', { class: 'pips', 'aria-hidden': 'true' }, [0, 1, 2, 3].map((i) => h('span', { class: `pip${i < cut ? ' is-on' : ''}` }))),
      ),
    });
  }
  const yellowDone = validated.has('yellow');
  for (const m of view.markers) {
    const done = m.color === 'yellow' && yellowDone;
    const near = Math.floor(m.sort);
    const desc = `${m.color} wire near ${near}: ${m.certain ? 'in play' : 'maybe in play'}${done ? ', all cut' : ''}`;
    items.push({
      sort: m.sort,
      el: h(
        'li',
        {
          class: `marker marker-${m.color}${m.certain ? ' is-certain' : ' is-maybe'}${done ? ' is-validated' : ''}`,
          testid: `marker-${m.color}-${m.sort}`,
          'data-certain': m.certain ? 'true' : 'false',
          'aria-label': desc,
          title: desc,
        },
        h('span', { class: 'marker-glyph', 'aria-hidden': 'true', text: COLOR_GLYPH[m.color] }),
        h('span', { class: 'marker-letter', 'aria-hidden': 'true', text: m.certain ? COLOR_LETTER[m.color] : '?' }),
      ),
    });
  }
  items.sort((a, b) => a.sort - b.sort);
  return h(
    'section',
    { class: 'track', 'aria-label': 'Value track' },
    h('h2', { class: 'sr-only', text: 'Value track' }),
    h('ol', { class: 'track-list', testid: 'value-track' }, items.map((i) => i.el)),
    h('p', { class: 'track-setup muted', testid: 'setup-summary', text: setupSummary(view.setup) }),
  );
}

// ---------------------------------------------------------------------------
// Controls: hint, scanner, value picker, solo / reveal
// ---------------------------------------------------------------------------

function controlHint(view: PlayerView, ui: UiState): string {
  const mate = seatName(view, teammateOf(view));
  if (view.phase === 'over') return '';
  if (view.pending) {
    return view.pending.chooser === view.me
      ? 'Your teammate used the Dual Scanner on your wires: make your choice.'
      : `Waiting for ${seatName(view, view.pending.chooser)} to answer the scanner…`;
  }
  if (view.phase === 'setup') {
    return view.current === view.me
      ? `Click one of your blue wires to place your info token. ${mate} will see its value.`
      : `${seatName(view, view.current)} is placing an info token…`;
  }
  if (view.current !== view.me) return `${seatName(view, view.current)} is deciding…`;
  if (heldValues(view).length === 0) return canRevealReds(view) ? 'Only red wires left in your hand: reveal them.' : 'Nothing to cut.';
  const need = ui.scanner ? 2 : 1;
  if (ui.targets.length === 0) {
    return ui.scanner ? `Dual Scanner on: pick two of ${mate}'s hidden wires.` : `Pick one of ${mate}'s hidden wires to cut.`;
  }
  if (ui.targets.length < need) return 'Pick a second wire for the scanner.';
  if (ui.value === null) return 'Name a value you hold (or click your own matching wire).';
  return 'Ready. Confirm the cut.';
}

function renderControls(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement {
  const box = h('section', { class: 'controls', testid: 'controls', 'aria-label': 'Actions' });
  const hint = controlHint(view, ui);
  if (hint) box.appendChild(h('p', { class: 'hint', testid: 'hint', role: 'status', text: hint }));
  if (!isMyPlayTurn(view)) return box;

  const me = view.seats[view.me];
  const held = heldValues(view);
  const row = h('div', { class: 'control-row' });

  if (me && !me.scannerUsed && held.length > 0) {
    row.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: `btn btn-scanner${ui.scanner ? ' is-on' : ''}`,
          testid: 'scanner-toggle',
          'aria-pressed': ui.scanner ? 'true' : 'false',
          disabled: ui.busy,
          onclick: () => handlers.toggleScanner(),
        },
        h('span', { class: 'scanner-icon', 'aria-hidden': 'true', text: '⌖' }),
        ` Dual Scanner: ${ui.scanner ? 'ON' : 'off'}`,
      ),
    );
  }

  for (const v of soloValues(view)) {
    const n = view.seats[view.me]?.stands.flat().filter((s) => !s.cut && s.wire && (v === 'yellow' ? s.wire.color === 'yellow' : s.wire.color === 'blue' && s.wire.sort === v)).length ?? 0;
    row.appendChild(
      h('button', {
        type: 'button',
        class: 'btn btn-solo',
        testid: `action-solo-${valueId(v)}`,
        disabled: ui.busy,
        onclick: () => handlers.solo(v),
        text: `Solo cut ${n === 2 ? 'both' : 'all'} ${v === 'yellow' ? 'yellow' : `${v}s`}`,
      }),
    );
  }
  if (canRevealReds(view)) {
    row.appendChild(
      h('button', {
        type: 'button',
        class: 'btn btn-danger',
        testid: 'action-reveal-reds',
        disabled: ui.busy,
        onclick: () => handlers.revealReds(),
        text: 'Reveal my red wires',
      }),
    );
  }
  if (row.childNodes.length) box.appendChild(row);

  if (ui.targets.length > 0) box.appendChild(renderPicker(view, ui, handlers, held));
  return box;
}

function renderPicker(view: PlayerView, ui: UiState, handlers: TableHandlers, held: CutValue[]): HTMLElement {
  const need = ui.scanner ? 2 : 1;
  const ready = ui.targets.length === need && ui.value !== null && !ui.busy;
  const targets = ui.targets.map(posLabel).join(' + ');
  const confirmText =
    ui.value === null ? 'Cut' : ui.scanner ? `Scan ${targets} for ${valueLabel(ui.value)}` : `Cut ${targets} as ${valueLabel(ui.value)}`;
  const ownWire = ui.own ? view.seats[view.me]?.stands[ui.own.stand]?.[ui.own.slot]?.wire : null;

  return h(
    'div',
    { class: 'picker', testid: 'value-picker' },
    h('p', { class: 'picker-title', id: 'picker-title' }, 'Name a value', ownWire ? h('span', { class: 'muted', text: ` · using your ${posLabel(ui.own!)} (${wireText(ownWire)})` }) : null),
    h(
      'div',
      { class: 'picker-values', role: 'group', 'aria-labelledby': 'picker-title' },
      held.map((v) =>
        h(
          'button',
          {
            type: 'button',
            class: `pick${v === 'yellow' ? ' pick-yellow' : ''}${ui.value === v ? ' is-on' : ''}`,
            testid: `cut-value-${valueId(v)}`,
            'aria-pressed': ui.value === v ? 'true' : 'false',
            'aria-label': v === 'yellow' ? 'Yellow' : `Value ${v}`,
            disabled: ui.busy,
            onclick: () => handlers.pickValue(v),
          },
          v === 'yellow' ? [h('span', { 'aria-hidden': 'true', text: COLOR_GLYPH.yellow }), ' Y'] : String(v),
        ),
      ),
    ),
    h(
      'div',
      { class: 'picker-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', testid: 'confirm-cut', disabled: !ready, onclick: () => handlers.confirmCut(), text: confirmText }),
      h('button', { type: 'button', class: 'btn btn-ghost', testid: 'cancel-cut', onclick: () => handlers.cancelCut(), text: 'Cancel' }),
    ),
  );
}

// ---------------------------------------------------------------------------
// End of game / connection
// ---------------------------------------------------------------------------

function renderOutcome(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement {
  const win = view.outcome?.result === 'win';
  const setAside = view.final?.setAside ?? [];
  return h(
    'section',
    {
      class: `panel outcome ${win ? 'is-win' : 'is-lose'}`,
      testid: 'outcome',
      'data-result': view.outcome?.result ?? 'lose',
      'data-reason': view.outcome?.result === 'lose' ? view.outcome.reason : undefined,
      role: 'alert',
    },
    h('h2', { class: 'outcome-title', text: outcomeTitle(view.outcome) }),
    h('p', { text: outcomeDetail(view.outcome) }),
    setAside.length
      ? h(
          'p',
          { class: 'set-aside', testid: 'set-aside' },
          'Set aside (never in play): ',
          setAside.map((w) => h('span', { class: `wire mini w-${w.color}`, 'aria-label': wireText(w) }, h('span', { class: 'w-face', 'aria-hidden': 'true' }, wireFace(w)))),
        )
      : null,
    h(
      'div',
      { class: 'btn-row' },
      ui.isHost
        ? h('button', { type: 'button', class: 'btn btn-primary', testid: 'play-again', onclick: () => handlers.playAgain(), text: 'Play again' })
        : h('span', { class: 'muted', testid: 'waiting-rematch', text: 'Waiting for the host to start another round…' }),
      h('button', { type: 'button', class: 'btn btn-ghost', testid: 'back-to-lobby', onclick: () => handlers.backToLobby(), text: 'Back to lobby' }),
    ),
  );
}

function renderDisconnected(handlers: TableHandlers): HTMLElement {
  return h(
    'div',
    { class: 'panel banner-error', role: 'alert', testid: 'disconnected' },
    h('strong', { text: 'Connection lost. ' }),
    'The table is unreachable.',
    h('button', { type: 'button', class: 'btn btn-small', testid: 'back-to-lobby', onclick: () => handlers.backToLobby(), text: 'Back to lobby' }),
  );
}

// ---------------------------------------------------------------------------
// Action log (rendered into the side column)
// ---------------------------------------------------------------------------

export function renderLog(root: HTMLElement, view: PlayerView): void {
  clear(root);
  const entries = [...view.log].reverse();
  root.appendChild(
    h(
      'section',
      { class: 'panel log', 'aria-labelledby': 'log-title' },
      h('h2', { id: 'log-title', text: 'Action log' }),
      entries.length
        ? h(
            'ol',
            { class: 'log-list', testid: 'action-log', reversed: true },
            entries.map((e) => h('li', { class: `log-${e.type}${e.type === 'dualCut' && !e.success ? ' is-fail' : ''}`, text: logSentence(view, e) })),
          )
        : h('p', { class: 'muted', testid: 'action-log', text: 'No actions yet.' }),
    ),
  );
}
