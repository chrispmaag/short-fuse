# Short Fuse — Rules

Short Fuse is a cooperative deduction game. The whole table is one team of bomb technicians. Every player holds a hand of numbered wires, hidden from teammates, sorted from lowest to highest. Together you must cut **every** wire on the table. Each cut pairs one of your wires with a matching wire in a teammate's hand, so you have to work out what your teammates are holding from the order of their stands, the info tokens on the table and the wires already cut. Name a wrong value and the detonator ticks closer. Point at a red wire and the bomb goes off.

This document is the single source of truth for the rules. Every rule has a stable ID (`R-xx`). Code comments, tests (`tests/rules/*.test.ts`, where every test name starts with its rule ID) and bug reports refer to these IDs. Never rename an ID. If a rule is retired, mark it *withdrawn* and keep the ID.

Below, **N** is the number of players, from 2 to 5. A table can be any mix of people (online) and AI teammates, and every rule here holds at every table size. "A teammate" means any other player; with 3 or more players, the teammate a cut is aimed at is called the *targeted teammate*. Paragraphs marked **Engine** are aimed at implementers. Everything else is written for players.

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

**R-players Players.** A game has 2 to 5 players, seated 0 to N − 1 in clockwise (turn) order. Any seat may be a person or an AI teammate (R-ai). **Engine:** `createGame` throws if `names` has fewer than 2 or more than 5 entries.

**R-presets Presets.** Instead of a book of scenarios, a game is set up from one of four presets (or a custom choice with the same fields):

| Preset | Blue wires | Red | Yellow | Equipment |
|---|---|---|---|---|
| Training | 1–6 only (24 wires) | none | none | no |
| Standard | all 48 | 1 (position known) | 2 (positions known) | yes |
| Tricky | all 48 | 1 of 2 possible | 2 of 3 possible | yes |
| Hard | all 48 | 2 (positions known) | 4 (positions known) | yes |

A setup is written as `blueMax` (blue numbers 1..blueMax are used, four copies each) plus, for red and for yellow, "`inPlay` of `drawn`", plus an `equipment` switch (R-equipment). A missing switch means no equipment; the custom picker has it on by default.

**R-setup-valid Valid setups.** A setup is valid when:
  - `blueMax` is a whole number from 1 to 12;
  - for each of red and yellow, `0 ≤ inPlay ≤ drawn ≤ 11`;
  - yellow `inPlay` is even (0, 2 or 4), so yellow wires can always be cut in pairs.

**Engine:** `validateSetup(cfg)` returns `null` for a valid setup and a readable message otherwise. `createGame` throws on an invalid setup. Every preset is valid.

**R-setup-colored Colored wires.** For each color, draw `drawn` different kinds at random and put a marker on the board for each one. If `inPlay = drawn`, the markers are *certain*. Otherwise they are *possible*: shuffle the drawn wires face down, keep `inPlay` of them and set the rest aside, unseen, out of the game. So in Tricky, the board shows two red sort keys, but only one of those two red wires is really in someone's hand.

**R-captain Captain.** One player is the captain. For the first game the captain is chosen at random (or by the host). In each new game ("play again") the role passes to the next seat clockwise. The captain places the first info token and takes the first turn.

**R-stands Stands and hands.** How many stands each player gets depends on the table size:
  - **2 players:** 2 stands for the captain, 2 for the other player;
  - **3 players:** 2 stands for the captain, 1 for each other player;
  - **4 and 5 players:** 1 stand for each player.

The table size also sets the detonator limit (R-detonator) and the number of equipment cards (R-equipment):

| N | Captain's stands | Each other player's stands | Stands in all | Mistakes survived (limit) | Equipment cards |
|---|---|---|---|---|---|
| 2 | 2 | 2 | 4 | 1 (2) | 2 |
| 3 | 2 | 1 | 4 | 2 (3) | 3 |
| 4 | 1 | 1 | 4 | 3 (4) | 4 |
| 5 | 1 | 1 | 5 | 4 (5) | 5 |

(Equipment cards only when the setup has equipment, and never more than the cards whose number is at most `blueMax`.)

All of a player's stands together make up their **hand**. A hand gets one opening info token (R-setup-info) and one Dual Scanner (R-scanner), and a solo cut (R-solo) or a red reveal (R-reveal) counts across all of its stands.

