import { BLUE_MAX, COLORED_KINDS, MAX_NAME_LENGTH, MAX_PLAYERS, MIN_PLAYERS, PRESETS, type PresetId, type SetupConfig } from '../engine/types';
import { clear, h } from './dom';
import { customSetupError, setupSummary } from './rules';

export type PresetChoice = PresetId | 'custom';

export interface LobbyOptions {
  defaultName?: string;
  /** Prefill for the join code (from ?join=CODE); focuses the Join button. */
  joinCode?: string | null;
  preset?: PresetChoice;
  custom?: SetupConfig;
  /** Table size 2..5 (default 2). */
  players?: number;
}

export interface LobbyHandlers {
  playAI(setup: SetupConfig, name: string, players: number): void;
  hostTable(setup: SetupConfig, name: string, players: number): void;
  joinTable(code: string, name: string): void;
  /** Called whenever the preset/custom choice changes (for persistence). */
  setupChanged?(preset: PresetChoice, custom: SetupConfig): void;
  /** Called when the player count changes (for persistence). */
  playersChanged?(players: number): void;
}

export interface LobbyController {
  setStatus(text: string): void;
  setError(text: string): void;
  setBusy(busy: boolean): void;
  name(): string;
  /** The setup currently chosen, or null if the custom one is invalid. */
  setup(): SetupConfig | null;
}

export const DEFAULT_CUSTOM: SetupConfig = { blueMax: 12, red: { inPlay: 1, drawn: 2 }, yellow: { inPlay: 2, drawn: 2 }, equipment: true };

/** Collapse whitespace, trim and cap at MAX_NAME_LENGTH. May return '' (the host then names the seat). */
export function sanitizeName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
}

/** Uppercase and strip anything that is not a letter or digit. */
export function normalizeJoinCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function cloneSetup(s: SetupConfig): SetupConfig {
  const out: SetupConfig = { blueMax: s.blueMax, red: { ...s.red }, yellow: { ...s.yellow } };
  if (s.equipment !== undefined) out.equipment = s.equipment;
  return out;
}

