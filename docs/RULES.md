# Short Fuse — Rules

Short Fuse is a cooperative deduction game. The whole table is one team of bomb technicians. Every player holds a hand of numbered wires, hidden from teammates, sorted from lowest to highest. Together you must cut **every** wire on the table. Each cut pairs one of your wires with a matching wire in a teammate's hand, so you have to work out what your teammates are holding from the order of their stands, the info tokens on the table and the wires already cut. Name a wrong value and the detonator ticks closer. Point at a red wire and the bomb goes off.

This document is the single source of truth for the rules. Every rule has a stable ID (`R-xx`). Code comments, tests (`tests/rules/*.test.ts`, where every test name starts with its rule ID) and bug reports refer to these IDs. Never rename an ID. If a rule is retired, mark it *withdrawn* and keep the ID.

Below, **N** is the number of players. The current build seats exactly 2 players (two people online, or one person with an AI teammate), but the engine supports 2 to 5 and these rules cover every count. Paragraphs marked **Engine** are aimed at implementers. Everything else is written for players.

---

## 1. Components

**R-wires Wires.** There are three colors of wire:
  - **48 blue wires**: the numbers 1 to 12, four copies of each.
  - **11 yellow wires**, one of each *kind* k = 1..11. A yellow wire of kind k has sort key **k.1** (1.1, 2.1, …, 11.1).
  - **11 red wires**, one of each kind k = 1..11. A red wire of kind k has sort key **k.5** (1.5, 2.5, …, 11.5).

A blue wire's sort key is simply its number. A game never uses all the yellow and red wires: the setup (R-presets) says how many take part.

**R-values Play values.** The sort key only decides where a wire sits on a stand. During play, a wire's **value** is:
  - blue: its number, 1 to 12;
  - yellow: `yellow`. All yellow wires share this one value, whatever their kind;
  - red: `red`. All red wires share this one value.

So yellow 3.1 and yellow 9.1 *match* each other, and nobody can ever ask for `red` (R-dual).

**R-info Info tokens.** An info token sits on the table pointing at one wire and shows that wire's true value: a blue number or `yellow`. There is no red info token: a token is never placed on a red wire. The supply of tokens is unlimited. A token stays where it is after its wire is cut (the interface may hide it).

**R-markers Color markers.** For each yellow and red kind drawn during setup, a marker on the board shows that kind's sort key, so everyone knows roughly where colored wires could sit. A marker is either **certain** (that wire is definitely in play) or **possible** (`?`, it might have been set aside; see R-setup-colored).

**R-detonator-track Detonator.** The detonator counts the team's wrong cuts (*mistakes*). It starts at 0. Its limit is **N**, the number of players (R-detonator).

## 2. Setup

**R-players Players.** A game has 2 to 5 players, seated 0 to N − 1 in clockwise (turn) order. **Engine:** `createGame` throws if `names` has fewer than 2 or more than 5 entries.

**R-presets Presets.** Instead of a book of scenarios, a game is set up from one of four presets (or a custom choice with the same fields):

| Preset | Blue wires | Red | Yellow |
|---|---|---|---|
| Training | 1–6 only (24 wires) | none | none |
| Standard | all 48 | 1 (position known) | 2 (positions known) |
| Tricky | all 48 | 1 of 2 possible | 2 of 3 possible |
| Hard | all 48 | 2 (positions known) | 4 (positions known) |

A setup is written as `blueMax` (blue numbers 1..blueMax are used, four copies each) plus, for red and for yellow, "`inPlay` of `drawn`".

**R-setup-valid Valid setups.** A setup is valid when:
  - `blueMax` is a whole number from 1 to 12;
  - for each of red and yellow, `0 ≤ inPlay ≤ drawn ≤ 11`;
  - yellow `inPlay` is even (0, 2 or 4), so yellow wires can always be cut in pairs.

