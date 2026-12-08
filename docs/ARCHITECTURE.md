# Short Fuse — architecture & team ownership

Short Fuse is an original cooperative wire-cutting deduction game for a team of bomb-disposal experts. It uses TypeScript and Vite with no framework, and it is hosted on GitHub Pages. Online play is peer-to-peer over PeerJS, and the host's browser is authoritative. The current build seats exactly **2 players**: two humans online, or one human with an AI teammate. The engine itself supports 2–5 players.

**The contract is `src/engine/types.ts`.** Code against it. Changes to it go through the coordinator, though additive fields are fine.

## Ownership (touch only your own files)

| Area | Owner | Files |
|---|---|---|
| Tooling, CI, e2e, contract | Coordinator | `package.json`, configs, `.github/`, `tests/e2e/`, `src/engine/types.ts`, `docs/ARCHITECTURE.md`, `README.md` |
| Engine, AI, networking | Engineer | `src/engine/*` (except types.ts), `src/net/*`, `tests/engine/*`, `tests/net/*` |
| Rules spec & conformance | Rule Checker | `docs/RULES.md`, `tests/rules/*` |
| Interface | UI | `index.html`, `src/main.ts`, `src/ui/*`, `src/styles.css`, `tests/ui/*` |

## Data flow
```
UI ──Intent──▶ GameSession ──Action──▶ host: applyAction(state) ──▶ projectView(state, p) ──▶ each seat
                                         ▲                                                  │
                                AI seat: decideAI(view) ◀───────────────────────────────────┘
```
- The engine is pure and deterministic given `seed`. `applyAction` never mutates its input.
- Seats (the local UI, the remote guest and the AI) only ever receive a `PlayerView`. A view must never leak hidden wires, set-aside wires, `seed` or `rng`.
- Vs-AI games run the host in-page.
- Online games run the host in the host's browser. The guest connects over PeerJS (`peer`), or over BroadcastChannel (`broadcast`, used for same-machine tabs and e2e).

## Binding rules decisions (engine and rule tests must agree on these)
These settle the edge cases the source rules leave open. The Rule Checker writes them up in `docs/RULES.md` in our own words (never copy the publisher's rulebook text). The R-ids below are the ones RULES.md uses.

1. **R-setup-colored.** Pick `drawn` distinct kinds (1..11) of each color at random. Make a marker for each one, with `certain = (inPlay === drawn)`. Shuffle the drawn wires and keep `inPlay` of them; the rest go to `setAside`. Then validate: `yellow.inPlay` is even, `0 ≤ inPlay ≤ drawn ≤ 11`, and `1 ≤ blueMax ≤ 12`. `createGame` throws on an invalid setup.
2. **R-deal.** Shuffle every in-play wire with the seeded RNG. Deal one wire at a time, round-robin, over this stand order: the captain's stands first (stand 0, then stand 1), then each following seat clockwise. Sort each stand ascending by `sort`.
3. **R-stands.** Use `standsFor()`. In a 2-player game each seat has 2 stands. A seat's stands together form one **hand**: one opening info token, one scanner, and solo cuts count across both stands.
4. **R-setup-info.** In phase `setup`, starting with the captain and going clockwise, each seat points one info token at an uncut **blue** wire in its own hand. The token shows that wire's true value; yellow is not allowed. A seat with no blue wire is skipped. After the last placement the phase becomes `play`, `current = captain`, and `turn = 1`.
5. **R-dual.** A dual cut is legal only in phase `play` with no pending choice, and only by `current`. The `value` must be an integer from 1 to `setup.blueMax`, or `'yellow'`. The actor must hold an uncut wire of that value (and `own`, if given, must be such a wire). It needs 1 or 2 distinct targets, all uncut, all on the **same** other seat.
   - On a match, the target and one of the actor's wires are cut. Positions never move.
   - Wrong, and the target is red: the bomb explodes and the game is lost (`reason: 'red'`).
   - Wrong, and the target is blue or yellow: `mistakes` goes up by 1, and an info token with the target's true value is placed on the target. If `mistakes` reaches `detonatorLimit(playerCount)`, which is the player count, the game is lost (`'detonator'`). So in a 2-player game the 2nd mistake loses.
6. **R-scanner (Dual Scanner).** Each seat has one per game. The actor names a value and 2 targets on the same teammate's hand, and the scanner counts as used whatever the result.
   - Exactly one target matches: that wire is cut, along with the actor's wire.
   - Both match: `pending = scannerCut` and the teammate chooses which one is cut.
   - Neither matches: `mistakes` goes up by 1. If that reaches the limit, the game is lost. Otherwise:
     - Both targets red: the bomb explodes (`'red'`).
     - Exactly one target red: no explosion. The info token goes automatically on the non-red target.
     - Neither red: `pending = scannerInfo` and the teammate chooses which target gets the info token. Each token shows its own wire's true value.
   - While a pending choice is open, the only legal action is `choose` from `pending.chooser`.
7. **R-solo.** Value V is legal for a solo cut when every uncut wire of value V in the game is in the actor's hand, and the number of those wires is 2 or 4. All of them are cut at once.
8. **R-reveal.** Legal when the actor has at least one uncut wire and every uncut wire they hold is red. All of them are revealed (marked cut).
9. **R-turn.** After an action resolves (including a `choose`), check for a win first: every wire on every stand is cut. Otherwise the turn passes clockwise to the next seat that still has uncut wires, and `turn` goes up by 1. On a loss or win, `phase = 'over'` and an `end` entry is logged.
10. **R-validated.** A blue value is validated once all 4 copies are cut. Yellow is validated once every in-play yellow wire is cut (only when `yellow.inPlay > 0`).
11. **Info tokens** have an unlimited supply. They are never placed on red. A token stays put after its wire is cut, and the UI may hide it.
12. **Visibility.** I see my own hand, every cut wire, every info token, every marker, the log, mistakes, the captain, the current seat and any pending choice. I never see another seat's uncut wires or the set-aside wires, until the game is over.
13. **Play again.** The captain passes to the next seat clockwise.

## UI test hooks (the e2e tests rely on these `data-testid`s)
- Lobby: `name-input`, `preset-<id>` (radio or button for each preset id, plus `preset-custom`), `play-ai`, `host-online`, `join-code-input`, `join-btn`.
- Waiting room: `share-link` (text contains the full join URL), `start-btn`.
- Table: `wire-<player>-<stand>-<slot>` on every wire position, carrying `data-cut="true|false"`, plus `data-color` and `data-value` when the wire is visible to me. `turn-indicator` carries `data-current="<seat>"`. `mistakes` carries `data-mistakes` and `data-limit`. `phase` carries `data-phase`.
- Actions: `action-solo-<value>`, `action-reveal-reds`, `scanner-toggle`, `cut-value-<value>` (the value picker), `confirm-cut`, `cancel-cut`.
- Pending choice: `choose-0` and `choose-1`, on the chooser's screen only.
- End: `outcome` carries `data-result="win|lose"`, and `play-again` (host only).
- Chat: `chat-input`, `chat-send`, `chat-log`.
- `?debug=1` exposes `window.__sf = { session, state(), view() }`.

## Commands
`npm run dev` · `npm test` · `npm run typecheck` · `npm run e2e` · `npm run build`
