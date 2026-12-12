# تدفيع الثمن (Remix) — Technical Specification

**Version:** 3.4 (Verified Implementation — Grandmaster SuperBot AI & Observational Telemetry Flight Recorder)  
**Status:** Active & Implemented  
**Platform:** Full-Stack Node.js (Express + WebSocket `ws`) & React 19 SPA (Vite + Tailwind CSS v4)  
**Primary Entry Points:** [server.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/server.ts), [src/main.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/main.tsx), [src/App.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/App.tsx)

---

## 1. System Overview & Game Core

**تدفيع الثمن** (Remix) is an online, real-time, 4-player trick-taking partnership card game. Four players sit at a virtual table divided into two competing partnerships: **Team 1** and **Team 2**.

### 1.1 Team Structure & Partnerships
* **4 Players / Seats**: Two partnerships of 2 players each.
  * **Team 1** (`TeamA` internally): Player 1 (North) and Player 2 (South) sitting opposite each other.
  * **Team 2** (`TeamB` internally): Player 1 (East) and Player 2 (West) sitting opposite each other.
* **Elimination of Compass Concept in UI**: While the internal codebase and data types represent positions using cardinal seats (`North`, `South`, `East`, `West`), all user-facing seats, badges, action banners, speech bubbles, standings, and history logs strictly reference **Team 1** and **Team 2**.

### 1.2 Universal Bottom Seat Orientation (Dynamic Perspective)
* Regardless of which physical seat (`North`, `South`, `East`, or `West`) a human player claims, their client interface **dynamically rotates to place them at the bottom location** of the table arena (`src/components/VirtualTable.tsx` lines 345–356).
* **Top Location**: The user's partner (same team: South $\leftrightarrow$ North, West $\leftrightarrow$ East).
* **Left Location**: The opponent sitting to the user's left (`getPrevSeat(mySeat)`).
* **Right Location**: The opponent sitting to the user's right (`getNextSeat(mySeat)`).
* **Spectator / Pre-Seat Mode**: If an unseated user enters a waiting room, they see open seats clearly marked with **Team 1 • Sit Here** or **Team 2 • Sit Here** buttons. Once claimed, the table rotates to orient the user at the bottom.

---

## 2. Game Phases & Rules Engine

Play proceeds strictly in a **Counter-Clockwise** direction across all phases:
`North` $\rightarrow$ `West` $\rightarrow$ `South` $\rightarrow$ `East` $\rightarrow$ `North` ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L62-L73)).

### 2.1 Phase 1: The Deal
1. A standard 52-card deck (Ranks: 2–A, Suits: Spades ♠, Hearts ♥, Diamonds ♦, Clubs ♣) is shuffled using the Fisher-Yates algorithm ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L124-L132)).
2. 13 cards are dealt to each of the 4 players.
3. Hand cards are automatically sorted by suit (`Spades` > `Hearts` > `Clubs` > `Diamonds`, with trump placed first if active) and rank descending.
4. For round 1, dealer selection is randomized among the 4 seats. In subsequent rounds, the dealer button rotates counter-clockwise (`getNextSeat(dealer)`).
5. **Unwinnable Hand / Misdeal ("Kosh") Rule**:
   * Each dealt 13-card hand is validated to ensure it contains at least one **winning card** ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L508-L532)):
     * Any **Ace (`A`)**
     * Any **King (`K`)** with at least 1 other card of the same suit (suit length $\ge 2$)
     * Any **Queen (`Q`)** with at least 2 other cards of the same suit (suit length $\ge 3$)
     * Any **Jack (`J`)** with at least 3 other cards of the same suit (suit length $\ge 4$)
   * If any player's hand contains none of the above (has 0 winning cards):
     * The game immediately enters the `'misdeal'` phase.
     * The unwinnable player's 13-card hand is revealed face-up in the center arena for 10 seconds via [MisdealModal.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/MisdealModal.tsx).
     * An animated countdown bar indicates automatic re-dealing. The host or players can click **"Deal Now"** (`skip_misdeal`) to bypass the countdown.
     * When re-dealt, the deal advances **counter-clockwise** to the next dealer (`getNextSeat(dealer)`).

### 2.2 Phase 2: The Auction (Bidding)
1. **Turn Sequence**: Exactly 4 turns in counter-clockwise order, beginning with the player to the **immediate right of the dealer** (`getNextSeat(dealer)`). The dealer always bids 4th (last).
2. **Valid Bids**:
   * **Level**: 1 through 7 (representing 6 base tricks + level, e.g., Level 2 requires $6 + 2 = 8$ tricks).
   * **Contract Type**: `Suit` (Trump Suit) or `NT` (No Trump).
3. **Ascending Hierarchy**:
   Rank formula: $\text{Rank} = \text{Level} \times 2 + (\text{ContractType} == \text{'NT'} ? 1 : 0)$  
   `1 Suit < 1 NT < 2 Suit < 2 NT < 3 Suit < 3 NT < ... < 7 Suit < 7 NT`
4. **Dealer Privileges (4th Turn)**:
   The dealer possesses strategic privileges on their turn ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L206-L298)):
   * **Pass**: Accepts the highest bid from turns 1–3.
   * **When Highest Bid reached Dealer as Suit (e.g. `2 Suit`)**:
     * Dealer can **Match Suit** at the same level (`Match 2 Suit`, 8 tricks) with `isDealerPrivilegeMatch: true`.
     * Dealer can bid higher (`2 NT`, `3 Suit`, `3 NT`, etc.).
   * **When Highest Bid reached Dealer as No Trump (e.g. `2 NT`)**:
     * Dealer can take No Trump with the **same number or higher** (`Match 2 No Trump`, `Bid 3 No Trump`, etc.).
     * If the dealer wants to take it **Suit**, it must be **one or more higher** (e.g., `3 Suit` or above). Matching `2 Suit` against `2 NT` is strictly disallowed.
5. **Contract Determination**: The highest bidder becomes the **Declarer**. If all 4 players pass, the cards are reshuffled and re-dealt with the dealer rotating counter-clockwise.

### 2.3 Phase 3: Trump Declaration
* If a `Suit` contract was won, the Declarer chooses the trump suit: Spades (♠), Hearts (♥), Diamonds (♦), or Clubs (♣) via [SuitDeclarationModal.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/SuitDeclarationModal.tsx).
* If a `NT` contract was won, this phase is skipped automatically and trump is set to `'NT'`.

### 2.4 Phase 4: Trick Play
1. **Opening Lead** ([server.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/server.ts#L295) and [server.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/server.ts#L311)):
   * **In No Trump (`NT`) games**: The **Declarer leads first**.
   * **In Suit games**: The **player to the immediate right of the Declarer** (`getNextSeat(state.declarer)`) leads first.
   * *Subsequent tricks* are led by the winner of the previous trick.
2. **Following Suit (Mandatory Follow)**: Players must follow the suit led if they hold at least one card in that suit ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L228-L233)). In the UI ([VirtualTable.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/VirtualTable.tsx)), `currentLedSuit` is always derived from the authoritative server state (`gameState.currentTrick.length > 0 ? gameState.currentTrick[0].card.suit : null`) rather than the animation-buffered `displayTrick`, and trick review/sweep timers (`gatherTimerRef`, `finishTimerRef`, `celebrateTimerRef`) are stored in refs so winning the 4th card of a trick immediately allows the winner to lead any suit on the next trick.
3. **Trumping & Discarding**: If void in the led suit, a player may play any card (trump or discard).
4. **Trick Evaluation** ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L238-L284)):
   * In Suit games: If any trump cards are played, the highest trump card wins.
   * Otherwise: The highest card of the led suit wins.
   * In NT games: Trumping is disabled; highest card of the led suit wins.
5. Exactly 13 tricks are played per round.

#### 2.4.1 Continuous Swipe-to-Throw & Flight Animation Engine
* **Unconstrained Swipe Dragging**: Cards in hand follow finger/mouse drag upward without artificial limits (up to -650px), enabling the card to follow the pointer directly into the center table felt.
* **Commit on Release**: If released while swiped up toward or inside the playing area ($\Delta Y \le -40\text{px}$ or upward flick), the throw is committed.
* **Continuous Release Trajectory**: The card does not snap back or pop into the center. Instead, an active flying overlay card initiates directly from the card's exact release screen coordinates and continues smoothly along its momentum vector until it lands on the bottom trick slot on the table.
* **Pull-Back to Cancel**: If the player changes their mind while dragging and pulls the card back down towards their hand spread ($\Delta Y > -40\text{px}$), the throw is cancelled upon release and the card springs smoothly back into its hand slot.
* **Desktop & Touch Parity**: Both mobile touch swipe-and-release and desktop mouse click-and-drag are supported, alongside instant 1-click/1-tap play.
* **Procedural Audio Synthesis**: Native browser `AudioContext` synthesizes a realistic card friction slide and felt snap click upon landing.

### 2.5 Phase 5: Scoring Engine
Scoring is calculated per round based on tricks won above the base threshold of 6 tricks ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L289-L394)). Let $L = \text{Bid Level}$, required tricks $= 6 + L$:

#### A. Suit Contracts
* **Bid Made** ($\text{Tricks} \ge 6 + L$):
  * Declarer Team: $+1$ point per trick won over 6 ($\text{Tricks} - 6$).
  * Defending Team: $0$ points.
* **Bid Set / Failed** ($\text{Tricks} < 6 + L$):
  * Declarer Team: Penalty of $-L$ points.
  * Defending Team: $+1$ point per trick won over 6 ($\max(0, \text{Defending Tricks} - 6)$).

#### B. No Trump (NT) Contracts (Doubled)
* **Bid Made** ($\text{Tricks} \ge 6 + L$):
  * Declarer Team: Base contract points $(L \times 2) + 1$ point for each overtrick over $(6 + L)$.
  * Defending Team: $0$ points.
* **Bid Set / Failed** ($\text{Tricks} < 6 + L$):
  * Declarer Team: Penalty of $-(L \times 2)$ points.
  * Defending Team: Points for tricks over 6: first $L$ tricks are worth 2 points each; further tricks are worth 1 point each.