**R-deal Dealing.** Shuffle all in-play wires (the blues plus the colored wires kept in R-setup-colored) face down and deal them one at a time, round-robin, over the stands in this order: the captain's first stand, the captain's second stand (if any), then each following seat clockwise, stand by stand. Every wire is dealt, so stand sizes differ by at most 1, and any extra wires land on the stands earliest in that order. Each stand is then sorted from the lowest sort key (left, slot 0) to the highest. A wire never changes position afterwards, even when cut. The only exception is the Wire Swap card (R-eq-wireSwap), which moves wires between hands.

*Examples:* Standard with 2 players has 48 + 1 + 2 = 51 wires over 4 stands: the captain's stands get 13 each, the other player's first stand 13 and their second stand 12. With 3 players and seat 2 as captain, the same 51 wires go 13 and 13 to seat 2, then 13 to seat 0 and 12 to seat 1. With 5 players, 51 wires make stands of 11, 10, 10, 10, 10, starting from the captain.

**R-setup-info Opening info tokens.** Before the first turn, starting with the captain and going clockwise, each player points one info token at a **blue** wire of their choice in their own hand. The token shows that wire's number. Yellow and red wires can't be chosen. This is one token per hand, not per stand. A player whose hand has no blue wire skips this step. When the last player has placed their token, play begins: the captain takes turn 1.

**Engine:** this is phase `setup` (with `turn = 0`), action `setupInfo { wire: {stand, slot} }`, always within the actor's own hand. Choosing a yellow or red wire is `NOT_BLUE`; a slot outside the hand is `BAD_REF`. After the last placement, `phase = 'play'`, `current = captain` and `turn = 1`.

## 3. Turns

**R-turn Taking turns.** Players act in clockwise order, starting with the captain. On your turn you must take exactly one action: a **dual cut** (R-dual), a **solo cut** (R-solo) or **reveal your reds** (R-reveal), or give the turn away with the Hand Off card (R-eq-handOff). Only the current player may act, except when answering a pending choice (R-pending) or using an *anytime* equipment card (R-eq-timing), which never ends anyone's turn. When the action is fully resolved, first check whether the team has won (R-end). If not, the turn passes to the next seat clockwise **that still holds at least one uncut wire**; players with empty hands are skipped. The turn counter goes up by 1 each time the turn passes. (If everyone else is empty, the same player goes again.)

### 3a. Dual cut

**R-dual Dual cut.** Pick a value you hold, point at **one uncut wire in any teammate's hand** and say "this is a 7" (or "this is yellow"). With several teammates you may aim at any of them, whoever sits next to you or not.
  - You may only name a value of a wire still uncut in your own hand: a blue number from 1 to `blueMax`, or `yellow`. You can never name `red`.
  - The target must be a teammate's wire (never your own) that is not yet cut.

If you are **right**, the target wire is cut and so is one of your own wires of that value. If you hold several, **you pick which one to turn face up** (R-reveal-choice). Both lie face up in place for everyone to see.

If you are **wrong**:
  - target is **red**: the bomb explodes (the red wire ends up face up). The team loses.
  - target is blue or yellow: one mistake goes on the detonator (R-detonator), and an info token showing the target's **true** value is placed on it (a number, or `yellow`). Nothing is cut. You never reveal which of your own wires you meant.

An active Shock Absorber (R-eq-shockAbsorber) softens a miss; detector cards and the Either-Or Probe extend the dual cut (R-detectors).

**Engine:** action `dualCut { targets: [ref], value, own? }`. All targets must be on the same other seat. A value that is not a whole number 1..`blueMax` or `'yellow'` is `BAD_VALUE`. A value you don't hold uncut is `VALUE_NOT_IN_HAND`. `own` lets you name your revealed wire in advance (R-reveal-choice).

