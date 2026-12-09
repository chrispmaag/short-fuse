import type { CutValue, PlayerId, PlayerView, SlotView, WireRef } from '../engine/types';
import { cutReady, pickerValues, targetsComplete, value2Options } from './cut';
import { renderPendingDialog, renderSwapPanel, renderToast } from './dialogs';
import { detectorAvailable, equipUsable, renderEquipPanel, renderEquipmentRow } from './equipment';
import { append, clear, h } from './dom';
import { isMyMove, logSentence, outcomeDetail, outcomeTitle, phaseLabel, turnText } from './format';
import {
  STAND_LETTERS,
  canPlaceSetupToken,
  canRevealReds,
  cutCount,
  heldValues,
  isMyPlayTurn,
  labelPairs,
  lastTurnRefs,
  posLabel,
  refKey,
  sameRef,
  seatName,
  setupSummary,
  soloValues,
  othersClockwise,
  teammateWord,
  tokensAt,
  valueId,
  valueLabel,
  wireText,
} from './rules';
import { targetsNeeded, type CutDetector, type TableHandlers, type UiState } from './state';
import { COLOR_GLYPH, COLOR_LETTER, renderToken, renderWireTile, wireFace } from './wire';

export type { TableHandlers, UiState } from './state';

/** Full re-render of the main table area for one PlayerView. All player text goes through textContent. */
export function renderTable(root: HTMLElement, view: PlayerView, ui: UiState, handlers: TableHandlers): void {
  clear(root);
  const others = othersClockwise(view);
  const myTurn = view.current === view.me && view.phase !== 'over';
  const myMove = isMyMove(view);
  const last = new Set(view.phase === 'over' ? [] : lastTurnRefs(view).map(refKey));
  const table = h('div', {
    class: `table phase-${view.phase}${myTurn ? ' is-my-turn' : ''}${myMove ? ' is-my-move' : ''}`,
    testid: 'table',
    'data-phase': view.phase,
    'data-my-turn': myTurn ? 'true' : 'false',
    'data-my-move': myMove ? 'true' : 'false',
  });

  append(table, [
    renderHud(view),
    view.phase === 'over' ? renderOutcome(view, ui, handlers) : null,
    ui.connection === 'disconnected' && view.phase !== 'over' ? renderDisconnected(handlers) : null,
    h(
      'div',
      { class: `others others-${others.length}`, testid: 'others' },
      others.map((p, k) => renderSeat(view, p, 'top', ui, handlers, last, k + 1)),
    ),
    renderTrack(view),
    renderEquipmentRow(view, ui, handlers),
    renderSeat(view, view.me, 'bottom', ui, handlers, last),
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
  const mine = isMyMove(view);
  return h(
    'header',
    { class: `hud${mine ? ' is-mine' : ''}`, testid: 'hud' },
    h('span', { class: `phase-chip phase-${view.phase}`, testid: 'phase', 'data-phase': view.phase, text: phaseLabel(view) }),
    h(
      'div',
      { class: 'turn-wrap' },
      mine ? h('span', { class: 'your-move-pill', testid: 'your-move-pill', 'aria-hidden': 'true', text: '▶ YOUR MOVE' }) : null,
      h('div', {
        class: `turn-indicator${mine ? ' is-mine' : ''}`,
        testid: 'turn-indicator',
        'data-current': view.current,
        'data-mine': mine ? 'true' : 'false',
        role: 'status',
        'aria-live': 'polite',
        text: turnText(view),
      }),
    ),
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
      class: `detonator${left <= 1 ? ' is-critical' : ''}${view.stabilized ? ' is-shielded' : ''}`,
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
    view.stabilized
      ? h('span', { class: 'badge badge-shield', testid: 'shielded', title: 'Shock Absorber: a miss this turn will not count', text: '⛨ Shielded' })
      : null,
  );
}

// ---------------------------------------------------------------------------
// Seats and stands
// ---------------------------------------------------------------------------

function wireClickable(view: PlayerView, ui: UiState, ref: WireRef, slot: SlotView, color: string | undefined): boolean {
  if (ui.busy || view.phase === 'over') return false;
  const mine = ref.player === view.me;
  const p = view.pending;
  if (p) return (p.kind === 'swapGive' || p.kind === 'ownCut') && p.chooser === view.me && mine && p.options.some((o) => sameRef(o, ref));
  if (ui.equip && view.phase === 'play') {
    if (!mine) return false;
    const at = (o: { stand: number; slot: number }) => o.stand === ref.stand && o.slot === ref.slot;
    switch (ui.equip.id) {
      case 'markerPen':
        return !slot.cut && color === 'blue';
      case 'matchTag':
        return labelPairs(view, 'equal').some(at);
      case 'mismatchTag':
        return labelPairs(view, 'notEqual').some(at);
      case 'wireSwap':
        return !slot.cut;
      default:
        return false;
    }
  }
  const cut = slot.cut;
  if (cut) return false;
  if (canPlaceSetupToken(view)) return mine && color === 'blue';
  if (!isMyPlayTurn(view)) return false;
  return !mine;
}

function renderSeat(
  view: PlayerView,
  p: PlayerId,
  pos: 'top' | 'bottom',
  ui: UiState,
  handlers: TableHandlers,
  last: Set<string>,
  /** Turns after mine (1 = plays right after me); 0 for my own seat. */
  order = 0,
): HTMLElement {
  const seat = view.seats[p];
  const mine = p === view.me;
  const isCurrent = view.current === p && view.phase !== 'over';
  const name = seatName(view, p);
  const isAI = ui.seats.find((s) => s.id === p)?.isAI ?? false;
  const compact = view.playerCount > 2 && !mine;

  const head = h(
    'div',
    { class: 'seat-head' },
    h('span', { class: `turn-dot${isCurrent ? ' is-on' : ''}`, 'aria-hidden': 'true' }),
    view.playerCount > 2
      ? h('span', {
          class: 'seat-order',
          testid: `seat-order-${p}`,
          title: mine ? 'You' : order === 1 ? 'Plays right after you' : `Plays ${order} turns after you`,
          text: mine ? '•' : `+${order}`,
        })
      : null,
    h('h2', { class: 'seat-name', testid: `seat-name-${p}` }, name, mine ? h('span', { class: 'you', text: ' (you)' }) : null),
    isAI ? h('span', { class: 'badge badge-ai', testid: `ai-${p}`, text: 'AI' }) : null,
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
      const clickable = wireClickable(view, ui, ref, slot, wire?.color);
      const give = ui.equip?.give;
      const selected = mine
        ? !!give && give.stand === s && give.slot === i
        : ui.targets.some((t) => sameRef(t, ref));
      const tile = renderWireTile({
        ref,
        owner: compact ? name : undefined,
        wire,
        cut: slot.cut,
        mine,
        revealed: !slot.wire && !!finalWire,
        tokens,
        clickable,
        selected,
        option: !!view.pending?.options.some((o) => sameRef(o, ref)),
        justCut: ui.justCut.has(refKey(ref)),
        last: last.has(refKey(ref)),
        onClick: (r) => handlers.clickWire(r),
      });
      const tokenSlot = h('span', { class: 'token-slot' }, tokens.map((t) => renderToken(ref, t)));
      const label = (view.labels ?? []).find((l) => l.player === p && l.stand === s && l.slot === i);
      const labelEl = label
        ? h('span', {
            class: `wire-label label-${label.kind}`,
            testid: `label-${p}-${s}-${i}`,
            'data-kind': label.kind,
            role: 'img',
            'aria-label': `${posLabel(ref)} and ${posLabel({ stand: s, slot: i + 1 })}: ${label.kind === 'equal' ? 'same value' : 'different values'}`,
            text: label.kind === 'equal' ? '=' : '≠',
          })
        : null;
      return h('div', { class: 'cell' }, pos === 'top' ? [tokenSlot, tile] : [tile, tokenSlot], labelEl);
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
      class: `seat seat-${pos}${compact ? ' is-compact' : ''}${mine ? ' is-me' : ''}${isCurrent ? ' is-current' : ''}${mine && isMyMove(view) ? ' is-acting' : ''}`,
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
  const mate = teammateWord(view);
  const several = othersClockwise(view).length > 1;
  const one = several ? 'one teammate' : mate;
  if (view.phase === 'over') return '';
  if (view.pending) {
    const chooser = seatName(view, view.pending.chooser);
    if (view.pending.kind === 'ownCut') {
      return view.pending.chooser === view.me ? '' : `${chooser} is choosing which wire to reveal…`;
    }
    if (view.pending.chooser === view.me) {
      return view.pending.kind === 'swapGive'
        ? 'Your teammate wants to swap: pick one of your uncut wires to give.'
        : 'Your teammate scanned your wires: make your choice.';
    }
    return `Waiting for ${chooser} to choose…`;
  }
  if (view.phase === 'setup') {
    return view.current === view.me
      ? `Click one of your blue wires to place your info token. ${several ? 'Your teammates' : mate} will see its value.`
      : `${seatName(view, view.current)} is placing an info token…`;
  }
  if (ui.equip) return '';
  if (view.current !== view.me) return `${seatName(view, view.current)} is deciding…`;
  if (heldValues(view).length === 0) return canRevealReds(view) ? 'Only red wires left in your hand: reveal them.' : 'Nothing to cut.';
  if (ui.targets.length === 0) {
    if (ui.detector === 'scanner') return `Dual Scanner on: pick two hidden wires of ${one}.`;
    if (ui.detector === 'triple') return `Triple Scanner on: pick three hidden wires of ${one}.`;
    if (ui.detector === 'sweep') return `Stand Sweep on: click any wire of ${several ? 'a teammate’s stand' : `one of ${mate}'s stands`}.`;
    return several ? 'Pick a hidden wire of any teammate to cut.' : `Pick one of ${mate}'s hidden wires to cut.`;
  }
  if (!targetsComplete(view, ui)) {
    const left = targetsNeeded(ui.detector) - ui.targets.length;
    return `Pick ${left} more wire${left === 1 ? '' : 's'}.`;
  }
  if (ui.value === null) return 'Name a value you hold.';
  if (ui.probe && ui.value2 === null) return 'Either-Or Probe: name a second value.';
  return 'Ready. Confirm the cut.';
}

const DETECTOR_LABEL: Record<CutDetector, string> = { scanner: 'Dual Scanner', triple: 'Triple Scanner', sweep: 'Stand Sweep' };

function detectorButton(ui: UiState, handlers: TableHandlers, d: CutDetector): HTMLElement {
  const on = ui.detector === d;
  const btn = h(
    'button',
    {
      type: 'button',
      class: `btn btn-scanner${on ? ' is-on' : ''}`,
      testid: `detector-${d}`,
      'aria-pressed': on ? 'true' : 'false',
      disabled: ui.busy,
    },
    h('span', { class: 'scanner-icon', 'aria-hidden': 'true', text: d === 'sweep' ? '⇔' : '⌖' }),
    ` ${DETECTOR_LABEL[d]}: ${on ? 'ON' : 'off'}`,
  );
  if (d !== 'scanner') {
    btn.addEventListener('click', () => handlers.setDetector(d));
    return btn;
  }
  // `scanner-toggle` is kept as an alias (older tests); the click handler lives on the wrapper.
  return h('span', { class: 'alias', testid: 'scanner-toggle', 'data-on': on ? 'true' : 'false', onclick: () => !ui.busy && handlers.setDetector('scanner') }, btn);
}

function renderControls(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement {
  const box = h('section', { class: 'controls', testid: 'controls', 'aria-label': 'Actions' });
  const swap = renderSwapPanel(view, handlers, ui.busy);
  if (swap) box.appendChild(swap);
  const hint = controlHint(view, ui);
  if (hint) box.appendChild(h('p', { class: 'hint', testid: 'hint', role: 'status', text: hint }));
  const equipPanel = renderEquipPanel(view, ui, handlers);
  if (equipPanel) {
    box.appendChild(equipPanel);
    return box;
  }
  if (!isMyPlayTurn(view)) return box;

  const row = h('div', { class: 'control-row' });
  for (const d of ['scanner', 'triple', 'sweep'] as const) if (detectorAvailable(view, d) || ui.detector === d) row.appendChild(detectorButton(ui, handlers, d));
  if (equipUsable(view, 'eitherOrProbe') || ui.probe) {
    row.appendChild(
      h('button', {
        type: 'button',
        class: `btn btn-scanner${ui.probe ? ' is-on' : ''}`,
        testid: 'probe-toggle',
        'aria-pressed': ui.probe ? 'true' : 'false',
        disabled: ui.busy,
        onclick: () => handlers.toggleProbe(),
        text: `Either-Or Probe: ${ui.probe ? 'ON' : 'off'}`,
      }),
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

  if (ui.targets.length > 0) box.appendChild(renderPicker(view, ui, handlers));
  return box;
}

function valueButton(v: CutValue, on: boolean, testid: string, busy: boolean, onclick: () => void): HTMLElement {
  return h(
    'button',
    {
      type: 'button',
      class: `pick${v === 'yellow' ? ' pick-yellow' : ''}${on ? ' is-on' : ''}`,
      testid,
      'aria-pressed': on ? 'true' : 'false',
      'aria-label': v === 'yellow' ? 'Yellow' : `Value ${v}`,
      disabled: busy,
      onclick,
    },
    v === 'yellow' ? [h('span', { 'aria-hidden': 'true', text: COLOR_GLYPH.yellow }), ' Y'] : String(v),
  );
}

function renderPicker(view: PlayerView, ui: UiState, handlers: TableHandlers): HTMLElement {
  const ready = cutReady(view, ui);
  // Several teammates: say whose wires ("AI 3's A5"); all targets share one seat.
  const owner = othersClockwise(view).length > 1 && ui.targets.length ? `${seatName(view, ui.targets[0].player)}'s ` : '';
  const targets = owner + ui.targets.map(posLabel).join(' + ');
  const named = ui.value === null ? '' : ui.probe && ui.value2 !== null ? `${valueLabel(ui.value)} or ${valueLabel(ui.value2)}` : valueLabel(ui.value);
  const confirmText = ui.value === null ? 'Cut' : ui.detector ? `${DETECTOR_LABEL[ui.detector]} ${targets} for ${named}` : `Cut ${targets} as ${named}`;

  return h(
    'div',
    { class: 'picker', testid: 'value-picker' },
    h('p', { class: 'picker-title', id: 'picker-title', text: 'Name a value' }),
    h(
      'div',
      { class: 'picker-values', role: 'group', 'aria-labelledby': 'picker-title' },
      pickerValues(view, ui).map((v) => valueButton(v, ui.value === v, `cut-value-${valueId(v)}`, ui.busy, () => handlers.pickValue(v))),
    ),
    ui.probe
      ? [
          h('p', { class: 'picker-title', id: 'picker2-title', text: 'Or a second value (Either-Or Probe)' }),
          h(
            'div',
            { class: 'picker-values', role: 'group', 'aria-labelledby': 'picker2-title', testid: 'value2-picker' },
            value2Options(view, ui).map((v) => valueButton(v, ui.value2 === v, `cut-value2-${valueId(v)}`, ui.busy, () => handlers.pickValue2(v))),
          ),
        ]
      : null,
    h(
      'div',
      { class: 'picker-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', testid: 'confirm-cut', disabled: !ready, onclick: () => handlers.confirmCut(), text: confirmText }),
      h('button', { type: 'button', class: 'btn btn-ghost', testid: 'cancel-cut', onclick: () => handlers.cancelCut(), text: 'Cancel' }),
    ),
  );
}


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
