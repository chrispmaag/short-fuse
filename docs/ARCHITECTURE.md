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

### Equipment (v2). Card names and text are our own (see `EQUIPMENT` in types.ts).
14. **R-equipment.** If `setup.equipment` is set, draw `playerCount` distinct cards at random, after the deal, from `EQUIPMENT` with `value ≤ blueMax`. If fewer are eligible, draw all of them. Training has no equipment. Custom has a toggle, on by default.
   - A card **unlocks** once at least 2 blue wires of its value have been cut, in any way. Each card is used once (`used = true`).
   - Cards can't be used in phase `setup`, during a pending choice, or once the game is over.
   - `anytime` cards can be used by any seat, even off-turn, and don't end the turn.
   - `yourTurn` and `startOfTurn` cards can only be used by the current seat.
   - Error codes: an unknown card or one not on the board → `NO_SUCH_EQUIPMENT`; not unlocked → `EQUIPMENT_LOCKED`; already used → `EQUIPMENT_USED`; bad parameters → `BAD_EQUIPMENT_USE`; wrong seat or timing → `NOT_YOUR_TURN`.
15. **R-detectors** (generalises R-scanner). A dual cut may name one detector.
   - Detector types:
     - `scanner`: 2 targets; uses the seat's Dual Scanner.
     - `triple`: exactly 3 targets; uses the Triple Scanner card.
     - `sweep`: the targets must be exactly every uncut wire of ONE stand of one teammate (at least 1); uses the Stand Sweep card.
   - With no `detector`: 1 target is a plain cut, and 2 targets means `scanner`, for backwards compatibility.
   - Targets are always distinct, uncut, and on one other seat. `triple` and `sweep` forbid `'yellow'` in any named value.
   - `value2` uses the Either-Or Probe card. The actor must hold both values, `value2 ≠ value`, and it can be combined with any detector.
   - Every card or scanner involved is consumed whatever the outcome.
   - **Resolution:** a target *matches* if its true value is `value` or `value2`.
     - **1 match:** cut it, plus one of the actor's wires of that matched value. If `own` is given, it must have that value; otherwise use the leftmost.
     - **2 or more matches:** `pending = scannerCut` over the matching refs, and the teammate picks. The actor's wire (of the chosen wire's value) is cut once the choice resolves.
     - **0 matches, Shock Absorber active:** no mistake and no explosion. If exactly 1 target is not red, it gets an info token automatically. If 2 or more are not red, `pending = scannerInfo` over the non-red targets. If all targets are red, nothing happens and red wires stay uncut.
     - **0 matches, single target, no Shock Absorber:** red explodes (`'red'`); otherwise `mistakes + 1` and an info token, with the limit check.
     - **0 matches, multiple targets, no Shock Absorber:** `mistakes + 1`, and at the limit the game is lost (`'detonator'`). Otherwise, if no target is non-red, the bomb explodes (`'red'`); if exactly 1 is non-red, it gets the token automatically; if 2 or more are, `pending = scannerInfo` over them.
16. **Labels.** `matchTag` and `mismatchTag` take `at` = the left wire of a pair (`slot`, `slot + 1`) on one of the user's OWN stands. At most one of the two may be cut. Match needs equal values; mismatch needs different values. Yellow equals yellow and red equals red. The same pair can't carry two labels. Labels are public.
17. **Card specifics.**
   - **markerPen:** an info token on one of your own uncut blue wires.
   - **fuseRewind:** needs `mistakes ≥ 1`; subtracts 1.
   - **recharge:** 1 or 2 distinct seats whose `scannerUsed` is true; resets them.
   - **teamPing:** a value from 1 to `blueMax`. `answers[seat][stand]` says whether that stand has an uncut blue wire of that value. The answers are public in the log.
   - **shockAbsorber:** current seat, before its action, and not already active. Sets `stabilized`, which clears when the turn passes.
   - **handOff:** current seat. `next` must be another seat with uncut wires. The actor takes no action; the turn passes to `next` (`turn + 1`) and play continues clockwise from there.