**R-reveal-choice Choosing which of your wires to reveal.** Which of your matching wires you turn face up is a hint to your teammates: its position tells them something about the wires around it. So on **every** successful dual cut (plain, with any detector, with the Either-Or Probe), once the matched value **M** is known (after the targeted teammate's choice, if a detector found several matches), look at your uncut wires of value M:
  - if you named one of them in advance, that one is cut;
  - otherwise, if you hold exactly one, it is cut automatically;
  - otherwise you choose, among them, which to reveal. The targeted teammate's wire is already face up while you decide.
When your wire is cut, the action is complete: then the win check and the turn pass (R-turn) happen. There is no "leftmost" default.

**Engine:** `own` that is one of your uncut wires of value M skips the prompt; an `own` of any other value is ignored. Otherwise, with 2 or more candidates, `pending = ownCut` with `chooser = actor =` the active seat, `options` = those wires in stand/slot order and `value = M`; `choose` cuts the chosen wire and fills `cutOwn` in the log entry.

**R-yellow Yellow wires.** Yellow wires are cut exactly like blue ones, by naming `yellow`, which matches any yellow wire. A wrong guess on a yellow wire gets a `yellow` info token. A solo cut of yellow (R-solo) needs every remaining yellow wire to be in your hand.

**R-detonator Detonator limit.** The team survives **N − 1** mistakes. The mistake that brings the count to **N** explodes the bomb, and the team loses. With 2 players, the first mistake is survivable and the **second loses**. With 3 players the third mistake loses, and so on. Red is always an instant loss, regardless of the detonator (unless a Shock Absorber is active). The Fuse Rewind card takes one mistake back off (R-eq-fuseRewind).

### 3b. The Dual Scanner

**R-scanner Dual Scanner.** Every hand has one Dual Scanner, usable once per game, as part of a dual cut on your own turn. Name a value and point at **two different uncut wires in the same teammate's hand** (they may be on different stands of that hand). The scanner is used up whatever happens.
  - **Exactly one target matches:** that wire is cut, along with one of your own wires of that value (R-reveal-choice). This is a success even if the other target is red; nothing explodes.
  - **Both match:** the targeted teammate, without saying anything else, chooses which of the two targets is cut (R-pending). Then one of your own wires is cut (R-reveal-choice).
  - **Neither matches:** one mistake goes on the detonator. If that reaches the limit, the team loses. Otherwise:
    - **both targets red:** the bomb explodes;
    - **exactly one target red:** no explosion. The info token goes automatically on the other (non-red) target, showing its true value. Everyone can therefore deduce which one was red;
    - **neither red:** the targeted teammate chooses which of the two targets gets the info token (R-pending). The token shows that wire's true value.

The Dual Scanner is the simplest *detector*; R-detectors gives the general rule that also covers the Triple Scanner, the Stand Sweep, the Either-Or Probe and the Shock Absorber.

**Engine:** `dualCut` with 2 targets (and `detector` omitted or `'scanner'`). Using it a second time is `SCANNER_USED`. `scannerUsed` is set on any use, success or failure. Two targets on different seats, or the same wire twice, is `BAD_TARGET`. The Recharge card (R-eq-recharge) can make a spent scanner usable again.

**R-pending Pending choices.** Sometimes the game needs a teammate to decide: which of several matching wires is cut, which of several missed wires gets the info token (R-detectors), or which wire they hand over in a Wire Swap (R-eq-wireSwap). The game then waits for that teammate, even though it is not their turn. The active player can also be the one deciding, when they pick which of their own wires to reveal (R-reveal-choice). Until they choose, nothing else can happen: every other action and every equipment card, from anyone, is refused. Only the chooser may choose, and they pick one of the offered wires. Then the action finishes. After a cut the turn passes as usual (R-turn); after a Wire Swap it does not.

**Engine:** `pending = { kind: 'scannerCut' | 'scannerInfo' | 'swapGive' | 'ownCut', chooser, actor, options, value, value2? }`, answered by `choose { option }`, where `option` indexes `options` (which may hold 2 or more wires). While a choice is pending, other actions get `PENDING_CHOICE`; a `choose` from anyone other than the chooser is `NOT_YOUR_TURN`; a `choose` with nothing pending is `NO_PENDING_CHOICE`; an option outside `options` is `BAD_REF`. For `scannerInfo`, the mistake (if any) has already been counted when the choice opens.

### 3c. Solo cut

**R-solo Solo cut.** If **every** still-uncut wire of some value is in your own hand, and there are exactly **2 or 4** of them, you may cut them all at once without involving anyone. Your stands count together: two 9s on one stand and two on the other make a solo cut of four. Typical cases: you hold all four copies of a number; or two copies were already cut and you hold the last two; or you hold every remaining yellow wire.

**Engine:** action `soloCut { value }`. Otherwise refused with `SOLO_NOT_ALLOWED` (`BAD_VALUE` for a value that can never be named, `VALUE_NOT_IN_HAND` if you hold no uncut wire of it).

### 3d. Reveal your reds

**R-reveal Reveal your reds.** If you have at least one uncut wire and **every** uncut wire in your hand is red, you may reveal them all. They are turned face up and count as cut. Otherwise refused with `NOT_ALL_RED`.

### 3e. Equipment

**R-equipment Equipment cards.** When the setup has equipment switched on, the board shows **N equipment cards** (one per player), drawn at random once the wires have been dealt, from the twelve cards below whose number is at most `blueMax`. If fewer cards qualify, all of them are on the board. Training has none. Cards belong to the whole team, not to a player. Each card can be used **once** per game, then it is spent.

| # | Card | When | Effect in short |
|---|---|---|---|
| 1 | Mismatch Tag | anytime | Tag two neighbouring wires of your own as *different* values. |
| 2 | Wire Swap | anytime | Trade one uncut wire, face down, with a teammate. |
| 3 | Triple Scanner | your turn | A dual cut aimed at 3 wires of one teammate (not yellow). |
| 4 | Marker Pen | anytime | Put an info token on one of your own uncut blue wires. |
| 5 | Stand Sweep | your turn | A dual cut aimed at a teammate's whole stand (not yellow). |
| 6 | Fuse Rewind | anytime | Take one mistake back off the detonator. |
| 7 | Recharge | anytime | Make one or two spent Dual Scanners usable again. |
| 8 | Team Ping | anytime | Ask a number; every stand answers yes or no. |
| 9 | Shock Absorber | start of your turn | This turn, a missed cut costs no mistake and red does not explode. |
| 10 | Either-Or Probe | your turn | Name two values in one dual cut. |
| 11 | Hand Off | your turn | Skip your action and choose who plays next. |
| 12 | Match Tag | anytime | Tag two neighbouring wires of your own as the *same* value. |

**Engine:** `GameState.equipment` lists `{id, value, used}` (empty or missing when there is no equipment); `PlayerView.equipment` adds `unlocked`. Card names and texts live in `EQUIPMENT`. Cards 3, 5 and 10 are used through `dualCut` (`detector: 'triple' | 'sweep'`, `value2`); every other card through `useEquipment { use: { id, … } }`.

**R-eq-unlock Unlocking.** A card can be used only once at least **two blue wires of its number** have been cut, by any means (dual cut, solo cut, either player's side). Yellow and red wires never unlock anything. **Engine:** `EQUIPMENT_LOCKED` before that; `EQUIPMENT_USED` once spent; `NO_SUCH_EQUIPMENT` for a card that is not on the board (or does not exist).

**R-eq-timing When cards can be used.** Never during setup, never while a choice is pending (`PENDING_CHOICE`), never after the game ends (`GAME_OVER`). Otherwise:
  - **anytime** cards (Mismatch Tag, Wire Swap, Marker Pen, Fuse Rewind, Recharge, Team Ping, Match Tag) may be used by **any** player, on or off their turn, several in a row. Using one never ends a turn: the current player is still to act.
  - **your-turn** cards (Triple Scanner, Stand Sweep, Either-Or Probe, Hand Off) and the **start-of-turn** Shock Absorber may only be used by the current player (`NOT_YOUR_TURN` otherwise).
  - Parameters that break a card's rule are refused with `BAD_EQUIPMENT_USE`. Cards played through a dual cut (Triple Scanner, Stand Sweep, Either-Or Probe) use the dual cut's codes instead: a wrong number or set of targets is `BAD_TARGET`, a cut target `ALREADY_CUT`, and yellow with a Triple Scanner or Stand Sweep, or a second value that is invalid or equal to the first, `BAD_VALUE`. Using a card during setup is `WRONG_PHASE`.

**R-eq-mismatchTag Mismatch Tag (1).** Point at two neighbouring wires on one of **your own** stands (slots `s` and `s + 1`) whose values differ. At most one of the two may already be cut. Two yellows count as the same value, and so do two reds. The tag stays on the table, visible to all (R-labels).

**R-eq-wireSwap Wire Swap (2).** Pick one of your uncut wires (any color) and any teammate who still has uncut wires. The teammate then picks one of their uncut wires (a pending choice, R-pending). The two wires trade places face down:
  - each incoming wire goes into the stand the outgoing wire left, sorted into place by sort key; next to equal sort keys it goes to the right of the last equal one;
  - the other wires on those stands slide to make room or close the gap, keeping their cut state; info tokens and tags travel with their wires;
  - info tokens and tags on the two traded wires are removed, and a tag whose two wires are no longer neighbours is removed;
  - everyone sees which positions moved, but nobody except the two players learns anything about the wires' values: the log records positions only.
It does not end anyone's turn. **Engine:** `useEquipment {id:'wireSwap', give, with}` sets `pending = swapGive` with `chooser = with` and `options` = every uncut wire in `with`'s hand; the log entry's `swap` holds `{given:{from,to}, received:{from,to}}`.

**R-eq-tripleScanner Triple Scanner (3).** On your turn, a dual cut naming a blue value (never yellow) and pointing at **exactly three** uncut wires of one teammate. It resolves like the Dual Scanner (R-detectors). **Engine:** `detector: 'triple'`.

**R-eq-markerPen Marker Pen (4).** Put an info token showing the true number on one of **your own uncut blue** wires.

**R-eq-standSweep Stand Sweep (5).** On your turn, a dual cut naming a blue value (never yellow) and pointing at **every uncut wire of one stand** of a teammate: no more, no fewer, and all on that one stand. It resolves like the Dual Scanner (R-detectors). **Engine:** `detector: 'sweep'`.

**R-eq-fuseRewind Fuse Rewind (6).** Take one mistake back off the detonator. Only when there is at least one.

**R-eq-recharge Recharge (7).** Choose one or two different players whose Dual Scanner is spent; each can use it again.

**R-eq-teamPing Team Ping (8).** Name a number from 1 to `blueMax`. For every stand on the table (yours included), everyone learns whether that stand still holds an **uncut blue** wire of that number. **Engine:** `answers[seat][stand]`, public in the log.

**R-eq-shockAbsorber Shock Absorber (9).** At the start of your turn, before your action. For the rest of this turn, if your dual cut misses: the detonator does not move, and a red wire does **not** explode: it simply stays hidden (no token on it). A missed non-red wire still gets its info token. The protection ends when the turn passes. It can't be switched on twice in one turn. **Engine:** sets `stabilized`; the dual cut log entry is marked `stabilized`.

**R-eq-eitherOrProbe Either-Or Probe (10).** On your turn, in a dual cut, name **two different values that you both hold** (yellow allowed): a target matches if it is either one. It combines with any detector (Dual Scanner, Triple Scanner, Stand Sweep), but then neither value may be yellow for the Triple Scanner or the Stand Sweep. **Engine:** `value2`.

**R-eq-handOff Hand Off (11).** On your turn, instead of an action: choose any **teammate** (never yourself, not necessarily your neighbour) who still has uncut wires. The turn passes to them (the turn counter goes up by 1) and play carries on clockwise from that player.

**R-eq-matchTag Match Tag (12).** Like the Mismatch Tag, but the two neighbouring wires must have the **same** value.

**R-labels Tags.** Match and Mismatch tags sit between two neighbouring wires of one stand and are public. A pair carries at most one tag. Tags move or disappear only through a Wire Swap. **Engine:** `labels: {kind: 'equal' | 'notEqual', player, stand, slot}` (the left wire of the pair).

**R-detectors Detectors.** A dual cut can use at most one *detector*, which lets it point at several wires of **one** teammate at once:

| Detector | Targets | Spends |
|---|---|---|
| Dual Scanner | exactly 2 | the player's own scanner |
| Triple Scanner | exactly 3 | the card |
| Stand Sweep | every uncut wire of one stand (at least 1) | the card |

Targets are always different, uncut and all in **one** teammate's hand: a detector can never mix seats. The Either-Or Probe may be added to any dual cut, with or without a detector. Everything used is spent whatever the result. A target **matches** when its value is the named value (or the probe's second value). Then:

| Matches | Shock Absorber | Result |
|---|---|---|
| exactly 1 | either | That wire is cut, together with one of your wires **of the matched value** (R-reveal-choice). |
| 2 or more | either | The targeted teammate chooses which matching wire is cut; then one of your wires of that wire's value is cut (R-reveal-choice). |
| 0, single target | off | Red: the bomb explodes. Otherwise one mistake (limit check) and an info token on it. |
| 0, several targets | off | One mistake; at the limit the team loses (detonator). Otherwise: all targets red → the bomb explodes; exactly one non-red target → it gets the info token; two or more → the targeted teammate chooses which non-red target gets it. |
| 0, any | on | No mistake, no explosion. Exactly one non-red target → it gets the info token; two or more → the targeted teammate chooses among the non-red ones; all red → nothing happens and the red wires stay hidden. |

**Engine:** `dualCut { targets, value, own?, detector?, value2? }`. With `detector` omitted, 1 target is a plain cut and 2 targets mean the Dual Scanner. Pending `scannerCut` offers the matching targets; `scannerInfo` offers the non-red targets. The log entry records `detector`, `value2`, `equipment` (the cards spent) and `stabilized`.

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
  - the equipment cards on the board, whether each is unlocked or spent, every tag, and whether a Shock Absorber is active;
  - the full action log;
  - the completed values (R-validated).

You can **never** see a teammate's uncut wires or the set-aside wires while the game is running.

**Engine:** `projectView(state, me)` returns a `PlayerView`. Other seats' uncut slots have `wire: null`. A view never contains the set-aside wires, `seed` or the RNG state. Two states that differ only in other players' hidden wires or the set-aside wires give identical views. A failed dual cut's log entry does not reveal which own wire the actor intended (`cutOwn` is present only on success). While a player is choosing which of their wires to reveal (`ownCut`), every other seat sees the pending choice with `options: []`: they only learn that the player is choosing, not where the candidates are. A Wire Swap reveals positions only: after it, the giver does not see the wire they gave away (it is now a teammate's uncut wire), and the log carries no colors or values for it.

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
| `NOT_YOUR_TURN` | A turn action from someone other than the current player; a `choose` from someone other than the chooser; a your-turn or start-of-turn card used by someone other than the current player. |
| `WRONG_PHASE` | `setupInfo` outside setup; a turn action or an equipment card during setup. |
| `BAD_REF` | A wire reference outside the table (unknown seat, stand or slot); a `choose` option that is not an index into `options`. |
| `ALREADY_CUT` | A target, or the chosen `own` wire, is already cut. |
| `NOT_BLUE` | The opening info token points at a yellow or red wire. |
| `BAD_TARGET` | A number of targets that does not fit the detector (1 plain, 2 scanner, 3 triple, a whole stand for a sweep); a target in your own hand; targets on different seats; the same wire twice. |
| `BAD_VALUE` | A named value that is not a whole number 1..`blueMax` or `'yellow'` (`'red'` included); yellow with a Triple Scanner or Stand Sweep; a probe value equal to the first; a malformed action or unknown action type. |
| `VALUE_NOT_IN_HAND` | A dual or solo cut naming a value you hold no uncut wire of. |
| `SCANNER_USED` | Two targets after the Dual Scanner was already used. |
| `SOLO_NOT_ALLOWED` | Solo cut whose conditions (R-solo) are not met. |
| `NOT_ALL_RED` | Reveal while holding a non-red uncut wire. |
| `NO_SUCH_EQUIPMENT` | A card that is not on the board (or does not exist). |
| `EQUIPMENT_LOCKED` | A card whose number does not yet have two blue wires cut. |
| `EQUIPMENT_USED` | A card already spent. |
| `BAD_EQUIPMENT_USE` | Card parameters that break that card's rule. |