**Engine:** `validateSetup(cfg)` returns `null` for a valid setup and a readable message otherwise. `createGame` throws on an invalid setup. Every preset is valid.

**R-setup-colored Colored wires.** For each color, draw `drawn` different kinds at random and put a marker on the board for each one. If `inPlay = drawn`, the markers are *certain*. Otherwise they are *possible*: shuffle the drawn wires face down, keep `inPlay` of them and set the rest aside, unseen, out of the game. So in Tricky, the board shows two red sort keys, but only one of those two red wires is really in someone's hand.

**R-captain Captain.** One player is the captain. For the first game the captain is chosen at random (or by the host). In each new game ("play again") the role passes to the next seat clockwise. The captain places the first info token and takes the first turn.

**R-stands Stands and hands.** Each player gets one or two stands:

| N | Captain | Everyone else |
|---|---|---|
| 2 | 2 | 2 |
| 3 | 2 | 1 |
| 4–5 | 1 | 1 |

All of a player's stands together make up their **hand**. A hand gets one opening info token (R-setup-info) and one Dual Scanner (R-scanner), and a solo cut (R-solo) or a red reveal (R-reveal) counts across all of its stands.

**R-deal Dealing.** Shuffle all in-play wires (the blues plus the colored wires kept in R-setup-colored) face down and deal them one at a time, round-robin, over the stands in this order: the captain's first stand, the captain's second stand (if any), then each following seat clockwise, stand by stand. Every wire is dealt, so stand sizes differ by at most 1, and any extra wires land on the stands earliest in that order. Each stand is then sorted from the lowest sort key (left, slot 0) to the highest. A wire never changes position afterwards, even when cut.

*Example:* Standard with 2 players has 48 + 1 + 2 = 51 wires over 4 stands: the captain's stands get 13 each, the other player's first stand 13 and their second stand 12.

**R-setup-info Opening info tokens.** Before the first turn, starting with the captain and going clockwise, each player points one info token at a **blue** wire of their choice in their own hand. The token shows that wire's number. Yellow and red wires can't be chosen. This is one token per hand, not per stand. A player whose hand has no blue wire skips this step. When the last player has placed their token, play begins: the captain takes turn 1.

**Engine:** this is phase `setup` (with `turn = 0`), action `setupInfo { wire: {stand, slot} }`, always within the actor's own hand. Choosing a yellow or red wire is `NOT_BLUE`; a slot outside the hand is `BAD_REF`. After the last placement, `phase = 'play'`, `current = captain` and `turn = 1`.

## 3. Turns

**R-turn Taking turns.** Players act in clockwise order, starting with the captain. On your turn you must take exactly one action: a **dual cut** (R-dual), a **solo cut** (R-solo) or **reveal your reds** (R-reveal). Only the current player may act (except when answering a pending choice, R-pending). When the action is fully resolved, first check whether the team has won (R-end). If not, the turn passes to the next seat clockwise **that still holds at least one uncut wire**; players with empty hands are skipped. The turn counter goes up by 1 each time the turn passes. (If everyone else is empty, the same player goes again.)

### 3a. Dual cut

**R-dual Dual cut.** Pick a value you hold, point at **one uncut wire in a teammate's hand** and say "this is a 7" (or "this is yellow").
  - You may only name a value of a wire still uncut in your own hand: a blue number from 1 to `blueMax`, or `yellow`. You can never name `red`.
  - The target must be a teammate's wire (never your own) that is not yet cut.

If you are **right**, the target wire is cut and so is one of your own wires of that value (you choose which if you hold several; by default, the leftmost one, first stand first). Both lie face up in place for everyone to see.

If you are **wrong**:
  - target is **red**: the bomb explodes (the red wire ends up face up). The team loses.
  - target is blue or yellow: one mistake goes on the detonator (R-detonator), and an info token showing the target's **true** value is placed on it (a number, or `yellow`). Nothing is cut. You never reveal which of your own wires you meant.