18. **wireSwap.**
   - The actor gives one uncut wire of their own (`give`) to seat `with`, which must be another seat with uncut wires. This sets `pending = swapGive` with `chooser = with` and `options` = every uncut wire in `with`'s hand.
   - On `choose`, the two wires trade places. Each incoming wire is inserted, in sort order, into the stand the outgoing wire left; among equal sort keys it goes after the last equal one.
   - Info tokens and labels on the two moved wires are removed. Every other token or label on the affected stands follows its wire to the wire's new slot. A label whose two wires are no longer adjacent is removed.
   - The log entry records positions only, never values.
   - It doesn't end anyone's turn.
19. **AI.**
   - It must answer `swapGive` and every other pending choice.
   - Using equipment is optional, but the AI must never get stuck. Sensible uses: `fuseRewind` when `mistakes ≥ 1`; `shockAbsorber` before an uncertain cut; detectors or the probe when they raise the success chance.

20. **R-reveal-choice (user request).** On every successful dual cut, the actor chooses which of their own matching wires to reveal. Revealing a particular position gives the teammate a hint. This applies to plain cuts, all detectors, and the probe.
   - Once the matched value M is known (after any `scannerCut` choice), take the actor's uncut wires of value M:
     - If `own` was given and is one of them, cut it. No prompt.
     - Otherwise, if there is exactly one, cut it automatically.
     - Otherwise, set `pending = ownCut`, with `chooser = actor = the active seat`, `options` = those wires (as WireRefs on the actor's seat, in stand/slot order) and `value = M`. The target wire is already cut at this point.
     - On `choose`, cut the chosen wire and fill `cutOwn` on the log entry. Then run the normal win check and turn pass (R-turn).
   - **Privacy:** `projectView` gives every seat except the chooser `options: []` for `ownCut`, because those positions are secret. Other seats see only "X is choosing which wire to reveal".
   - The legacy "leftmost" default no longer applies. A given `own` whose value is not M is ignored, and the rules above apply.
   - **AI:** it may pass `own` up front, or answer `ownCut` with a sensible pick. It must answer an `ownCut` addressed to it.

21. **R-table-size (user request): 2–5 player tables.** The engine already supports 2–5 players. The user restated the stand split: 2p → 2 stands each; 3p → the captain 2, the others 1; 4–5p → 1 each (`standsFor`). The R-stands deal order (captain's stands first, then clockwise) applies at every size.
   - These already scale with player count: detonator limit = player count, equipment cards drawn = player count, every seat places one opening token.
   - **Dual cut:** may target any other seat. Detector targets must all be on ONE teammate (R-scanner/R-detectors).
   - **Equipment:** Hand Off may name any other seat with uncut wires; Wire Swap may choose any teammate with uncut wires; Recharge restores 1 or 2 seats.
   - **Turn order:** skips seats with no uncut wires (R-turn).
   - **Sessions:**
     - Vs-AI: `players` = 2..5, the human in seat 0 and AI in the rest.
     - Online: the host picks the table size (2..5). Guests take the lowest open seat. Before a game the host can fill or empty seats with AI, or resize the table (never dropping a seated human).
     - `start()` needs every seat filled, with every human seat connected. Play again: the captain passes clockwise to the next seat.
     - Join is rejected with `'full'` when no seat is open.
     - AI seats run in the host's page and answer pending choices addressed to them.

## Multi-seat table layout (UI)
- **Layout:** my seat stays at the bottom. The other seats sit above it in clockwise order starting after me, as a responsive grid of compact seat panels, 1–4 of them.
- **Each seat panel shows:**
  - the seat's name, with "AI" marked on AI seats;
  - captain, scanner and remaining-wires badges;
  - a turn-order number;
  - the seat's 1 or 2 stands.
  The current seat's panel is outlined. The last-turn outline works for any seat.
- **Targeting:** a dual cut can target any teammate's wire. Detectors need all their targets on the same teammate; a target on another seat starts a fresh selection.
- **Lobby:** a player-count selector `players-<n>` (n = 2..5, default 2) for both "Play with AI" and "Host online table".
- **Waiting room:**
  - shows every seat 0..size-1, each one filled or open;
  - the host can resize the table (`table-size-<n>`) and fill or empty an open seat with AI (`seat-ai-<id>`);
  - `start-btn` is enabled only when every seat is filled and connected.

## Last-turn highlight (UI)
After another seat's turn, the UI lightly outlines what that turn did. That means the wires it cut (from the latest `dualCut`, `soloCut` or `revealReds` entry by another seat: `cutTarget`, `cutOwn` or `wires`), or the wire that got the info token on a miss. The outline clears once I act.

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