#### C. Salpand (سالابند) — 13-Trick Grand Slam
When a partnership captures all **13 tricks** in a single round, it is called a **Salpand** (سالابند / Salpand / Slpand):
* **Salpand Award**: Capturing all 13 tricks is counted at **+11 points** for the capturing partnership.
* **Suit Contracts**: In Suit contracts, winning 13 tricks normally awards $13 - 6 = 7$ points; under the Salpand rule, the team is awarded **+11 points**.
* **No Trump (NT) Contracts**:
  * If the capturing team achieves 13 tricks in No Trump, they are awarded **+11 points**.
  * **Capping Rule**: If the standard No Trump formula $((L \times 2) + \text{overtricks})$ exceeds 11 points (e.g. 5 NT: $10 + 2 = 12$ pts; 6 NT: $12 + 1 = 13$ pts; 7 NT: $14 + 0 = 14$ pts), it is strictly **counted as 11 points as well**.
* **Defensive Salpand**: If the defending partnership captures all 13 tricks (holding declarer to 0 tricks), the defenders achieve a **Defensive Salpand** and receive **+11 points**, while the declaring partnership receives their standard contract set penalty ($-L$ in Suit, $-(L \times 2)$ in NT).
* **Match Victory Impact**: Because match victory requires reaching $\ge +10$ points (`checkMatchEnd()`), an 11-point Salpand instantly wins the match for any partnership with $\ge 0$ points prior to the round.
* **Visual & Audio Celebration**: Triggering a Salpand launches a full-screen celebration modal ([`SalpandCelebrationModal.tsx`](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/SalpandCelebrationModal.tsx)) with rotating golden sunburst rays, pulsating crown badge, dual-corner canvas-confetti bursts, and a procedural Web Audio royal brass & chime fanfare (`playSalpandFanfareSound()`).