**R-precedence Order of checks.** `GAME_OVER` first, then `UNKNOWN_PLAYER`, then pending-choice checks (`PENDING_CHOICE` for anything but `choose`; for `choose`: `NO_PENDING_CHOICE`, then `NOT_YOUR_TURN` for a non-chooser), then phase and turn checks (`WRONG_PHASE`, `NOT_YOUR_TURN`), then argument checks. For a dual cut the argument checks run in this order: value (`BAD_VALUE`), number of targets (`BAD_TARGET`), target addresses (`BAD_REF`), target ownership and distinctness (`BAD_TARGET`), `ALREADY_CUT`, `SCANNER_USED`, `VALUE_NOT_IN_HAND`, then the `own` wire.

**R-legal Legal intents.** `legalIntents(state, player)` lists every legal intent for that player right now. Dual cuts are listed with a single target and without `own`, one per (held value, teammate's uncut wire) pair. Off-turn players get no turn actions (at most anytime equipment uses), unless they are the chooser of a pending choice, who gets exactly one `choose` per option (for `ownCut` the chooser is the active player). Every listed intent is accepted by `applyAction`.

**R-purity Purity.** `applyAction(state, action)` never modifies `state` or anything inside it.

**R-determinism Determinism.** `createGame` with the same options always builds the same game (same captain, same markers, same deal, same set-aside wires, same equipment). The equipment is drawn after the deal, so switching equipment on or off does not change the deal. The same actions applied to the same state always give the same result.

---

## Digital adaptations

Short Fuse borrows the core mechanics of an existing cooperative tabletop game. The text, names, presets and presentation here are our own. Our changes:

- **Our own equipment set.** Short Fuse has its own twelve cards with their own names and texts (R-equipment). They are drawn only from numbers the setup actually uses (`blueMax`).
- **Presets instead of scenarios.** The tabletop game is played through a sequence of scenario cards, each with its own setup and special rules. We offer four presets plus a custom picker (R-presets), and no special rules.
- **Unlimited info tokens.** The physical token supply is finite. Ours is not (R-info).
- **AI seats and table size.** Any seat can be an AI teammate. Playing against the AI, you pick the table size (2–5) and the AI fills every other seat. Online, the host picks the table size, guests take the lowest open seat, and before a game the host can fill or empty open seats with AI or resize the table (never dropping a seated person). A game starts once every seat is filled.
- **Free chat.** The tabletop rules strictly limit communication. We allow free chat and rely on etiquette (R-talk).
- **Automatic bookkeeping.** The engine places info tokens, moves the detonator, marks completed values and answers "right or wrong" honestly and at once. When the tabletop rules leave a decision to the targeted teammate (which of two matching wires to cut, which wire gets the token), that teammate still decides (R-pending).
- **Completed yellow.** We also mark yellow as done once every in-play yellow is cut (R-validated).

## Rulings on open questions

| # | Situation | Our ruling |
|---|---|---|
| A1 | How many mistakes a team survives. | N − 1. With 2 players the second mistake loses, with 3 the third, and so on (R-detonator). |
| A2 | The deal order and which stands get the extra wires. | Round-robin from the captain's first stand, clockwise (R-deal). |
| A3 | A player has no blue wire during the opening tokens. | They skip it (R-setup-info). |
| A4 | Whether the Dual Scanner's two targets may be on different stands of the same hand. | Yes: a hand's stands count as one (R-stands, R-scanner). |
| A5 | Dual Scanner, neither matches, both red. | The mistake is counted first: if it reaches the limit, the loss is by detonator; otherwise the bomb explodes (red). |
| A6 | Whether the scanner is spent when the cut fails. | Yes, on any use (R-scanner). |
| A7 | Which own wire is cut on a success when you hold several. | Always your choice, made after the match is known; no default (R-reveal-choice). |
| A8 | What a player does when every teammate's hand is empty. | Everything left is in their hand, so a solo cut or a reveal is always available; they keep taking turns (R-turn). |
| A9 | Whether the scanner can be used while the chooser is not the current player. | The targeted teammate answers off-turn; the game waits for them (R-pending). |
| A10 | Hand Off to yourself. | Not allowed: it must go to a teammate with uncut wires (R-eq-handOff). |
| A11 | Shock Absorber against a red wire. | No explosion, no token, the wire stays hidden (R-eq-shockAbsorber). |
| A12 | Whose wires the tags may go on. | Only your own (R-eq-mismatchTag, R-eq-matchTag). |
| A13 | Either-Or Probe with a detector. | Allowed; yellow is still barred from the Triple Scanner and the Stand Sweep (R-eq-eitherOrProbe). |
| A14 | Where a swapped wire lands. | Sorted into the stand the outgoing wire left, to the right of equal sort keys (R-eq-wireSwap). |
| A15 | The detector's own cut when several wires match with two named values. | Your wire of the value of the wire the targeted teammate chose (R-detectors). |
| A16 | Hand Off and Wire Swap at larger tables. | Any other seat with uncut wires, adjacent or not; after a Hand Off, play continues clockwise from the chosen seat (R-eq-handOff, R-eq-wireSwap). |