**Engine:** action `dualCut { targets: [ref], value, own? }`. All targets must be on the same other seat. A value that is not a whole number 1..`blueMax` or `'yellow'` is `BAD_VALUE`. A value you don't hold uncut is `VALUE_NOT_IN_HAND`. An `own` wire that is off the table or of another value is `BAD_REF`, and an already cut one is `ALREADY_CUT`.

**R-yellow Yellow wires.** Yellow wires are cut exactly like blue ones, by naming `yellow`, which matches any yellow wire. A wrong guess on a yellow wire gets a `yellow` info token. A solo cut of yellow (R-solo) needs every remaining yellow wire to be in your hand.

**R-detonator Detonator limit.** The team survives **N − 1** mistakes. The mistake that brings the count to **N** explodes the bomb, and the team loses. With 2 players, the first mistake is survivable and the **second loses**. With 3 players the third mistake loses, and so on. Red is always an instant loss, regardless of the detonator.

### 3b. The Dual Scanner

**R-scanner Dual Scanner.** Every hand has one Dual Scanner, usable once per game, as part of a dual cut on your own turn. Name a value and point at **two different uncut wires in the same teammate's hand** (they may be on different stands of that hand). The scanner is used up whatever happens.
  - **Exactly one target matches:** that wire is cut, along with your own wire. This is a success even if the other target is red; nothing explodes.
  - **Both match:** your own wire is cut, and the teammate, without saying anything else, chooses which of the two targets is cut (R-pending). (The engine cuts your wire as soon as the double match is known; only the target waits for the choice.)
  - **Neither matches:** one mistake goes on the detonator. If that reaches the limit, the team loses. Otherwise:
    - **both targets red:** the bomb explodes;
    - **exactly one target red:** no explosion. The info token goes automatically on the other (non-red) target, showing its true value. Everyone can therefore deduce which one was red;
    - **neither red:** the teammate chooses which of the two targets gets the info token (R-pending). The token shows that wire's true value.

**Engine:** `dualCut` with 2 targets. Using it a second time is `SCANNER_USED`. `scannerUsed` is set on any use, success or failure. Two targets on different seats, or the same wire twice, is `BAD_TARGET`.

**R-pending Pending choices.** When the scanner needs the teammate to choose (both match, or neither matches and neither is red), the game waits for that teammate, even though it is not their turn. Until they choose, nothing else can happen: every other action, from anyone, is refused. Only the chooser may choose, and they pick one of the two scanned wires. Then the action finishes and the turn passes as usual (R-turn).

**Engine:** `pending = { kind: 'scannerCut' | 'scannerInfo', chooser, actor, options, value }`, answered by `choose { option: 0 | 1 }`. While a choice is pending, other actions get `PENDING_CHOICE`; a `choose` from anyone other than the chooser is `NOT_YOUR_TURN`; a `choose` with nothing pending is `NO_PENDING_CHOICE`. For `scannerInfo`, the mistake has already been counted when the choice opens.

### 3c. Solo cut

**R-solo Solo cut.** If **every** still-uncut wire of some value is in your own hand, and there are exactly **2 or 4** of them, you may cut them all at once without involving anyone. Your stands count together: two 9s on one stand and two on the other make a solo cut of four. Typical cases: you hold all four copies of a number; or two copies were already cut and you hold the last two; or you hold every remaining yellow wire.

**Engine:** action `soloCut { value }`. Otherwise refused with `SOLO_NOT_ALLOWED` (`BAD_VALUE` for a value that can never be named, `VALUE_NOT_IN_HAND` if you hold no uncut wire of it).

### 3d. Reveal your reds

**R-reveal Reveal your reds.** If you have at least one uncut wire and **every** uncut wire in your hand is red, you may reveal them all. They are turned face up and count as cut. Otherwise refused with `NOT_ALL_RED`.

## 4. End of the game