### 2.6 Victory and Elimination Conditions
Evaluated by `checkMatchEnd()` ([gameLogic.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/gameLogic.ts#L400-L449)):
* **Victory Condition**: First team to achieve **+10 Match Points**.
* **Elimination Condition**: Any team falling to **-10 Match Points** is eliminated.
* **Priority Rule**: If both conditions are triggered in the same round, reaching $+10$ (Victory) takes precedence over dropping to $-10$ (Elimination). If both teams reach $+10$, higher score wins.

---

## 3. Visual Layout, Table Style & Card Engine Specifications

### 3.1 Casino Table Architecture & UI Layout
* **Mahogany Wood Rail**: Styled via `.table-wood-rail` CSS class with golden brass bevel trim (`.table-brass-bevel`) and depth lighting.
* **Casino Emerald Felt Surface**: Radial gradient felt texture (`.table-felt-radial`) with subtle dashed inner perimeter stitch line (`.table-felt-stitch`).
* **Clean Uncluttered Arena**: Redundant card stacks and counters for opponents have been completely removed from the felt to preserve focus on active card play.
* **Player Seat Indicators**:
  * **Auction Bids**: During bidding, every seat displays their active bid or a `Passed` badge directly above/below their avatar.
  * **Winning Contract Badge**: The Declarer is clearly marked with a golden crown badge (`👑 Winning Bid: <level><suit>`) throughout the playing phase.
* **Zero-Scroll Viewport**: The table layout fits within `100dvh` (`max-h-[100dvh] overflow-hidden`) with proportional card scaling and responsive containers for both mobile portrait and widescreen landscape modes.

### 3.2 Card Engine & Touch Interaction Specifications
* **Classic 2-Color Deck**:
  * Hearts (♥) & Diamonds (♦): Vibrant Red (`#c02626`).
  * Spades (♠) & Clubs (♣): Deep Black/Charcoal (`#0f172a`).
* **Geometric Pip Layouts**: Number cards (2 through 10) use authentic multi-pip vector SVG coordinates matching standard casino playing cards ([CardView.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/CardView.tsx)). Ace of Spades includes an ornate vector filigree centerpiece.
* **Royal Court Art for Court Cards (J, Q, K)**: Custom double-headed SVG illustrations with crowns, sceptres, armor, and heraldic patterns ([RoyalCourtArt.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/RoyalCourtArt.tsx)).
* **Corner Indices**: Bold serif typography stacked directly above the suit symbol in the top-left corner and bottom-right corner (inverted).
* **Single-Tap / 1-Click Card Play**: Zero double-tap confirmation required on touch devices. Tapping or clicking any legal playable card plays it immediately.
* **Swipe-Up "Throw" Gesture**: On touchscreens, players can flick or swipe cards upward to throw them onto the felt:
  * Upward movement tracks touch displacement dynamically (`translate3d`) with subtle tilt and elevated drop shadow.
  * Passing the throw threshold (drag $> 30\text{px}$ up, or flick with velocity $< -0.2\text{px/ms}$) displays an animated `Throw ↑` badge and plays the card upon release.
  * Horizontal scrolling/panning gestures across the hand are isolated and protected (`touch-action: pan-x`).

### 3.3 Configurable Animation Timing
Located in [src/logic/animationConfig.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/animationConfig.ts):

```typescript
export const ANIMATION_CONFIG = {
  CARD_PLAY_DURATION_MS: 400,          // Flight transition duration when card is played
  TRICK_REVIEW_DELAY_MS: 750,          // Pause duration after 4th card lands for review
  TRICK_COLLECT_DURATION_MS: 550,      // Sweep duration when trick cards fly to winner
  WINNER_CELEBRATION_DURATION_MS: 1000,// Winner seat highlight duration
  CARD_FLIGHT_EASING: 'cubic-bezier(0.22, 1, 0.36, 1)',
  TRICK_SWEEP_EASING: 'cubic-bezier(0.4, 0, 0.2, 1)',
} as const;

export const SERVER_TRICK_RESOLVE_DELAY_MS =
  ANIMATION_CONFIG.CARD_PLAY_DURATION_MS +
  ANIMATION_CONFIG.TRICK_REVIEW_DELAY_MS +
  ANIMATION_CONFIG.TRICK_COLLECT_DURATION_MS +
  150; // Total server delay = 1850ms
```

---

## 4. Artificial Intelligence & Simulation Engines

The application includes a multi-tiered, grandmaster-level AI subsystem running server-side in Node.js:

### 4.1 Monte Carlo Simulation Lab
* **Engine**: Headless simulation runner ([simulator.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/simulator.ts)) invoked via REST API `POST /api/simulate` or command line `scripts/train.ts`.
* **Comparison**: Super Bot vs Heuristic Casual Bot across batch matches.
* **Output**: Match win rates, trick averages, contract success percentages, and duration.
* **Brain Training**: When `saveToBrain: true`, simulation results update empirical EV and HCP thresholds in [src/data/learnedPolicy.json](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/data/learnedPolicy.json) via `trainPolicyFromSimulation()`.

### 4.2 AI Strategy Optimizer (Google Gemini API)
* **Engine**: Server-side proxy calling Google Gemini API (`@google/genai`).
* **Active Models**: Calls `gemini-3.1-flash-lite` in [server.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/server.ts#L996) and falls back across `['gemini-3.1-flash-lite', 'gemini-3.8-flash']` in [scripts/ai_optimize_superbot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/scripts/ai_optimize_superbot.ts#L122).
* **Workflow**:
  1. Simulates batch games (e.g. 500–2,500 games) to record empirical telemetry.
  2. Submits match telemetry alongside the current `BotPolicyData` to Gemini.
  3. Gemini provides qualitative strategic diagnosis and outputs optimized JSON policy weights.
  4. Automatically saves updated policy weights to `src/data/learnedPolicy.json`.

### 4.3 SuperBot Grandmaster Intelligence Architecture (`src/logic/superBot.ts`)
The SuperBot engine combines Bayesian probabilistic inference, contract bridge defensive conventions, and exact combinatorial endgame search:

1. **Bayesian Card Counting & Hand Reconstruction ([superBot.ts#L60-L245](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts#L60-L245))**:
   - Maintains a dynamic probability matrix for all 52 cards across all three hidden hands.
   - Updates prior weights based on auction context: 1NT openers are conditioned on $15\text{–}17\text{ HCP}$ and balanced distribution; passers are capped at $\le 9\text{ HCP}$.
   - Dynamically tracks revokes and shown voids: when a player fails to follow suit, their probability for that suit drops to $0.0$, and probability mass is reallocated to non-void seats.
   - Computes exact master card win expectations (`getMasterProbability`) and remaining opponent trumps dynamically during play.

2. **Partnership Signaling & Communication System ([superBot.ts#L248-L380](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts#L248-L380))**:
   - **Attitude Signals**: When partner leads an honor ($A$ or $K$), following with a high spot ($\ge 7$) encourages continuation, while a low spot ($\le 5$) discourages, strictly preserving winning honors.
   - **Count Signals (Echo)**: High-Low play on spot cards indicates an even number of cards in that suit; Low-High indicates an odd number of cards.
   - **Suit-Preference Discards (Lavinthal)**: When void in the led suit, discarding a high spot card indicates preference for the higher-ranking outside suit; a low card indicates preference for the lower-ranking suit.
   - **Signaling Loop**: On subsequent leads, the bot analyzes trick history to detect partner's signals and prioritizes leading partner's encouraged suit.

3. **Grandmaster Opening Leads & Second Hand Defense ([superBot.ts#L980-L1130](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts#L980-L1130))**:
   - **Against No Trump (NT)**: Applies the **"Rule of 11"** and 4th-highest leads from longest/strongest suit, plus interior sequences ($10$ from $A\text{-}10\text{-}9$, $J$ from $K\text{-}J\text{-}10$, $Q$ from $A\text{-}Q\text{-}J$).
   - **Against Suit Contracts**: Leads top of touching honors ($K$ from $A\text{-}K$, $Q$ from $Q\text{-}J$), or singletons when holding side trumps to obtain an immediate ruff.
   - **Tenace Protection**: Strictly prevents leading away from unsupported honors into declarer's tenaces.
   - **Second Hand Low**: Second hand ducks low on spot card leads to protect honors behind declarer, and covers an honor with an honor when opponents lead $Q$, $J$, or $10$.
   - **Overruff Prevention**: 4th hand and 3rd hand strictly discard off-suit losers and never overruff partner's winning tricks ($A$, $K$, $Q$).

4. **Micro-DDS Alpha-Beta Endgame Solver ([superBot.ts#L318-L435](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts#L318-L435))**:
   - Automatically engages in the deep endgame (**Tricks 10–13**, hand size $\le 4$).
   - Evaluates all legal lines using an exact minimax alpha-beta search algorithm optimizing partnership tricks ($T_A - T_B$).
   - Includes a backtracking CSP deal sampler strictly obeying player voids, and a trump-preservation tie-breaker.
   - Execution latency: **$0.352\text{ms}$** per deal solve.

5. **Empirical Bidding Matrix Wiring ([superBot.ts#L860-L930](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts#L860-L930))**:
   - Directly wired to `policy.biddingMatrix` in [src/data/learnedPolicy.json](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/data/learnedPolicy.json).
   - Accurately models the asymmetric doubled penalty structure of failing No Trump contracts.

### 4.4 Duplicate Match Benchmarking Engine (`scripts/benchmark_duplicate_match.ts`)
* **Methodology**: Eliminates card deal luck by playing each deal twice with swapped partnerships (North-South as SuperBot vs East-West as CasualBot, then North-South as CasualBot vs East-West as SuperBot).
* **Empirical Results**: SuperBot achieves a **$67.4\%$ duplicate board win rate**, **$+40$ net points differential**, and **$+1.36$ more tricks per hand** with the identical cards.

---

## 5. WebRTC Mesh Voice Chat Subsystem

A full-mesh peer-to-peer voice chat system integrated into the table interface ([useVoiceChat.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/lib/useVoiceChat.ts)):
* **Signaling**: Relayed through the primary WebSocket server via `voice_*` messages.
* **P2P Audio**: WebRTC `RTCPeerConnection` established between all seated peers using public Google STUN servers (`stun.l.google.com:19302`).
* **Voice Activity Detection (VAD)**: Real-time RMS audio analysis via Web Audio API `AudioContext` and `AnalyserNode` (`SPEAKING_RMS_THRESHOLD = 0.02`).
* **Controls**: Live mute, deafen, speaking indicators, and automatic cleanup on disconnect.

---

## 6. Authentication & Session Management

* **Google Identity Services (GIS)**: Loaded via `https://accounts.google.com/gsi/client` in [index.html](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/index.html).
* **Client Token Handling**: Initialized using `VITE_GOOGLE_CLIENT_ID`. JWT credentials are decoded client-side into player profile attributes ([GoogleAuthScreen.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/GoogleAuthScreen.tsx#L23-L39)).
* **Guest Fallback**: If no Client ID is provided or Google services are unavailable, a fallback modal enables manual display name entry with auto-generated avatars.
* **Per-Tab Isolation**: [session.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/lib/session.ts) maintains a unique `sessionStorage` token per browser tab, ensuring two tabs under the same Google account receive distinct in-game player IDs.

---

## 7. REST & WebSocket API Specification

### 7.1 REST HTTP Endpoints
| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| `GET` | `/api/health` | — | `{ status, time }` | Server health check |
| `GET` | `/api/rooms` | — | `RoomSummary[]` | Directory of active tables |
| `POST` | `/api/rooms` | `{ name, hostId, user }` | `Room` | Creates a new table instance |
| `DELETE` | `/api/rooms/:roomId` | — | `{ success, roomId }` | Deletes a table |
| `POST` | `/api/simulate` | `{ totalMatches, teamAStrategy, teamBStrategy, saveToBrain }` | `SimulationResult & { policy }` | Runs headless match simulation |
| `GET` | `/api/bot-brain` | — | `BotPolicyData` | Returns active bot policy |
| `POST` | `/api/bot-brain/reset` | — | `BotPolicyData` | Resets bot policy to factory weights |
| `POST` | `/api/ai-optimize` | `{ totalMatches }` | `{ baseline, analysis, adjustments, policy }` | Runs AI Gemini optimization |

### 7.2 Client-to-Server WebSocket Messages (`ClientMessage`)
| Type | Payload Properties | Description |
|---|---|---|
| `join_room` | `roomId: string, user: UserProfile` | Connects socket to room instance |
| `leave_room` | `roomId: string, user: UserProfile` | Vacates room and returns to lobby |
| `claim_seat` | `roomId: string, seat: Seat, user: UserProfile` | Claims an open seat on Team 1 or Team 2 |
| `leave_seat` | `roomId: string, seat: Seat` | Leaves seat while in waiting phase |
| `fill_bots` | `roomId: string` | Auto-seats user if unseated and fills open seats with AI bots |
| `set_bot_difficulty` | `roomId: string, difficulty: 'casual' \| 'super'` | Toggles bot intelligence engine |
| `make_bid` | `roomId: string, bid: Bid` | Submits a bid or pass during the Auction |
| `declare_trump` | `roomId: string, suit: Suit` | Submits trump suit selection |
| `play_card` | `roomId: string, seat: Seat, card: Card` | Plays a card to the active trick |
| `next_round` | `roomId: string` | Starts next round from round summary |
| `restart_match` | `roomId: string` | Resets match scores to 0-0 |
| `skip_misdeal` | `roomId: string` | Bypasses 10s countdown to immediately re-deal on misdeal |
| `delete_room` | `roomId: string` | Closes and deletes the table |
| `throw_object` | `roomId: string, fromSeat: Seat, toSeat: Seat, objectType: ThrowableObjectType` | Throws an interactive item at another seated player or bot |
| `voice_join` | `roomId: string, peerId: string, user: UserProfile, seat?: Seat \| null` | Joins table WebRTC voice room |
| `voice_leave` | `roomId: string, peerId: string` | Disconnects from voice room |
| `voice_signal` | `roomId: string, toPeerId: string, fromPeerId: string, signal: any` | Relays WebRTC SDP offer/answer/ICE |
| `voice_status` | `roomId: string, peerId: string, isMuted: boolean, isDeafened: boolean` | Broadcasts mute/deafen status |
| `voice_speaking` | `roomId: string, peerId: string, isSpeaking: boolean` | Broadcasts voice activity state |

### 7.3 Server-to-Client WebSocket Messages (`ServerMessage`)
| Type | Payload Properties | Description |
|---|---|---|
| `room_list` | `rooms: Array<{ id, name, playersCount, status }>` | Broadcasts active tables to lobby |
| `room_state` | `room: Room` | Full synchronized room and game state |
| `room_deleted` | `roomId: string` | Notifies clients that the table was deleted |
| `object_thrown` | `throwEvent: ThrownObjectEvent` | Broadcasts an animated projectile flight between table seats |
| `voice_peers_list`| `roomId: string, peers: VoicePeer[]` | Initial peer list sent to joining voice client |
| `voice_peer_joined`| `roomId: string, peer: VoicePeer` | Announces a new peer joining voice |
| `voice_peer_left` | `roomId: string, peerId: string` | Announces a peer disconnecting from voice |
| `voice_signal` | `roomId: string, fromPeerId: string, toPeerId: string, signal: any` | Relayed WebRTC signaling message |
| `voice_peer_status`| `roomId: string, peerId: string, isMuted: boolean, isDeafened: boolean` | Peer mute/deafen state change |
| `voice_peer_speaking`| `roomId: string, peerId: string, isSpeaking: boolean` | Peer voice activity state change |
| `error` | `message: string` | Validation or action error notice |

---

## 8. Interactive Throwable Objects System

Players at the table can express banter, celebration, or frustration by throwing interactive animated objects at other players (humans or bots) in real-time.

### 8.1 Custom Vector Artwork (`src/components/ThrowableArts.tsx`) & Impact Choreography
1. **Worn Leather Boot (`shoe`)**: Custom multi-layered SVG boot with stitched toe cap, rugged cleated sole, brass eyelets, and flapping shoelaces. Tumbles $900^\circ$ end-over-end with a separated ground shadow and dust wake trail. On impact, triggers a spiky comic starburst (`ComicImpactBurstArt`), stamps a muddy sole tread (`BootPrintArt`) onto the target's avatar, orbits dazed golden stars, and ricochet-bounces off along a secondary gravity arc.
2. **Foaming Beer Bottle (`beer`)**: Custom emerald-green glass bottle SVG with golden liquid glow, gold neck foil, star crest label, and overflowing foam head. Spins $540^\circ$ in an arc trailing golden fizz droplets and white foam bubbles. On impact, tilts and pops a 14-particle gravity fountain of golden beer droplets and white foam blobs that splash and drip down over the target's seat pod.
3. **Royal Gold Medal (`medal`)**: Custom 3D bevelled gold medallion SVG with crimson-and-navy V-neck ribbon and embossed star crest. Swings along a high arc leaving 4-point golden star glints. On impact, settles onto the target's avatar with a `linear()` bounce/spring drop (`.medal-award-spring`), rotating golden god-rays (`SunburstRaysArt`), and 16 fluttering multi-colored confetti ribbons.

### 8.2 UI, 3D Ground Shadow & Targeting
* **Dock Placement**: Docked on the **right side of the player console** (in the compact header row of the bottom hand footer), showcasing the custom SVG icons with hover tilt/scale transitions.
* **Separated Table-Felt Ground Shadow**: During flight, a soft blurred elliptical shadow travels along the linear table surface path between thrower and target, shrinking as the projectile arcs higher in Z-space and converging beneath it at impact.
* **Direct Targeting Flow**: Tapping an item enters **Targeting Mode**, causing all eligible target player avatar pods to pulse with glowing crosshairs. Clicking any player's pod dispatches the throw.
* **Hit Reactions**: Both bot and human avatars perform a physical spring recoil shake (`.avatar-recoiling` powered by CSS `linear()` spring easing with `cubic-bezier` fallback) with unique comic speech bubbles.
* **Audio Synthesis**: Native browser `AudioContext` synthesizer provides dynamic whoosh sounds and custom impact sound effects without external audio files.
* **Rate-Limiting**: 1.5–2.5 second cooldown per seat enforced client-side and server-side.

### 8.3 Multi-Device Dynamic Perspective Projection
Because Royal Whist dynamically rotates the virtual table on each player's screen so their own seat is always oriented at the bottom (`bottomSeat`), the physical screen coordinates of any seat vary across connected devices:
* **Local Player Origin**: When the local player throws an item, the projectile launches from the throw dock on the right of their bottom console (`[data-throw-dock]`).
* **Remote Player Origin**: On other clients, the throw originates from that specific player's avatar pod as rendered in that client's view (`[data-throw-seat="${fromSeat}"]`).
* **Target Receiver Destination**: On every client, the projectile travels towards and impacts the target's avatar pod (`[data-throw-seat="${toSeat}"]`), landing on the bottom player footer on the recipient's own screen and on their table pod on all other spectators' screens.
* **Rotated Fallback Matrix**: If DOM elements have not yet mounted or are between phase transitions, screen geometry calculates positions using `getSeatVisualPos(seat, mySeat)` (`bottom`, `top`, `left`, `right`) based on each client's `mySeat` perspective.

---

## 9. Game Audio & Sound / Click Disable Setting Architecture

All procedural synthesized audio (card slide/snap clicks, projectile flight whooshes, item hit impacts, medal chimes, and interactive tactile UI clicks) is managed centrally in [src/lib/throwSounds.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/lib/throwSounds.ts).

### 9.1 Unified Sound State & Storage
* **Local Storage Persistence**: Key `royal_whist_sound_enabled` stores `'true'` or `'false'`. If unset, it defaults to enabled (`true`).
* **Instant Reactivity**: `subscribeSoundEnabled(listener)` ensures changes are immediately dispatched across all active views without page reloads.
* **Component Hook**: `useSoundSetting()` exports `[soundEnabled, toggleSoundSetting, setSoundEnabled]`.

### 9.2 Complete Silence Guard
* `isSoundEnabled()` guards all synthesized sound triggers:
  * `playClickSound()` — tactile feedback for card drags, item selections, and button clicks.
  * `playCardSnapSound()` — card slide and felt snap landing sound.
  * `playThrowSound()` — projectile parabolic whoosh.
  * `playHitSound(type)` — shoe thud, bottle splash, and gold medal chime.
* When sound is disabled, all audio synthesizer functions early-return cleanly, creating zero audio nodes and zero Web Audio overhead.

### 9.3 UI Access Points
1. **Lobby Header Bar**: Quick toggle button next to *How to Play* displaying `<Volume2 />` (Sound On) or `<VolumeX />` (Muted).
2. **Virtual Table Header Bar**: Direct 1-click mute/unmute button next to the *Standings* button.
3. **Table Options Dropdown**: Integrated *Sound & Clicks* switch row with live On / Muted pill button.

---

## 10. In-Game Table HUD Architecture (Last Trick Cross & Live Contract/Tricks Panel)

### 10.1 Last Trick Cross (Top-Right Playing Area)
* **Component**: [src/components/LastTrickCross.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/LastTrickCross.tsx)
* **Location**: Top-right corner of the inner casino felt (`portrait-felt`), `absolute top-1.5 right-1.5 sm:top-2.5 sm:right-3 z-20`.
* **Arrangement**: A 4-card cross representing the 4 player seats dynamically mapped from each client's viewpoint (`getSeatVisualPos(seat, mySeat)`):
  * **Top**: Partner
  * **Bottom**: Local Player (You)
  * **Left**: Left Opponent
  * **Right**: Right Opponent
* **Winner Highlighting**: The trick's winning card is decorated with an amber border, ring glow, and golden crown icon (`👑`), with a footer badge displaying `★ {winnerName} won`.
* **Interactive Inspection**: Clicking/tapping toggles an expanded review popover showing trick number, winning card details, and led suit.

### 10.2 Live Contract & Team Trick Tracker (Bottom-Left Playing Area)
* **Component**: [src/components/ContractHud.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/ContractHud.tsx)
* **Location**: Bottom-left corner of the inner casino felt (`portrait-felt`), `absolute bottom-1.5 left-1.5 sm:bottom-2.5 sm:left-3 z-20`.
* **Contract Display**:
  * Large, high-visibility bid level number (font size `text-2xl sm:text-3xl font-black text-amber-300`).
  * Big suit icon (`♠`, `♥`, `♦`, `♣`) with suit name, or bold `NT` pill with `No Trump`.
  * Contract Goal indicator ($6 + \text{level}$ tricks needed).
* **Live Team Trick Counts**:
  * Real-time trick counter for **Team 1** (`teamTricksWon.TeamA`) styled in emerald.
  * Real-time trick counter for **Team 2** (`teamTricksWon.TeamB`) styled in blue.
  * Contextual `You` chip highlighting the local player's team and needed trick countdown.

---

## 11. High-Clarity Card Rendering & Dynamic Suit Accordion Engine

### 11.1 High-Clarity Card Faces (`src/components/CardView.tsx`)
* **Giant Top-Left Rank & Vector Suit Indices**: Extra-large bold rank typography (`24px–36px font-black` on hand cards, `23px–31px` on trick cards, with tight tracking on `'10'`) paired with a crisp inline vector SVG suit icon (`16px–25px`) directly beneath it inside a dedicated left-edge index column (`19px` wide on mobile, `27px–30px` on desktop).
* **Giant Lower-Right Suit Pip & Upright Court Portraits**: Upside-down bottom-right indices are omitted so that:
  * Number cards (`2–10`) and Aces display a massive vector suit pip (`w-[56%] h-[54%]`) in the lower-right area (`bottom-1 right-1`).
  * Court cards (`J, Q, K`) display a large, upright royal portrait (`RoyalCourtArt` in `w-[74%] h-[63%]` at `bottom-0.5 right-0.5`), leaving the top-left corner 100% pure ivory card stock behind the rank and suit.
* **Strict Classic 2-Color Palette**: Deep Midnight Black (`#0f172a`) for Spades & Clubs, and Rich Crimson Red (`#dc2626`) for Hearts & Diamonds, rendered against a warm ivory card surface (`#fdfdfc`) with multi-layer depth drop shadows.

### 11.2 Dynamic Suit Accordion & 100% Card Visibility (`src/components/VirtualTable.tsx`)
* **Left-to-Right `prevCard` Overlap Rule**: Because `margin-left` on `card[idx]` shifts `card[idx]` over `card[idx - 1]`, each card's `marginLeft` (`--slot-margin`) is calculated from whether **`prevCard = sortedMyHand[idx - 1]`** belongs to the required led suit (`currentLedSuit`).
* **Strict Left-to-Right Stacking (`zIndex: idx + 1`)**: Every card slot in the hand is assigned `zIndex: idx + 1` from left (`1`) to right (`N`), ensuring no card on the left ever covers the top-left rank and suit index of a card to its right.
* **Proportional Viewport-Aware Width Allocation**:
  * **Required Suit Cards** (`.card-slot-expanded`): Expose `36px–45px` on mobile portrait (`55px–63px` on desktop, `~58–68%` of card width) with extra boundary clearance on the last card of the required suit group, and elevate (`-translate-y-3 sm:-translate-y-4`) with a golden-amber ring (`ring-2 ring-amber-400`).
  * **Other Suit Cards** (`.card-slot-compressed`): Expose `22px–24px` on mobile portrait (`35px` on desktop), exceeding the `19px` (`27px` desktop) top-left index column width so 100% of all 13 cards remain clearly readable while **retaining full card brightness (no dimming or grayscale)**.
* **Uniform Spacing Fallback**: When no suit is led yet (opening lead) or the player is void in the led suit, all cards distribute with uniform standard spacing (`.card-slot-standard`).
* **Fluid Physics Transitions**: `transition: transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1), margin 260ms cubic-bezier(0.2, 0.8, 0.2, 1)` ensures smooth card slide animations when turns and tricks transition.

---

## 12. Human Player Disconnect & 10-Second Automatic Bot Replacement (`server.ts` & `VirtualTable.tsx`)

### 12.1 Server Disconnect Detection & 10-Second Grace Timer (`server.ts`)
* **Trigger Conditions**: When a seated human player leaves an active game (`room.gameState.phase !== 'waiting'`) via `leave_room`, `leave_seat`, or WebSocket disconnection (`ws.on('close')`), `handleHumanPlayerLeftRoom(roomId, userId)` is invoked.
* **Multi-Tab Socket Guard**: Before marking a player as disconnected, the server checks if the same `userId` still has any other active open WebSocket connected to `roomId`.
* **Grace Window State (`BOT_REPLACE_DELAY_MS = 10000`)**:
  * The player's `UserProfile` in `room.seats[seat]` is marked with `isDisconnected: true` and `botReplaceAt: Date.now() + 10000`.
  * The updated `room_state` is broadcast immediately to all remaining players at the table.
  * A 10-second timer (`disconnectTimers.set("${roomId}:${seat}", timer)`) is scheduled to invoke `replaceDisconnectedPlayerWithBot(roomId, seat)`.
* **Seamless Return Within 10 Seconds**:
  * If the player reconnects (`join_room` or `claim_seat`) with the same `user.id` before the 10-second timer expires, `clearDisconnectTimer(room.id, seat)` cancels the pending timer, `isDisconnected` and `botReplaceAt` are cleared, and `broadcastRoom(room.id)` restores the player seamlessly to their seat and hand.
* **Automatic Bot Replacement After 10 Seconds**:
  * If the player does not return within 10 seconds, `replaceDisconnectedPlayerWithBot(roomId, seat)` replaces `room.seats[seat]` with the corresponding seat AI Bot from `BOT_NAME_POOL` (**`فاشي الاسرار`**, **`صف السادس`**, or **`ابو قرون`**, with `isBot: true`), broadcasts the updated room state, and immediately calls `scheduleBotActionIfNeeded(room.id)` so the bot seamlessly plays any pending bid, trump declaration, or trick turn.

### 12.2 Table & Seat Pod Visual Indicators (`src/components/VirtualTable.tsx`)
* **Seat Pod Badge**: Any seat with `player.isDisconnected === true` displays a pulsing rose alert badge (`Left • Bot in Xs`), a rose-highlighted pod border, a slightly dimmed avatar, and a live `Left (Xs)` status label updated every `250ms`.
* **Top-Center Table Alert Banner**: A floating banner at the top-center of the table arena announces `{player.name} left the game — replacing with Bot in {secLeft}s`.
* **Bot Replacement Toast**: When the 10-second countdown completes and the seat transitions from a disconnected human to an AI Bot, a confirmation toast (`{prev.name} did not return — replaced by {curr.name}`) is displayed for 4.5 seconds.

---

## 13. All-Bots Spectator Mode & Dynamic Seating Perspective Rotation

### 13.1 Seating Rotation & Bottom Hand Visibility
* **All-Bots Detection (`isAllBots`)**: When all 4 table seats are occupied by bots, the table dynamically switches to spectator perspective mode.
* **Seating Orientation Math**:
  * The selected bot is placed at `bottomSeat = effectiveSeat`.
  * The bot's partner is placed at `topSeat = getPartner(effectiveSeat)`.
  * The left opponent is placed at `leftSeat = getPrevSeat(effectiveSeat)`.
  * The right opponent is placed at `rightSeat = getNextSeat(effectiveSeat)`.
  * The center trick card target slots, gather trajectories, and seat pods automatically rotate to reflect this perspective.
* **Bottom Dock Card Visibility**:
  * The bottom hand dock renders the face-up hand of the currently selected bottom bot (`gameState.hands[bottomSeat]`).
  * Cards are sorted by trump suit with full readability, top-left rank & suit index exposure, and suit distribution counters.
  * Direct card dragging and tapping are disabled for spectators while bot auto-play actions smoothly execute on turn ticks.
* **Interactive Bot Perspective Switcher**:
  * A toolbar in the bottom dock (`[👁️ Bot: South | West | North | East]`) allows one-click switching to any bot's perspective.
  * The active bidder or trick player bot displays an animated indicator badge.
  * Clicking on any bot seat pod on the table felt or on its `👁️ View Hand` pill immediately rotates the table so that bot occupies the bottom position.

---

## 14. Bidding & Suit Declaration Turn Timers

### 14.1 Server-Enforced Timeouts (`server.ts`)
* **Bidding Phase**:
  * **AI Bots**: 5 seconds (`BOT_BID_TIMEOUT_MS = 5000`), allowing spectators and players to observe bot bidding contemplation.
  * **Human Players**: 20 seconds (`HUMAN_BID_TIMEOUT_MS = 20000`), providing adequate deliberation time.
* **Contract/Trump Suit Declaration Phase**:
  * **AI Bots**: 5 seconds (`BOT_DECLARE_TIMEOUT_MS = 5000`).
  * **Human Players**: 20 seconds (`HUMAN_DECLARE_TIMEOUT_MS = 20000`).
* **Visual Timer Feedback**:
  * Both `BiddingPanel` and `SuitDeclarationModal` display a live countdown pill (`⏱️ Xs`) synchronized with server `turnDeadlineAt`.
  * The bottom dock and active seat pods render real-time progress bars transitioning from emerald to amber (<=5s) and pulsing rose (<=3s).

---

## 15. Salapand Match Victory & Unified Celebration Screen (`GameOverModal.tsx`)

### 15.1 Combined Salapand & Game Over Presentation
* **Trigger Conditions**: When a team captures all 13 tricks in a round (Salapand / سالابند) and the resulting +11 points causes their total score to meet or exceed the match target (ending the game in `phase === 'game_over'`), `GameOverModal` presents a unified celebration screen.
* **Visual & Audio Celebration Elements**:
  * Radiant rotating golden sunburst rays and floating sparkle animations.
  * Crown + Flame honors badge with cursive Arabic title (`سالابند • SALPAND`).
  * Salapand +11 PTS bonus callout card and Arabic rules summary.
  * Full match victory standings comparison (`Team 1` vs `Team 2`).
  * Multi-stage confetti burst and celebratory audio fanfare.
  * Action buttons to Rematch or Return to Lobby.
* **Conflict Prevention**: `SalpandCelebrationModal` is suppressed during `phase === 'game_over'` to prevent duplicate stacked modals, ensuring a single cohesive, high-impact celebration.

---

## 16. Tactical Invariants & AI Simulation & Training Pipeline

### 16.1 Core Tactical Invariants (`superBot.ts` & `botAi.ts`)
To eliminate frustrating bot misplays identified during gameplay analysis, both the SuperBot AI engine and CasualBot heuristics strictly adhere to two core tactical invariants:
1. **Partner Winning Protection (No Partner Overtrumps / Unnecessary Ruffs)**:
   * **Rule**: When a bot's partner is currently winning the trick:
     * With a boss honor card (`A`, `K`, `Q`, `J`), OR
     * With a trump card, OR
     * On the 4th hand (trick already unconditionally won by partner),
     the bot **MUST NEVER** play a trump card if it holds any legal non-trump cards.
   * **Action**: Instead of squandering trumps over partner's winning cards, the bot discards its lowest off-suit loser using Suit-Preference Discard logic. A trump is played only when legally forced (holding exclusively trumps).
2. **Dead Trump Lead Prevention (No Redundant Trump Pulls)**:
   * **Rule**: When leading a trick in a suit contract, a bot **MUST NEVER** lead a trump card if all opponent trumps have already been extracted (`opponentTrumpsLeft === 0`) and the bot holds legal non-trump alternative cards.
   * **Declarer Trump Extraction Cap**: Declarer draws trumps to extract opponent trumps up to a maximum of 2 rounds (or 1 round if an opponent has already shown void). Once opponent trumps are extracted, declarer immediately transitions to cashing side winners and establishing side suits.
   * **Section E Non-Trump Enforcement**: When Section E leads the strongest suit, it strictly selects from non-trump suits whenever non-trump cards remain in hand, preventing the bot from erroneously leading trumps under the guise of "strongest suit in hand".
3. **Micro-DDS Invariant Guard**:
   * Minimax double-dummy endgame search plays (`getMicroDDSCardPlay`, executed when hand size $\le 4$) are filtered through runtime invariant guards. If MicroDDS suggests ruffing partner's winning card or leading a dead trump when non-trump alternatives exist, the play is rejected, and the bot falls back to verified tactical heuristics.

### 16.2 Headless Simulation & Blunder Telemetry (`src/logic/simulator.ts`)
The headless simulation engine is instrumented with real-time blunder detection telemetry:
* **Blunder Metrics Interface**:
  ```ts
  export interface BlunderTelemetry {
    teamAPartnerOvertrumps: number;
    teamBPartnerOvertrumps: number;
    teamADeadTrumpLeads: number;
    teamBDeadTrumpLeads: number;
  }
  ```
* **Telemetry Collection**:
  * `simulateSingleRound`: Detects and logs any occurrence of partner overtrumps or dead trump leads during active trick evaluation.
  * `simulateSingleMatch`: Aggregates blunder telemetry across all rounds of a match to victory (+11) or elimination (-11).
  * `runBatchSimulation`: Compiles comprehensive blunder statistics across batch runs (e.g. 100–2,500 matches).

### 16.3 AI Training & Policy Optimization Pipeline (`scripts/train.ts` & `src/data/botPolicy.ts`)
* **Automated Experience Gradient**: `trainPolicyFromSimulation()` ingests match telemetry and blunder counts, dynamically adjusting bidding matrices, opening book weights, partnership coefficients, and tactical parameters.
* **Persistent Brain Storage**: Learned policy weights and cumulative blunder metrics are serialized to disk in `src/data/learnedPolicy.json` (`blunderMetrics: { partnerOvertrumpsTotal, deadTrumpLeadsTotal }`).
* **Performance Benchmark**:
  * Headless simulation completes **100 full matches (700+ rounds / ~9,200 tricks) in ~3.5 seconds**.
  * SuperBot and CasualBot record **0% partner overtrumps** and **0% dead trump leads**, while maintaining a **61%+ match win rate** and **76%+ contract success rate**.

---

### 16.4 Cooperative Partnership Bidding Engine & Intention Decoding (`superBot.ts` & `botAi.ts`)

#### 16.4.1 Partner Intention Decoding (`analyzePartnerBiddingIntention`)
To treat bidding with the same strategic depth as card play, bots analyze auction history and decode partner's bidding intentions before making any bidding decision:
* **Intention Classifications**:
  * `open_suit`: Partner opened 1-level in a suit (10–14 HCP, 5+ card suit or 4-card boss suit). Estimated HCP: $\mu = 11.8$.
  * `open_nt`: Partner opened 1 NT (14–16 HCP, balanced hand with stoppers). Estimated HCP: $\mu = 15.2$.
  * `strong_nt`: Partner opened 2 NT (16–18+ HCP, balanced hand). Estimated HCP: $\mu = 17.5$.
  * `pass`: Partner passed on their turn (<10 HCP weak). Estimated HCP: $\mu = 5.5$.
  * `competitive_suit` / `competitive_nt`: Partner competed over opponent bids. Estimated HCP: $\mu = 14.0$.
  * `none`: Partner has not spoken yet (Turn 1 or 2). Estimated HCP: $\mu = 8.5$.

#### 16.4.2 Coordinated Partnership Bidding Rules & NT Eligibility (`isHandNTEligible`)
1. **NT Eligibility Criteria (`isHandNTEligible`)**:
   * Evaluates hands beyond rigid 4-3-3-3 balanced shapes:
     * **Balanced**: Standard 4-3-3-3, 4-4-3-2, 5-3-3-2 ($\min \ge 2, \max \le 5$).
     * **Semi-Balanced**: 5-4-2-2 or 6-3-2-2 shapes without voids.
     * **Singleton Stopper Exemption**: Hands with a singleton ($\min = 1$) where the singleton card is an unassailable stopper/winner (`A` or `K`), such as $5-4-3-1$ with singleton $A\spadesuit$.
     * **Void Ban**: Hands with voids ($0$ cards in any suit) are strictly barred from NT.
2. **Doubled NT Upgrade (10+ HCP)**:
   * When partner is currently winning `1_Suit` and responder holds an NT-eligible hand with **10+ HCP** (or **9 HCP with a 5-card suit**):
     * Responder upgrades to `1_NT`.
     * **Strategic Rationale**: `1_NT` requires the **exact same 7 tricks** as `1_Suit`, but doubles the scoring reward from **+1 point to +2 points**. Passing partner's opening with 10–13 HCP and stoppers is strictly forbidden.
3. **Match Victory Clinch (2 NT at Score $\ge +7$)**:
   * When team match score is $\ge +7$, winning $+4$ points instantly achieves $+11$ match victory.
   * When partner opened `1_Suit` and responder holds an NT-eligible hand with **12+ HCP** (combined $24+$ HCP), responder bids `2_NT` to seize 4 points and close out the tournament match.
4. **Game / Level Raise on NT**:
   * When partner opened `1_NT` (14–16 HCP, doubled scoring):
     * With 8–11 HCP (combined 22–27 HCP): Responder raises to `2_NT` (awards +4 points).
     * With 12+ HCP (combined 26+ HCP): Responder raises to `3_NT` (awards +6 points).
5. **Contract Protection (Zero Friendly Fire)**:
   * When partner is winning a contract and neither an upgrade nor a game raise is warranted, the bot **passes unconditionally**. Overbidding partner's `1_Suit` with `2_Suit` is strictly forbidden unless holding a self-sufficient powerhouse suit (13+ HCP and $6+$ trumps) with an unsuited hand.
6. **Competitive Partnership Overcalls**:
   * When opponent overbids partner's opening bid, the bot calculates combined partnership power:
     $$\text{CombinedHCP} = \text{HandHCP} + \text{PartnerEstimatedAvgHCP}$$
   * If combined HCP $\ge 21$ (or combined effective power $\ge 20$), the bot competes with `2_Suit` or `2_NT` rather than folding with 10–12 HCP.
7. **Conservative Discipline after Partner Pass**:
   * When partner previously passed, the bot knows partner holds $<10$ HCP ($\mu = 5.5$). The bot refuses to make marginal competitive bids on level 2/3 and only overcalls with sound, self-sufficient hands (13+ HCP for Suit, 16+ HCP for NT).
8. **Turn 4 Dealer Match Privileges**:
   * Dealer on Turn 4 evaluates Match Suit and Match NT privileges. When partner showed opening values, dealer supports with $\ge 4$ trumps and 8+ HCP, stealing the contract at the same level without increasing required tricks.

#### 16.4.3 Calibrated EV Trick Expectation Formula
Replaced legacy heuristics with a mathematically calibrated Bridge/Tarneeb trick expectation formula:
$$\text{ExpectedTricks} = 1.5 + (\text{CombinedHCP} \times 0.26) + \text{LengthBonus} + \text{RuffingBonus} + \text{FitBonus}$$
* **HCP Scaling**: $1.5 + (20 \times 0.26) = 6.7$ tricks at 20 combined HCP (50% deck power evenly divided), accurately predicting real distributions.
* **Fit Bonus**: +0.8 tricks for 9+ trump fit, +0.4 tricks for 8 trump fit when partner opened.
* **Win Probability**: Computed via margin $(\text{ExpectedTricks} - \text{TricksNeeded})$, scaling from 95% down to 5%.
* **Doubled Penalty Accounting**: Fully accounts for doubled contract rewards ($L \times 2$) and doubled defender set penalties.

#### 16.4.4 Verification & Test Coverage
* Automated test suite `scripts/test_bidding_intelligence.ts` validates 22 test assertions across all partnership bidding scenarios (including the exhibition hand with 12 HCP and singleton Ace) with 100% pass rate.
* Headless 100-match batch simulation (`scripts/train.ts`) confirms 0 partner overtrumps (0% blunders), 0 dead trump leads (0% blunders), and a 70%+ contract success rate.

---

## 17. Advanced Tactical Invariants & Partnership Suit Recognition

To eliminate common human-observable bot mistakes (such as burning isolated Aces prematurely, relinquishing suit control, failing to return a partner's led suit, or jeopardizing a contract instead of banking sure winners), `SuperBot` incorporates five deterministic tactical invariants in [superBot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts):

### 17.1 No-Trump Control & Stopper Conservation (Anti-Burn Invariant)
* **The Problem**: In No-Trump contracts (and side suits in suit contracts), cashing an isolated or short master card (e.g. singleton $A\spadesuit$ or doubleton $A\clubsuit$) on trick 1 or 2 prematurely burns the partnership's defensive entry and stopper in that suit. When an unestablished long working suit exists in the same hand, burning the stopper hands immediate tempo and suit control to the opposing team.
* **Invariant Rule**: When on lead holding an unestablished working suit ($\ge 3$ cards with missing opponent stoppers), the bot is **strictly forbidden** from leading an isolated master card in another suit whose length is $\le 2$ (singleton or doubleton Ace/King).
* **Stopper Definition**: Any master honor (`A`, promoted `K`, etc.) where the holding in that suit is $\le 2$ cards.
* **Reasoning Telemetry**: `"Preserved isolated stopper in S while establishing working suit D"`.

### 17.2 Working Suit Prioritization
* **The Problem**: Bots previously cashed isolated master cards across random suits without developing a primary source of tricks.
* **Invariant Rule**: The bot identifies its longest, unestablished suit with $\ge 3$ cards. Instead of cashing side Aces, it attacks the working suit:
  * **Sequence Lead**: Holding touching honors (e.g., $K-Q-x$), it leads the top of the sequence (King) to force out the opponent's Ace and promote its remaining cards.
  * **Low Lead**: Holding unsupported high honors, it leads 4th-best/low to develop long cards while retaining outside stoppers as entries.
* **Reasoning Telemetry**: `"Led King from sequence K-Q in working suit D to dislodge opponent stoppers"`.

### 17.3 Partnership Suit Recognition & Return ("Return Partner's Suit")
* **The Problem**: A fundamental tenet of partnership Whist/Tarneeb is acknowledging and returning the suit initiated by your partner. Failing to return partner's suit cuts off communication and leaves partner's established honors stranded.
* **Partner Initiated Suit Detection (`getPartnerInitiatedSuit`)**:
  The bot analyzes trick history to detect partner's primary suit:
  1. *Opening / Prior Leads*: A suit led by partner on trick 1 or any trick partner won on lead.
  2. *High Trick Wins*: A suit where partner won the trick with an Ace, King, or Queen.
  3. *Attitude Signals*: A suit where partner signaled an encouraging spot card (rank $\ge 7$) under the bot's lead.
  4. *Auction Clues*: A suit bid by partner during the auction.
* **Return Conventions (`selectCardToReturnPartnerSuit`)**:
  When on lead with no higher-priority cash-out or trump pull:
  * **High from 2 (Doubleton Unblock)**: If holding exactly 2 remaining cards in partner's suit, lead the **higher card** to clear and unblock the suit for partner.
  * **Low from 3+ (Preserve Honors)**: If holding 3 or more cards, lead the **lowest card** to conserve defensive values and protect honors.
  * **Sequence Honors**: If holding touching honors (e.g., $Q-J$, $10-9$), lead the top honor.
* **Reasoning Telemetry**: `"Returned partner's initiated suit S (partner led 10S on trick 1): high card 8S from doubleton to unblock suit for partner"`.

### 17.4 Cash-Out Mode (Contract Assurance)
* **The Problem**: When a contract is 1 or 2 tricks away from being fulfilled, attempting risky finesses or leading unestablished suits can allow opponents to win the lead, run off their own winners, or execute adverse ruffs.
* **Invariant Rule**:
  $$\text{TricksNeeded} = \max(0, \text{TargetTricks} - \text{TricksWonByTeam})$$
  When the bot counts that its hand contains guaranteed master cards (sure winners) $\ge \text{TricksNeeded}$, the bot **immediately switches to Cash-Out Mode**:
  * It immediately cashes all master cards in sequence.
  * Ensures the contract is 100% fulfilled before taking any speculative risks.
* **Reasoning Telemetry**: `"Cash-out mode: cashed guaranteed winner AS to fulfill contract (2 tricks needed, 2 sure winners in hand)"`.

### 17.5 Micro-DDS Endgame Guards (Tricks 8–13)
* The 6-card endgame double-dummy solver (`solveMicroDDSEndgame`) incorporates deterministic blunder guards that filter candidate moves before tree expansion:
  * *Guard 1 & 2*: Zero overtrumping of partner's winning tricks, zero dead trump leads.
  * *Guard 3 & 4*: Anti-ducking with touching honors, mandatory ruffing of opponent masters.
  * *Guard 5*: Stopper preservation guard preventing isolated master burns in NT.
  * *Guard 6*: Mandatory return of partner's established suit.

---

## 18. Observational Telemetry Flight Recorder & RLHF Architecture

To capture real-world games, player behaviors, and tactical errors without relying on guesswork, the production server features an asynchronous, dual-mode Flight Recorder service ([src/services/telemetryDb.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/services/telemetryDb.ts)).

### 18.1 Zero-Gameplay-Impact Guarantee
* **Asynchronous & Non-Blocking**: All database writes (`saveMatchReplay`, `saveBotFeedback`) are executed in detached microtasks (fire-and-forget `Promise.catch()`).
* **State Isolation**: Telemetry logging never modifies game state, hand arrays, turn timers, or bot decision weights during active play.
* **Performance Budget**: Server trick evaluation completes in $<2\text{ms}$; WebSocket broadcasts operate with zero latency jitter.

### 18.2 PostgreSQL Storage on Render.com (`DATABASE_URL`)
* **Production**: Connects via `pg.Pool` with SSL (`rejectUnauthorized: false` for managed Render PostgreSQL).
* **Automatic Table Migration**: On startup, tables and indexes are automatically verified and migrated (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD COLUMN IF NOT EXISTS`).
* **Local Fallback**: If running in local development without `DATABASE_URL`, transparently falls back to local JSONL files in `./data/telemetry_replays.jsonl` and `./data/telemetry_feedback.jsonl`.

### 18.3 Telemetry Schema Specifications

#### 18.3.1 Match Replays (`match_replays`)
Records the full flight replay of every completed round:
* `id` (`VARCHAR(64)`): Unique round replay identifier (e.g. `round_room_t84qif_r1_1794600352874`).
* `room_id` (`VARCHAR(64)`): Room ID.
* `round_number` (`INT`): Round index (1, 2, ...).
* `dealer`, `declarer` (`VARCHAR(16)`): Seats.
* `trump_suit` (`VARCHAR(8)`): Trump suit (`S`, `H`, `D`, `C`, `NT`).
* `contract_level` (`INT`), `contract_type` (`VARCHAR(16)`): Contract details.
* `winning_team` (`VARCHAR(16)`): Contract outcome (`TeamA` or `TeamB`).
* `tricks_won_team_a`, `tricks_won_team_b` (`INT`): Final trick counts.
* `match_score_team_a`, `match_score_team_b` (`INT`): Match scores.
* `players` (`JSONB`): Roster tracking identity and AI engine for all 4 seats:
  ```json
  {
    "North": { "isBot": true, "name": "North Bot", "engine": "super" },
    "West":  { "isBot": true, "name": "West Bot",  "engine": "super" },
    "South": { "isBot": false, "name": "Rafat" },
    "East":  { "isBot": true, "name": "East Bot",  "engine": "super" }
  }
  ```
* `initial_hands` (`JSONB`): Complete 13 cards originally dealt to each player (`North`, `West`, `South`, `East`).
* `auction_history` (`JSONB`): Chronological array of all bids and passes made in the auction.
* `tricks_history` (`JSONB`): Complete 13-trick flight record (leader, played cards with seat, trick winner, winning card, led suit).
* `timestamp` (`BIGINT`): Epoch timestamp.

#### 18.3.2 Human Object Feedback (`bot_feedback`)
Captures real-time human reactions to bot play via throwable objects:
* `id` (`VARCHAR(64)`): Feedback event ID.
* `from_seat` (`VARCHAR(16)`): Seat throwing the object.
* `to_seat` (`VARCHAR(16)`): Target bot seat receiving the object.
* `from_is_bot` (`BOOLEAN`): `false` when thrown by a real human player, `true` if thrown by bot auto-play.
* `from_player_name` (`VARCHAR(64)`): Display name of the human player.
* `is_partner` (`BOOLEAN`): `true` if thrower and receiver are on the same team (Team 1 or Team 2).
* `object_type` (`VARCHAR(16)`): `shoe`, `medal`, `beer`, `tomato`, `rose`.
* `sentiment` (`VARCHAR(16)`):
  * **Shoe 👞 (`bad_move`)**: Human partner disapproval / tactical blunder flag.
  * **Medal 🏅 (`good_move`)**: Human praise / tactical excellence flag.
  * **Drinks / Other (`neutral`)**: Casual social interaction.
* `bot_engine` (`VARCHAR(32)`): Bot engine active on target seat (`super`, `casual`, `api`).
* `action_details` (`JSONB`):
  * `lastReasoning`: The bot's exact internal decision reasoning text, card ID, and timestamp.
  * `botHandRemaining`: Cards remaining in the bot's hand at that exact instant.
  * `currentTrick`: Cards currently on the table in that trick.
  * `contract`: Contract level, declarer, and trump suit.

### 18.4 Telemetry REST Endpoints (`server.ts`)
* `GET /api/telemetry/stats`: Returns aggregate counts of replays, shoes, medals, partner shoes, and active storage type (`postgres` vs `local_file`).
* `GET /api/telemetry/feedback?sentiment=&partnerOnly=&limit=`: Returns filtered bot feedback records.
* `GET /api/telemetry/replays?limit=`: Returns chronological match replay records.

---

## 19. Operational Runbook: Resuming Telemetry Analysis & Engine Updating

When returning to inspect accumulated production data after 1–2 weeks of live play on Render, follow this exact workflow:

### 19.1 Pull & Analyze Production Data
Run the remote telemetry analyzer directly from this repository:
```bash
npx tsx scripts/analyze_telemetry.ts --remote
```
*(Optionally target a custom deployment: `npx tsx scripts/analyze_telemetry.ts --url https://whist-jfvx.onrender.com`)*

The tool automatically:
1. Connects over HTTPS to the Render production server.
2. Loads all match replays and player feedback records from PostgreSQL.
3. Groups partner shoes into clusters based on the bot's reasoning and hand context.
4. Outputs the top tactical blunder patterns and human praises.
5. Serializes an RLHF dataset to `./data/telemetry_training_set.jsonl`.

### 19.2 Engine Adaptation Cycle
To resolve identified blunders:
1. **Identify Pattern**: Look at the highest-frequency partner shoe cluster in the analyzer output (e.g. *"Preserved isolated stopper..."* or *"Returned partner's initiated suit..."*).
2. **Reproduce Hand in Unit Test**: Add a targeted test case with the exact recorded hand and trick context in [scripts/test_superbot_tactical_phases.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/scripts/test_superbot_tactical_phases.ts).
3. **Refine Logic**: Implement the defensive invariant guard in [src/logic/superBot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts).
4. **Verify**: Run `npm test` (all 77 test cases must pass) and `npm run build`.
5. **Deploy**: Push to GitHub:
   ```bash
   git add .
   git commit -m "fix(superbot): resolve tactical blunder from telemetry"
   git push origin main
   ```
   Render automatically deploys the updated engine in under 60 seconds.

---

## 20. Per-Game Custom Timing & Delay Settings (Creator Authority)

Inside every active game table, the room creator can adjust and fine-tune all game pacing, decision timeouts, and AI bot thinking delays via the in-game Settings screen ([src/components/RoomSettingsModal.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/RoomSettingsModal.tsx)).

### 20.1 Per-Game Isolation
* **Room-Scoped Persistence**: Timings are saved to `room.timingSettings` on the server and broadcast via `room_state`.
* **Zero Cross-Table Bleed**: Adjusting timings in Table A (e.g. Blitz mode) has zero effect on Table B (which remains in Balanced or Relaxed mode).
* **Reset to Defaults**: The room creator can reset the table to `DEFAULT_ROOM_TIMING_SETTINGS` at any time with one click.

### 20.2 Creator vs Guest Permission Model
* **Creator Control**: Only the room creator (`room.hostId === user.id` or single human host) is authorized to modify delays.
* **Unauthorized Rejection**: The server strictly rejects unauthorized timing modifications (`update_room_timing`).
* **Guest Transparency**: Other players and spectators at the table can open the Settings screen to view active table speed rules in read-only mode, with a visible "Host Only" status badge.

### 20.3 Independent Human vs Bot Timing Parameters (`RoomTimingSettings`)

| Timing Parameter | Default | Range | Description |
| :--- | :--- | :--- | :--- |
| `humanBidTimeSeconds` | **20s** | 5s – 60s | Allowed human countdown to place a bid before auto-pass/auto-bid. |
| `humanDeclareTimeSeconds` | **20s** | 5s – 60s | Allowed human countdown for declarer to choose trump suit. |
| `humanPlayCardTimeSeconds` | **15s** | 5s – 60s | Allowed human countdown per trick play before bot plays legal card. |
| `botBidDelaySeconds` | **2.5s** | 0.2s – 10s | Simulated thinking pause before an AI bot announces its bid. |
| `botDeclareDelaySeconds` | **2.5s** | 0.2s – 10s | Simulated thinking pause before bot declarer chooses trump suit. |
| `botPlayCardDelaySeconds` | **0.2s** | 0.2s – 5.0s | Simulated thinking pause before an AI bot plays a card into the trick. |
| `trickReviewDelaySeconds` | **0.8s** | 0.3s – 3.0s | Pause duration all 4 cards stay on the table before sweep to winner. |

### 20.4 Quick Speed Presets
* ⚡ **Blitz**: Fast pace (Humans: 10s bid, 10s declare, 8s play; Bots: 1.0s bid, 1.0s declare, 0.2s play; 0.5s review).
* ⚖️ **Balanced (Default)**: Tournament standard (Humans: 20s bid, 20s declare, 15s play; Bots: 2.5s bid, 2.5s declare, 0.2s play; 0.8s review).
* 🐢 **Relaxed**: Leisurely learning pace (Humans: 35s bid, 35s declare, 25s play; Bots: 4.0s bid, 4.0s declare, 2.0s play; 1.4s review).

### 20.5 In-Game UI Integration ([VirtualTable.tsx](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/components/VirtualTable.tsx))
* **Header Button**: A dedicated Settings gear icon (`Settings`) in the top table bar opens the modal instantly during gameplay.
* **Overflow Menu**: Also accessible via the table options dropdown menu.
* **Real-Time Visual Sliders**: Responsive sliders with numeric seconds badges and slider track fills.

### 20.6 Pre-Game Setting Hold (Holding State Before Bidding)
* **Hold Invariant (`gameState.isHoldingForSettings`)**:
  When a new game starts (Round 1 deal) or when the match is restarted, the game enters a holding state (`isHoldingForSettings: true`).
  - **No Bidding Allowed**: Any bid attempts (`make_bid`) sent while holding are strictly rejected on the server.
  - **No Ticking Turn Timers**: `turnDeadlineAt` and `turnDurationMs` remain `null` so no countdown timers tick down.
  - **No Autonomous Bot Actions**: Bots do not place bids; `scheduleBotActionIfNeeded` exits immediately without arming timers.
* **Creator Experience**:
  - The `RoomSettingsModal` opens automatically for the table creator/host upon dealing Round 1.
  - Displays a holding indicator banner: *"Game Paused: Bidding is on hold until table timings are confirmed."*
  - The modal provides two direct unhold actions:
    - **Confirm & Start Bidding**: Saves the configured slider settings, clears `isHoldingForSettings`, and begins the bidding auction.
    - **Start with Defaults**: Keeps standard timings and starts bidding immediately.
  - If the creator dismisses the modal, the central table console displays a prominent pause card with *"Customize & Start Bidding"* and *"Start with Default Timings"* buttons, allowing resume at any time.
* **Guest / Opponent Experience**:
  - Guests and spectators see a clear pause card: *"Game Paused: Waiting for table creator to configure game speed and timing settings before bidding begins..."*
  - Guests have a *"View Timing Details"* button to inspect timings in read-only mode.
  - The interactive bidding panel remains suspended until the creator confirms.
* **Unhold & Auction Activation**:
  - Upon receiving `update_room_timing` or `start_bidding` from the authorized creator, the server sets `isHoldingForSettings = false`.
  - The server immediately activates `scheduleBotActionIfNeeded(room.id)`:
    - If the opening bidder is a bot, its bid timer is scheduled with `botBidDelaySeconds`.
    - If the opening bidder is human, their countdown deadline is armed with `humanBidTimeSeconds`.
  - The updated room state is broadcast to all clients, dismissing the hold screen and launching bidding.

---

## 21. Telemetry-Driven Grandmaster Engine Upgrades (Dec 2026 Audit of 923 Rounds & 268 Shoes)

Following a full audit of **923 live production rounds** (`47,996` card plays) and **270 human object throws** (`268` shoes, `227` partner shoes, including delayed next-trick shoes cross-referenced to prior tricks), the following structural upgrades were engineered into [superBot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts), [botAi.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/botAi.ts), and [server.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/server.ts):

### 21.1 Anti-"NT Over Opponent NT" Rule (`evaluateStraightRunningTricks`)
* **Telemetry Evidence**: Bots won the auction with `NT` after an opponent had already called `NT` 20 times (all via Turn 4 Dealer Match) and made only **5/20 (25.0%)** — repeatedly going down 3–7 tricks.
* **Domain Invariant**: In Whist 400, the NT declarer leads Trick 1. Calling NT when the opposite side has already called NT is strictly prohibited **UNLESS** `evaluateStraightRunningTricks(hand).canFulfillFromLead(6 + targetLevel)` is true — i.e., holding **1–2 solid straight/running suits** (`A-K-Q-J+` or `A-K-Q-x-x+`) capable of cashing straight from Trick 1 lead to fulfill the contract before the strong NT opponent ever gets the lead.
* **Alternative Action**: When holding a dominant 6+ card suit over an opponent's NT, the bot may compete in `Suit` (`minL + 1`) instead of suicidally matching NT; otherwise it passes and defends.

### 21.2 Level-Calibrated Turn-4 Dealer Match & Competitive Bidding
* **Telemetry Evidence**: Uncalibrated Turn-4 Dealer Match caused `3-Suit` to make only **38.8%** (`38/98`), `4-Suit` only **27%** (`4/15`), and overall Bot Dealer Match only **53.9%** (vs Human **73.0%**).
* **Upgrade**: Scaled `canMatchSuit` and `canCompeteSuitAt` thresholds strictly by contract level (`1`, `2`, `3`, `4+`), added `countNTStoppers(hand)` (requiring `>= 2` stoppers for NT bids/upgrades), and added a Trick-1 Lead & Stopper Initiative bonus (`+0.45` tricks) when bidding NT with `>= 3` stoppers against non-NT auctions.
* **Verified Result**: In 400-round self-play benchmarks, **Dealer Match make rate rose from 53.9% → 79.3%**, **1NT make rate rose from 59% → 77%**, and **2Suit make rate rose from 58% → 75%**.

### 21.3 Card Play & Micro-DDS Endgame Overhaul
* **Zero Ace/Master Discards (`getSuitPreferenceDiscard`)**: Replaced raw non-preferred suit selection with 4-tier discard safety (Tier 1: non-master spots that do not unguard `K-x` or `Q-x-x`; Tier 2: any non-master spot; Tier 3: non-master honors; Tier 4: master cards as absolute last resort). Eliminated 52 live Ace discards and 35 Ace/King shoe throws.
* **Second-Hand Play Fixes**:
  - Opponent leads `A` → immediately duck lowest card (NEVER split `K-Q`/`Q-J`/`J-10` under an Ace; eliminated 45 live blunders).
  - Opponent leads `K` → immediately capture with `A` if held, else duck lowest (eliminated 52 live Ace-over-King ducks).
  - Void in led suit → ruff with lowest trump if opponent led an honor (`A/K/Q/J/10`), if on declarer's team, or if holding a cheap non-master trump (`<= 10`).
* **Opening Lead Fixes (`getGrandmasterOpeningLead`)**:
  - Eliminated Defender Fallthrough bug where a defender with 3 Aces fell through Section 2 into Section 3 and led declarer's trump suit.
  - Upgraded Declarer NT Trick-1 lead to run solid straight suits first, else lead from touching sequences or 4th-best of longest working suit while preserving isolated short-suit Aces as stoppers/entries.
  - Upgraded Declarer Suit Trick-1 lead to avoid leading bare `Q`/`K` of trumps into opponent's `A`.
* **Dead Trump Lead Prevention**: Sections G, I, and J of `getSuperBotCardPlayWithReason` now strictly exclude `trumpSuit` whenever `opponentTrumpsLeft === 0` and non-trump cards remain.
* **Micro-DDS Solver Fixes (`solveMicroDDS` & `getMicroDDSCardPlay`)**:
  - Added `nodeCounter.aborted` propagation so node-budget cutoffs never poison alpha-beta trees with a bogus `0`.
  - Added **equivalent-card pruning** for touching sibling ranks (3x–10x speedup with zero accuracy loss).
  - Fixed 4th-hand tie-breaking to always prefer winning the current trick when opponent is winning, and added **Invariant Guards 7, 8, and 9** (4th-seat winning, no Ace discard, 2nd-hand A-over-K & no honor under A). Eliminated all 43 live 4th-seat fail-to-win blunders (`0` in 30,914 simulated plays).
* **Enhanced Per-Seat Feedback Telemetry (`server.ts`)**: Added `lastBotReasoningBySeat` and `lastCompletedTrick` to `bot_feedback` records so delayed next-trick shoe throws always capture the exact bot decision reasoning.
* **Regression Suite**: Added [scripts/test_telemetry_upgrades.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/scripts/test_telemetry_upgrades.ts) (13 assertions replaying exact live database disasters) to `npm test`.

---

## 22. Current Deployment Status & Session Handoff (Dec 2026)

Use this section to resume work immediately in a new chat session without re-discovering system state.

### 22.1 Live Production Environment
* **Production URL:** `https://whist-jfvx.onrender.com`
* **Git Branch:** `main` (auto-deploys to Render on push to `origin/main`)
* **Database:** Fresh blank PostgreSQL database provisioned on **Dec 12, 2026** (tables `match_replays` and `bot_feedback` auto-created on server boot via `initTelemetryDatabase()` in [src/services/telemetryDb.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/services/telemetryDb.ts)) so all new logs reflect the upgraded Grandmaster AI engine cleanly.
* **Live Telemetry Endpoints:**
  * Stats: `GET https://whist-jfvx.onrender.com/api/telemetry/stats`
  * Match Replays: `GET https://whist-jfvx.onrender.com/api/telemetry/replays?limit=2000`
  * Human Feedback (Shoes / Medals): `GET https://whist-jfvx.onrender.com/api/telemetry/feedback?limit=1000`
  * CLI Analyzer: `npx tsx scripts/analyze_telemetry.ts --remote`

### 22.2 Active Default Room Timing Settings (`DEFAULT_ROOM_TIMING_SETTINGS`)
* **Human Bid Time:** `20s` | **Human Declare Time:** `20s` | **Human Play Card Time:** `15s`
* **Bot Bid Delay:** `2.5s` | **Bot Declare Delay:** `2.5s` | **Bot Card Play Delay:** **`0.2s`** (updated Dec 12, 2026)
* **Trick Review Pause:** `0.8s`
* **Pre-Game Hold:** Enabled on Round 1 deal and match restart (`gameState.isHoldingForSettings = true`) until the table creator confirms/saves settings or clicks *"Start with Defaults"*.

### 22.3 Automated Verification & Test Suites (`npm test`)
All **9 test suites (149+ assertions)**, `npm run lint` (`tsc --noEmit`), and `npm run build` pass with **0 errors**:
1. `scripts/test_bidding_intelligence.ts` (22 tests)
2. `scripts/test_bidding_conventions.ts` (30 tests — Turn 1/2/3/4 bidding conventions, strict control invariants, score exceptions, sacrifice escalation, symmetric decoding, first-discard avoid signal)
3. `scripts/test_bot_tactical_fixes.ts` (3 tests)
4. `scripts/test_superbot_intelligence.ts` (Bayesian card counting, signaling, Micro-DDS)
5. `scripts/test_superbot_tactical_phases.ts` (Opening leads, trump extraction, stopper conservation)
6. `scripts/test_tadfeea_api_integration.ts` (External API bot integration + graceful fallback)
7. `scripts/test_telemetry_system.ts` (19 tests)
8. `scripts/test_room_timing_settings.ts` (26 tests — includes `0.2s` default & pre-game hold invariants)
9. `scripts/test_telemetry_upgrades.ts` (13 tests — replays real Dec 2026 production disasters)

### 22.4 Partnership Bidding & First-Discard Conventions
* **Canonical Reference:** [BIDDING_CONVENTIONS.md](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/BIDDING_CONVENTIONS.md)
* **Implemented in:** [src/logic/superBot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts) (`evaluateSuitControls`, `analyzeSeatAuctionConvention`, turn-aware Turn 1–4 encoder, Any-Turn straight-run `2 NT`/`3 NT`, Turn 3 sacrifice escalation, symmetric partner/opponent decoding, and first-void-discard worst-suit avoid signaling replacing Lavinthal).
* **Verified Head-to-Head Duplicate Benchmark (200 duplicate boards / 400 hands vs. previous SuperBot):**
  * **Net Points:** `533` vs `426` (**`+107 pts`**)
  * **Decisive Board Wins:** `67` (**52.8%**) vs `60` (`47.2%`), `73` ties
  * **Contract Make Rate:** **79.7%** (`145/182`) vs `69.7%` (`145/208`) — **`+10.0%`** higher make rate with 26 fewer sets

### 22.5 Next-Session Workflow
1. After accumulating new live games on the fresh PostgreSQL database, pull and analyze the new dataset via `GET /api/telemetry/replays?limit=2000` and `GET /api/telemetry/feedback?limit=1000`.
2. Compare post-upgrade live metrics (make rates on `1NT`, `2Suit`, `3Suit`, Dealer Match, partner shoe frequency, and `lastBotReasoningBySeat` / `lastCompletedTrick` traces) against the Dec 2026 baseline documented in Section 21.
3. Iterate on any remaining edge-case blunders or bidding refinements surfaced by human play.