export function renderLobby(root: HTMLElement, opts: LobbyOptions, handlers: LobbyHandlers): LobbyController {
  clear(root);
  let choice: PresetChoice = opts.preset ?? 'standard';
  const custom = cloneSetup(opts.custom ?? DEFAULT_CUSTOM);

  // --- name -----------------------------------------------------------------
  const nameInput = h('input', {
    id: 'name-input',
    type: 'text',
    testid: 'name-input',
    maxlength: MAX_NAME_LENGTH,
    autocomplete: 'nickname',
    spellcheck: 'false',
    placeholder: 'e.g. Sam',
    'aria-describedby': 'name-hint',
  });
  nameInput.value = (opts.defaultName ?? '').slice(0, MAX_NAME_LENGTH);
  const name = () => sanitizeName(nameInput.value);

  // --- preset picker ---------------------------------------------------------
  const presetButtons = new Map<PresetChoice, HTMLButtonElement>();
  const presetCard = (id: PresetChoice, label: string, desc: string) => {
    const btn = h(
      'button',
      {
        type: 'button',
        role: 'radio',
        class: 'preset',
        testid: `preset-${id}`,
        'data-preset': id,
        onclick: () => select(id),
      },
      h('span', { class: 'preset-label', text: label }),
      h('span', { class: 'preset-desc', text: desc }),
    );
    presetButtons.set(id, btn);
    return btn;
  };
  const presetGroup = h(
    'div',
    { class: 'presets', role: 'radiogroup', 'aria-labelledby': 'preset-title' },
    PRESETS.map((p) => presetCard(p.id, p.label, p.description)),
    presetCard('custom', 'Custom', 'Pick your own blue range, reds and yellows.'),
  );

  // --- custom panel -----------------------------------------------------------
  const num = (id: string, label: string, value: number, min: number, max: number, onValue: (n: number) => void) => {
    const input = h('input', { id, type: 'number', inputmode: 'numeric', min, max, step: 1, testid: id });
    input.value = String(value);
    input.addEventListener('input', () => {
      onValue(input.value.trim() === '' ? NaN : Number(input.value));
      refresh();
    });
    return h('label', { class: 'num-field', for: id }, h('span', { text: label }), input);
  };
  const equipInput = h('input', { id: 'custom-equipment', type: 'checkbox', testid: 'custom-equipment' });
  equipInput.checked = custom.equipment !== false;
  custom.equipment = equipInput.checked;
  equipInput.addEventListener('change', () => {
    custom.equipment = equipInput.checked;
    refresh();
    handlers.setupChanged?.(choice, cloneSetup(custom));
  });
  const equipField = h(
    'label',
    { class: 'check-field', for: 'custom-equipment' },
    equipInput,
    h('span', {}, h('strong', { text: 'Equipment cards' }), h('span', { class: 'muted', text: ' · one card per player, unlocked by cutting two wires of its number' })),
  );
  const customError = h('p', { class: 'form-error', role: 'alert', testid: 'custom-error', id: 'custom-error' });
  const customSummary = h('p', { class: 'muted', testid: 'custom-summary' });
  const customPanel = h(
    'fieldset',
    { class: 'custom-panel', testid: 'custom-panel' },
    h('legend', { text: 'Custom setup' }),
    h(
      'div',
      { class: 'custom-grid' },
      num('custom-blue-max', `Blue: highest value (1–${BLUE_MAX})`, custom.blueMax, 1, BLUE_MAX, (n) => (custom.blueMax = n)),
      num('custom-red-inplay', 'Red wires in play', custom.red.inPlay, 0, COLORED_KINDS, (n) => (custom.red.inPlay = n)),
      num('custom-red-drawn', `Red markers drawn (0–${COLORED_KINDS})`, custom.red.drawn, 0, COLORED_KINDS, (n) => (custom.red.drawn = n)),
      num('custom-yellow-inplay', 'Yellow wires in play (even)', custom.yellow.inPlay, 0, COLORED_KINDS, (n) => (custom.yellow.inPlay = n)),
      num('custom-yellow-drawn', `Yellow markers drawn (0–${COLORED_KINDS})`, custom.yellow.drawn, 0, COLORED_KINDS, (n) => (custom.yellow.drawn = n)),
    ),
    equipField,
    h('p', { class: 'muted hint', text: 'If fewer wires are in play than markers drawn, the board shows “?” markers: some of those wires were secretly set aside.' }),
    customSummary,
    customError,
  );

  // --- actions ----------------------------------------------------------------
  const errorEl = h('p', { class: 'form-error', role: 'alert', testid: 'lobby-error' });
  const statusEl = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite', testid: 'lobby-status' });
  const playAI = h('button', { type: 'button', class: 'btn btn-primary', testid: 'play-ai', text: 'Play with AI teammate' });
  let players = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.round(opts.players ?? MIN_PLAYERS)));
  const playerButtons = new Map<number, HTMLButtonElement>();
  const playersGroup = h('div', { class: 'player-count', role: 'radiogroup', 'aria-labelledby': 'players-title' });
  for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
    const b = h('button', {
      type: 'button',
      role: 'radio',
      class: 'count-pick',
      testid: `players-${n}`,
      'aria-label': `${n} players`,
      onclick: () => {
        players = n;
        refresh();
        handlers.playersChanged?.(n);
      },
      text: n,
    });
    playerButtons.set(n, b);
    playersGroup.appendChild(b);
  }
  const playersHint = h('span', { class: 'muted hint', testid: 'players-hint' });
  const hostBtn = h('button', { type: 'button', class: 'btn', testid: 'host-online', text: 'Host online table' });
  const codeInput = h('input', {
    id: 'join-code-input',
    type: 'text',
    testid: 'join-code-input',
    autocomplete: 'off',
    spellcheck: 'false',
    autocapitalize: 'characters',
    placeholder: 'Table code',
  });
  codeInput.value = opts.joinCode ?? '';
  const joinBtn = h('button', { type: 'submit', class: 'btn', testid: 'join-btn', text: 'Join' });
  let busy = false;

  const currentSetup = (): SetupConfig | null => {
    if (choice === 'custom') return customSetupError(custom) ? null : cloneSetup(custom);
    const p = PRESETS.find((x) => x.id === choice);
    return p ? cloneSetup(p.setup) : null;
  };

  function refresh() {
    for (const [id, btn] of presetButtons) {
      const on = id === choice;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      btn.classList.toggle('is-on', on);
    }
    customPanel.hidden = choice !== 'custom';
    const err = choice === 'custom' ? customSetupError(custom) : null;
    customError.textContent = err ?? '';
    customSummary.textContent = err ? '' : setupSummary(custom);
    for (const [n, b] of playerButtons) {
      const on = n === players;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
      b.tabIndex = on ? 0 : -1;
    }
    playAI.textContent = players > 2 ? 'Play with AI teammates' : 'Play with AI teammate';
    playersHint.textContent =
      players === 2 ? 'You and one teammate, 2 stands each.' : players === 3 ? 'The captain gets 2 stands, the others 1.' : 'One stand each.';
    playAI.disabled = busy || !!err;
    hostBtn.disabled = busy || !!err;
    joinBtn.disabled = busy;
  }

  function select(id: PresetChoice) {
    choice = id;
    refresh();
    handlers.setupChanged?.(choice, cloneSetup(custom));
  }

  presetGroup.addEventListener('keydown', (e: KeyboardEvent) => {
    const ids = [...presetButtons.keys()];
    const i = ids.indexOf(choice);
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % ids.length;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + ids.length) % ids.length;
    if (next < 0) return;
    e.preventDefault();
    select(ids[next]);
    presetButtons.get(ids[next])?.focus();
  });

  const withSetup = (fn: (setup: SetupConfig, name: string) => void) => () => {
    errorEl.textContent = '';
    const setup = currentSetup();
    if (!setup) {
      errorEl.textContent = 'Fix the custom setup first.';
      return;
    }
    handlers.setupChanged?.(choice, cloneSetup(custom));
    fn(setup, name());
  };
  playAI.addEventListener('click', withSetup((s, n) => handlers.playAI(s, n, players)));
  hostBtn.addEventListener('click', withSetup((s, n) => handlers.hostTable(s, n, players)));

  const joinForm = h(
    'form',
    {
      class: 'join-row',
      novalidate: true,
      onsubmit: (e: Event) => {
        e.preventDefault();
        errorEl.textContent = '';
        const code = normalizeJoinCode(codeInput.value);
        if (!code) {
          errorEl.textContent = 'Enter a table code to join.';
          codeInput.focus();
          return;
        }
        handlers.joinTable(code, name());
      },
    },
    h('label', { class: 'sr-only', for: 'join-code-input', text: 'Table code' }),
    codeInput,
    joinBtn,
  );

  root.appendChild(
    h(
      'main',
      { class: 'lobby', testid: 'lobby' },
      h(
        'header',
        { class: 'lobby-head' },
        h('div', { class: 'logo', 'aria-hidden': 'true' }, h('span', { class: 'logo-wire w-blue' }), h('span', { class: 'logo-wire w-yellow' }), h('span', { class: 'logo-wire w-red' })),
        h('h1', { text: 'Short Fuse' }),
        h('p', { class: 'tagline', text: 'A cooperative wire-cutting puzzle for 2–5 players. Cut every wire before the detonator runs out, and never touch a red one.' }),
      ),
      opts.joinCode
        ? h('p', { class: 'panel invite', role: 'status', testid: 'invite' }, 'You were invited to table ', h('strong', { text: opts.joinCode }), '. Enter your name and press Join.')
        : null,
      h(
        'div',
        { class: 'field name-field' },
        h('label', { for: 'name-input', text: 'Your name' }),
        nameInput,
        h('span', { id: 'name-hint', class: 'muted hint', text: `Shown to your teammates. Up to ${MAX_NAME_LENGTH} characters.` }),
      ),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'preset-title' },
        h('h2', { id: 'preset-title', text: 'Bomb difficulty' }),
        presetGroup,
        customPanel,
      ),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'play-title' },
        h('h2', { id: 'play-title', text: 'Play' }),
        h('div', { class: 'players-field' }, h('span', { id: 'players-title', class: 'field-label', text: 'Players at the table' }), playersGroup, playersHint),
        h('div', { class: 'btn-row' }, playAI, hostBtn),
        h('div', { class: 'or muted', text: 'or join a friend’s table' }),
        joinForm,
        statusEl,
        errorEl,
      ),
      renderHowTo(),
    ),
  );

  refresh();
  if (opts.joinCode) joinBtn.focus();

  return {
    setStatus(text) {
      statusEl.textContent = text;
    },
    setError(text) {
      errorEl.textContent = text;
    },
    setBusy(b) {
      busy = b;
      refresh();
    },
    name,
    setup: currentSetup,
  };
}

function renderHowTo(): HTMLElement {
  const li = (strong: string, rest: string) => h('li', {}, h('strong', { text: strong }), ` ${rest}`);
  return h(
    'details',
    { class: 'howto' },
    h('summary', { text: 'How to play' }),
    h(
      'ul',
      {},
      li('Your stands:', 'you see your own wires (sorted low to high) and every cut wire, but not your teammates’ hidden wires. With 2 players everyone has 2 stands; with 3 the captain has 2 and the others 1; with 4–5, one each.'),
      li('Setup:', 'everyone points an info token at one of their own blue wires so the team learns its value.'),
      li('Dual cut:', 'point at a teammate’s hidden wire and name a value you hold. Right: both wires are cut. Wrong: the detonator ticks and an info token shows the true value.'),
      li('Dual Scanner:', 'once per game, point at two wires of one teammate at once.'),
      li('Solo cut:', 'when every remaining wire of a value is in your own hand (2 or 4), cut them all.'),
      li('Red wires:', 'if a teammate points at one, the bomb explodes. When only reds are left in your hand, reveal them.'),
      li('Yellow wires:', 'all play as “yellow” and can be cut like a value.'),
    ),
  );
}