**R-end Winning and losing.** The team **wins** the moment every wire on every stand is cut (red wires count as cut once revealed). The team **loses** the moment a red wire is hit by a dual cut (R-dual, R-scanner) or the detonator reaches its limit (R-detonator). Either way the game is over. Every later action from anyone is refused with `GAME_OVER`.

**Engine:** `phase = 'over'`, `outcome = {result:'win'}` or `{result:'lose', reason:'red'|'detonator'}`, and an `end` log entry. The win check happens after the action is fully resolved, before the turn passes.

**R-validated Completed values.** When all four copies of a blue number are cut, that number is marked as *done* on the board. Yellow is marked done once every in-play yellow wire is cut (only in setups that have yellow). This is only a reminder: it never changes what is legal. **Engine:** `PlayerView.validated`.

## 5. Information and table talk

**R-visibility What you can see.** At any time you can see:
  - your whole hand, cut and uncut;
  - for every other player: the number of stands and wires, the position of every wire, which ones are cut, and the face of every **cut** wire;
  - every info token, every color marker (certain or possible), the detonator count and its limit;
  - who the captain is, whose turn it is, the turn number, each hand's scanner status and remaining wire count, and any pending choice;
  - the full action log;
  - the completed values (R-validated).

You can **never** see a teammate's uncut wires or the set-aside wires while the game is running.

**Engine:** `projectView(state, me)` returns a `PlayerView`. Other seats' uncut slots have `wire: null`. A view never contains the set-aside wires, `seed` or the RNG state. Two states that differ only in other players' hidden wires or the set-aside wires give identical views. A failed dual cut's log entry does not reveal which own wire the actor intended (`cutOwn` is present only on success).

**R-final Final reveal.** When the game is over, the view adds `final`: every seat's full stands and the set-aside wires. Before that, `final` is absent.

**R-talk Table talk.** Chat is free. The team can discuss tactics, remind each other of the rules or suggest using the Dual Scanner. By honor-system etiquette, players should **not** state or hint at the wires in their own hand (or broadcast their private deductions about it); the fun is deducing from the table. The software does not police this.

**R-ai AI teammate.** The AI decides only from its own `PlayerView`, via `decideAI(view, rand)`, never from the game state. Every intent it returns is legal for its seat. It returns `null` when it has nothing to do (not its turn and no choice addressed to it, or the game is over). It answers any pending choice addressed to it. It never chats.

## 6. Engine guarantees

**R-errors Error codes.** A refused action returns `{ok:false, code, error}` with a readable message, and the game carries on unchanged.

| Code | When |
|---|---|
| `GAME_OVER` | Any action after the game has ended. |
| `UNKNOWN_PLAYER` | The acting `player` is not a seat in this game. |
| `PENDING_CHOICE` | A non-`choose` action while a choice is pending. |
| `NO_PENDING_CHOICE` | `choose` with nothing pending. |
| `NOT_YOUR_TURN` | A turn action from someone other than the current player; a `choose` from someone other than the chooser. |
| `WRONG_PHASE` | `setupInfo` outside setup; a turn action during setup. |
| `BAD_REF` | A wire reference outside the table (unknown seat, stand or slot); an `own` wire of a different value than the one named; a `choose` option other than 0 or 1. |
| `ALREADY_CUT` | A target, or the chosen `own` wire, is already cut. |
| `NOT_BLUE` | The opening info token points at a yellow or red wire. |
| `BAD_TARGET` | Zero or more than two targets; a target in your own hand; two targets on different seats; the same wire twice. |
| `BAD_VALUE` | A named value that is not a whole number 1..`blueMax` or `'yellow'` (`'red'` included); a malformed action or unknown action type. |
| `VALUE_NOT_IN_HAND` | A dual or solo cut naming a value you hold no uncut wire of. |
| `SCANNER_USED` | Two targets after the Dual Scanner was already used. |
| `SOLO_NOT_ALLOWED` | Solo cut whose conditions (R-solo) are not met. |
| `NOT_ALL_RED` | Reveal while holding a non-red uncut wire. |

