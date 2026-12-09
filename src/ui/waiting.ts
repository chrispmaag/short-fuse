import { MAX_PLAYERS, MIN_PLAYERS, type PlayerId, type SessionStatus, type SetupConfig, type TableSeat } from '../engine/types';
import { clear, h } from './dom';
import { setupSummary } from './rules';

export interface WaitingModel {
  code: string;
  link: string;
  /** Filled seats only (human or AI); ids 0..size-1 not listed are open. */
  seats: TableSeat[];
  /** Table size (number of seats). */
  size: number;
  myId: number;
  isHost: boolean;
  status: SessionStatus;
  setup: SetupConfig | null;
  error: string | null;
  starting: boolean;
}

export interface WaitingHandlers {
  start(): void;
  leave(): void;
  /** Host only: resize the table. */
  setSize?(n: number): void;
  /** Host only: put an AI in an open seat (true) or remove one (false). */
  setSeatAI?(id: PlayerId, ai: boolean): void;
}

/** Every seat 0..size-1 is filled, and every human seat is connected. */
export function tableReady(seats: TableSeat[], size: number): boolean {
  for (let id = 0; id < size; id++) {
    const seat = seats.find((s) => s.id === id);
    if (!seat || (!seat.isAI && !seat.connected)) return false;
  }
  return true;
}

/** Pre-game waiting room for an online table (host and guests). */
export function renderWaitingRoom(root: HTMLElement, m: WaitingModel, handlers: WaitingHandlers): void {
  clear(root);
  const host = m.seats.find((s) => s.isHost);
  const hostLabel = host?.name || 'the host';
  const size = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, m.size));
  const inRange = m.seats.filter((s) => s.id < size);
  const ready = tableReady(m.seats, size);
  const canEdit = m.isHost && m.status !== 'disconnected';

  const copyBtn = h('button', { type: 'button', class: 'btn btn-small', testid: 'copy-link', text: 'Copy link' });
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(m.link);
      copyBtn.textContent = 'Copied!';
    } catch {
      copyBtn.textContent = 'Copy failed: select the link';
    }
  });

  // Table size (host can change it; a seated human can never be dropped).
  const highestHuman = Math.max(0, ...m.seats.filter((s) => !s.isAI).map((s) => s.id));
  const sizeRow = h('div', { class: 'player-count', role: canEdit ? 'radiogroup' : undefined, 'aria-label': 'Table size' });
  for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
    const on = n === size;
    sizeRow.appendChild(
      canEdit
        ? h('button', {
            type: 'button',
            role: 'radio',
            class: `count-pick${on ? ' is-on' : ''}`,
            testid: `table-size-${n}`,
            'aria-checked': on ? 'true' : 'false',
            'aria-label': `${n} seats`,
            disabled: n <= highestHuman,
            title: n <= highestHuman ? 'A player is seated beyond this size' : undefined,
            onclick: () => handlers.setSize?.(n),
            text: n,
          })
        : h('span', { class: `count-pick is-static${on ? ' is-on' : ''}`, 'aria-hidden': 'true', text: n }),
    );
  }

  const list = h('ul', { class: 'seat-list', testid: 'seat-list', 'aria-label': 'Seats at the table' });
  for (let id = 0; id < size; id++) {
    const seat = m.seats.find((s) => s.id === id);
    const aiBtn = (ai: boolean) =>
      canEdit && id !== 0
        ? h('button', {
            type: 'button',
            class: 'btn btn-small btn-ghost seat-ai',
            testid: `seat-ai-${id}`,
            onclick: () => handlers.setSeatAI?.(id as PlayerId, ai),
            text: ai ? 'Add AI' : 'Remove AI',
          })
        : null;
    if (!seat) {
      list.appendChild(
        h(
          'li',
          { class: 'seat-row seat-empty', testid: `seat-row-${id}`, 'data-open': 'true' },
          h('span', { class: 'seat-num', 'aria-hidden': 'true', text: id + 1 }),
          h('span', { class: 'muted seat-row-name', text: 'Open seat' }),
          aiBtn(true),
        ),
      );
      continue;
    }
    list.appendChild(
      h(
        'li',
        { class: `seat-row${seat.connected || seat.isAI ? '' : ' is-gone'}${seat.id === m.myId ? ' is-me' : ''}`, testid: `seat-row-${id}`, 'data-ai': seat.isAI ? 'true' : 'false' },
        h('span', { class: 'seat-num', 'aria-hidden': 'true', text: id + 1 }),
        h('span', { class: 'seat-row-name', text: seat.name }),
        seat.isHost ? h('span', { class: 'badge', text: 'host' }) : null,
        seat.id === m.myId ? h('span', { class: 'badge badge-you', text: 'you' }) : null,
        seat.isAI ? h('span', { class: 'badge badge-ai', text: 'AI' }) : null,
        seat.connected || seat.isAI ? null : h('span', { class: 'badge badge-warn', text: 'disconnected' }),
        seat.isAI ? aiBtn(false) : null,
      ),
    );
  }

  let footer: HTMLElement;
  if (m.status === 'disconnected') {
    footer = h('p', { class: 'form-error', role: 'alert', testid: 'waiting-error', text: 'Lost the connection to the table.' });
  } else if (m.isHost) {
    const open = size - inRange.length;
    footer = h(
      'div',
      { class: 'waiting-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-primary',
        testid: 'start-btn',
        disabled: !ready || m.starting,
        onclick: () => handlers.start(),
        text: 'Start game',
      }),
      h('span', {
        class: 'muted',
        testid: 'start-hint',
        text: ready
          ? 'Every seat is filled. Start when ready.'
          : open > 0
            ? `${open} open seat${open === 1 ? '' : 's'}: share the link or add AI teammates.`
            : 'Waiting for every player to be connected.',
      }),
    );
  } else {
    footer = h('p', { class: 'waiting', role: 'status', testid: 'waiting-host' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), `Waiting for ${hostLabel} to start…`);
  }

  root.appendChild(
    h(
      'main',
      { class: 'lobby waiting-room', testid: 'waiting-room', 'data-size': size },
      h('header', { class: 'lobby-head' }, h('h1', { text: 'Waiting room' })),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'share-title' },
        h('h2', { id: 'share-title' }, 'Table code ', h('strong', { class: 'table-code', testid: 'table-code', text: m.code })),
        h('p', { class: 'muted', text: 'Send this link to your teammates:' }),
        h('div', { class: 'share' }, h('a', { class: 'share-link', href: m.link, testid: 'share-link', target: '_blank', rel: 'noopener', text: m.link }), copyBtn),
        m.setup ? h('p', { class: 'muted', testid: 'waiting-setup' }, 'Bomb: ', h('strong', { text: setupSummary(m.setup) })) : null,
      ),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'seats-title' },
        h('h2', { id: 'seats-title', testid: 'seat-count', text: `Seats ${inRange.length}/${size}` }),
        h('div', { class: 'players-field' }, h('span', { class: 'field-label', text: canEdit ? 'Table size' : `Table size: ${size}` }), sizeRow),
        list,
        footer,
        m.error ? h('p', { class: 'form-error', role: 'alert', testid: 'start-error', text: m.error }) : null,
      ),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn btn-ghost', testid: 'leave-table', onclick: () => handlers.leave(), text: 'Leave table' })),
    ),
  );
}