**R-precedence Order of checks.** `GAME_OVER` first, then `UNKNOWN_PLAYER`, then pending-choice checks (`PENDING_CHOICE` for anything but `choose`; for `choose`: `NO_PENDING_CHOICE`, then `NOT_YOUR_TURN` for a non-chooser), then phase and turn checks (`WRONG_PHASE`, `NOT_YOUR_TURN`), then argument checks. For a dual cut the argument checks run in this order: value (`BAD_VALUE`), number of targets (`BAD_TARGET`), target addresses (`BAD_REF`), target ownership and distinctness (`BAD_TARGET`), `ALREADY_CUT`, `SCANNER_USED`, `VALUE_NOT_IN_HAND`, then the `own` wire.

**R-legal Legal intents.** `legalIntents(state, player)` lists every legal intent for that player right now. Dual cuts are listed with a single target and without `own`, one per (held value, teammate's uncut wire) pair. Off-turn players get an empty list, unless they are the chooser of a pending choice, who gets exactly `choose 0` and `choose 1`. Every listed intent is accepted by `applyAction`.

**R-purity Purity.** `applyAction(state, action)` never modifies `state` or anything inside it.

**R-determinism Determinism.** `createGame` with the same options always builds the same game (same captain, same markers, same deal, same set-aside wires). The same actions applied to the same state always give the same result.

---

## Digital adaptations

Short Fuse borrows the core mechanics of an existing cooperative tabletop game. The text, names, presets and presentation here are our own. Our changes:

- **No equipment.** The tabletop game unlocks single-use equipment as values get cut. Short Fuse has none. The only special ability is each hand's once-per-game Dual Scanner (R-scanner).
- **Presets instead of scenarios.** The tabletop game is played through a sequence of scenario cards, each with its own setup and special rules. We offer four presets plus a custom picker (R-presets), and no special rules.
- **Unlimited info tokens.** The physical token supply is finite. Ours is not (R-info).
- **2-player focus.** The engine supports 2 to 5 players, but the current build seats exactly 2: each player has two stands, which form a single hand (R-stands).
- **Free chat.** The tabletop rules strictly limit communication. We allow free chat and rely on etiquette (R-talk).
- **Automatic bookkeeping.** The engine places info tokens, moves the detonator, marks completed values and answers "right or wrong" honestly and at once. When the tabletop rules leave a decision to the targeted teammate (which of two matching wires to cut, which wire gets the token), that teammate still decides (R-pending).
- **Completed yellow.** We also mark yellow as done once every in-play yellow is cut (R-validated).

## Rulings on open questions

| # | Situation | Our ruling |
|---|---|---|
| A1 | How many mistakes a team survives. | N − 1. With 2 players the second mistake loses (R-detonator). |
| A2 | The deal order and which stands get the extra wires. | Round-robin from the captain's first stand, clockwise (R-deal). |
| A3 | A player has no blue wire during the opening tokens. | They skip it (R-setup-info). |
| A4 | Whether the Dual Scanner's two targets may be on different stands of the same hand. | Yes: a hand's stands count as one (R-stands, R-scanner). |
| A5 | Dual Scanner, neither matches, both red. | The mistake is counted first: if it reaches the limit, the loss is by detonator; otherwise the bomb explodes (red). |
| A6 | Whether the scanner is spent when the cut fails. | Yes, on any use (R-scanner). |
| A7 | Which own wire is cut on a success when you hold several. | Your choice; by default the leftmost, first stand first (R-dual). |
| A8 | What a player does when every teammate's hand is empty. | Everything left is in their hand, so a solo cut or a reveal is always available; they keep taking turns (R-turn). |
| A9 | Whether the scanner can be used while the chooser is not the current player. | The teammate answers off-turn; the game waits for them (R-pending). |
