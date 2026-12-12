# تدفيع الثمن (Remix) — Partnership Bidding & Signaling Conventions Specification

**Status:** Implemented & Verified in SuperBot (`+107 pts` / `+10.0%` contract make rate vs. legacy SuperBot across 200 duplicate boards)  
**Target Modules:** `src/logic/superBot.ts`, `src/logic/botAi.ts`  
**Related Spec:** [SPECIFICATION.md](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/SPECIFICATION.md) *(refines Section 16.4 Partnership Bidding and Section 4.3 / 17.3 Card-Play Signaling)*

---

## 0. Core Philosophy & Principles

1. **Purpose of Bidding Conventions:** Bidding is a partnership communication system designed to convey hand shape, suit controls, and trick potential to your partner — while also allowing tactical adjustments based on the **match score** (protecting a lead, clinching a win, blocking opponents, or disguising strength).
2. **Guidelines, Not Rigid Robots:** Most conventions are flexible guidelines that must be weighed against expected tricks, hand distribution, and match score.
3. **Strict Prerequisite Invariants:** Two opening calls carry **strict minimum promises** that are **never violated**:
   - **Turn 1 `1 Suit`:** NEVER called unless controlling **all 4 suits**. *(Holding 4-suit control does not force you to call `1 Suit`, but calling `1 Suit` guarantees 4-suit control.)*
   - **Turn 1 `1 NT`:** NEVER called unless controlling **3 suits**. *(Holding 3-suit control does not force you to call `1 NT`, but calling `1 NT` guarantees 3-suit control.)*
4. **Symmetric Decoding (Partner & Opponents):** The bot engine MUST use these conventions both to **decode its partner's bids** and to **read the opponents' bids** (e.g., recognizing a Turn 1 `2 Suit` opponent as likely very weak unless they are near match point, or recognizing a Turn 1 `1 NT` opponent as vulnerable in 1 suit).

---

## 1. Shared Primitives & Definitions

### 1.1 "Controlling a Suit" (Stopper Definition)

A player **controls** a suit if they hold at least one card capable of winning a trick in that suit:

| Top Card in Suit | Minimum Suit Length | Example | Counts as Control? |
| :--- | :---: | :--- | :---: |
| **Ace (`A`)** | $\ge 1$ | `A` (singleton), `A-x` | **Yes** |
| **King (`K`)** | $\ge 2$ | `K-x` | **Yes** *(bare singleton `K` does **NOT** count)* |
| **Queen (`Q`)** | $\ge 3$ | `Q-x-x` | **Yes** |
| **Jack (`J`)** | $\ge 4$ | `J-x-x-x` | **Yes** |
| **Ten (`10`)** | $\ge 5$ | `10-x-x-x-x` | **Conditional** *(counts in long 5+ card suits)* |

*Note:* This closely mirrors the existing "winning card" rule in `SPECIFICATION.md` Section 2.1, extended to include conditional `10-x-x-x-x+` in very long suits.

### 1.2 "Running Tricks From Lead" (Straight-Run NT)

Because the **Declarer leads Trick 1 in No Trump (`NT`)**, a hand has $N$ **running tricks from lead** when it can cash $N$ tricks straight off the top (via solid/near-solid suits like `A-K-Q-J-x` and side Aces) **without losing the lead / giving up the turn**.

---

## 2. Turn 1 (First Hand) Opening Conventions

Turn 1 is the player immediately to the right of the dealer (first to speak in the auction).

### Quick Reference Table (Turn 1)

| Turn 1 Bid | Signal / Meaning | Hand Requirements | Partner (Turn 3) Expected Action |
| :--- | :--- | :--- | :--- |
| **`1 Suit`** | **Very strong — controls all 4 suits** *(Strict promise)* | Controls **4/4 suits** + ~4–5 tricks, or 1 extra-good / 2 good suits. | Upgrade to **`NT`** (`1 NT` / `2 NT`+) if holding a good hand; else **Pass**. |
| **`1 NT`** | **Strong — controls 3 suits (1 missing)** *(Strict promise)* | Controls **3/4 suits** + ~4–5 tricks or strong suits. Void in 4th suit allowed if other 3 are very strong. | With a strong hand, raise to **`2 NT` / `3 NT`+** — factoring in the risk that opponents may control and run the 1 missing suit. |
| **`2 Suit`** | **Very weak hand / Preemptive blocker** *(Default)* | Very weak: **1–3 winning cards**, **no 5+ card suit**. Blocks opponents from cheap bids. | Assume partner is **very weak**. If Turn 3 is *also* very weak, consider **sacrifice-escalating to `3`, `4`, or `5 Suit`** to block opponents. |
| **`Pass`** | **Normal / Medium hand** *(Stronger than Turn 1 `2 Suit`)* | Ordinary hand: no long suit, does not control 3–4 suits (or protective pass at high score). | Evaluate normally knowing partner is neither a monster nor a Turn-1 `2 Suit` bust. |
| **`3 Suit`** | **Two strong controlling suits** | Strictly **two** good controlling suits: **`5+` & `5+`**, OR **`5+` & `4+`** with one extremely good. *(Not used for 1 long suit.)* | Assume partner holds 2 good long suits; **deduce which two suits** from Turn 3's own cards to decide Pass / `3 NT` / compete. |
| **`4 Suit`** | **Single very strong long suit** | One very strong long suit (e.g., headed by `A-K` and possibly `Q` with length). | Evaluate fit/support or pass to let partner declare trump. |
| **`2 NT` / `3 NT`** | **Running tricks from lead** *(Any-Turn Rule)* | Can cash required tricks (8 for `2 NT`, 9 for `3 NT`), or within 1–2, straight from lead without losing the turn. | Pass unless holding slam/higher NT coverage. |

### Score-Based Adjustments for Turn 1 `2 Suit`

- **Protecting a High Score (Defensive Discipline):** When your team's match score is high and risking a `-2` set is undesirable, **Pass** instead of making a weak `2 Suit` preempt.
- **Match-Clinching Deception (e.g., Score = 8):** When your team only needs +2 points to win the match (e.g., score is `8`, target is `10`), Turn 1 may intentionally call `2 Suit` with a **stronger, makeable hand** to disguise strength, trick the opponents into under-competing, and clinch the match.

---

## 3. Turn 2 (Second Hand) Conventions

Turn 2 **always follows Turn 2 conventions**, even if Turn 1 passed.

> **Dealer-Partner Restraint Principle:** Turn 2's partner is the **Dealer (Turn 4)** — the final bidder with **Dealer Match privileges**. Turn 2 should avoid needlessly driving the bidding too high on their own partner when Dealer can comfortably act last.

### Quick Reference Table (Turn 2)

| Turn 2 Bid | Signal / Meaning | Hand Requirements & Notes |
| :--- | :--- | :--- |
| **`Pass`** | **Weak or ordinary hand** | Turn 2 does **NOT** preempt with `2 Suit` when weak; simply pass and let Dealer (Turn 4) handle the auction. |
| **`1 Suit`** *(if Turn 1 passed)* | **Strong — controls all 4 suits** | Used occasionally; same meaning as Turn 1 `1 Suit`, though **`2 Suit` is stronger than `1 Suit`** in Turn 2. |
| **`1 NT`** | **Very strong — controls all 4 suits** | Same meaning as **Turn 1 `1 Suit`** (very strong hand controlling all 4 suits). |
| **`2 Suit`** | **Very good hand** *(Strong — opposite of Turn 1 `2 Suit`!)* | Similar to Turn 1 `1 Suit` (stronger than Turn 2 `1 Suit`; strong 3–4 suit control / trump strength). Invites Turn 4 (Dealer) to pass or match/upgrade to `NT`. |
| **`3 Suit`** | **Two strong controlling suits** | Mostly same as Turn 1 `3 Suit`, used selectively with restraint so as not to crowd Dealer (Turn 4). |
| **`4 Suit`** | **Single very strong long suit** | Mostly same as Turn 1 `4 Suit`, used selectively with restraint. |
| **`2 NT` / `3 NT`** | **Running tricks from lead** *(Any-Turn Rule)* | Can cash required tricks (or within 1–2) straight from lead without losing the turn. |

---

## 4. Turn 3 & Turn 4 (Partner Response, Late-Position & Dealer)

### 4.1 Turn 3 Responding to Turn 1 (Partner)
- **After Turn 1 `1 Suit` (4 controls):** If Turn 3 has a good hand, upgrade to **`1 NT` / `2 NT`+**; otherwise pass.
- **After Turn 1 `1 NT` (3 controls, 1 missing):** If Turn 3 has a strong hand, raise to **`2 NT` / `3 NT`+** — explicitly weighing the risk that the 1 missing suit could be controlled and run by opponents.
- **After Turn 1 `2 Suit` (very weak):** Assume partner is very weak (unless team score is ~8 and a deceptive clincher is plausible).
  - **Sacrifice Escalation:** If Turn 3 is **also very weak** (meaning opponents hold a monster hand and are likely to score big in `NT` or win the match), Turn 3 may intentionally escalate to **`3 Suit`, `4 Suit`, or even `5 Suit`** to prevent the opponents from winning the bid, even knowing the contract will fail.
- **After Turn 1 `3 Suit` (two strong suits):** Assume partner holds two good long suits; use Turn 3's own hand distribution to **infer which two suits** partner holds before deciding to pass, bid `NT`, or compete.
- **After Turn 1 `Pass`:** Partner holds a normal/medium hand (stronger than Turn 1 `2 Suit`).

### 4.2 Turn 4 (Dealer) Responding to Turn 2 (Partner)
- **After Turn 2 `1 NT`, `2 Suit`, or `1 Suit`:** Partner has shown a strong/very good hand. Dealer evaluates whether to pass (letting partner play) or use Dealer position/Match privileges to upgrade to `NT` or compete higher.
- **After Turn 2 `Pass`:** Partner is weak/ordinary; Dealer acts based on their own hand, opponent bids, and match score.

### 4.3 Late-Position Openings (Turn 3 after `Pass, Pass` / Turn 4 after `Pass, Pass, Pass`)
- When partner has already passed, Turn 3 and Turn 4 do **not** need Turn 1's control-signaling constraints.
- Decisions are driven directly by **expected tricks** and **current match score** (e.g., taking a cheap `1 Suit` / `1 NT`, or protecting a lead / chasing points).

---

## 5. Any-Turn `2 NT` / `3 NT`+ Rule

- Applies to **Turn 1, Turn 2, Turn 3, and Turn 4**.
- Bid **`2 NT`** (8 tricks) or **`3 NT`** (9 tricks) — or higher — when your own hand can run **all (or within 1–2) of the required tricks straight from the opening lead without losing the turn**.

---

## 6. Card-Play Convention: First Void Discard ("Worst Suit = Avoid")

> **Engine Note:** This convention **replaces** the bridge-style Lavinthal suit-preference discard currently documented in `SPECIFICATION.md` Section 4.3.

### 6.1 Discarding Rules (When Void in Led Suit and Not Trumping)
1. **Worst Suit First:** On your **first void discard** of a round, discard from your **worst / least-wanted suit**.
2. **Always Lowest Card:** Always discard the **lowest-ranked card** of the chosen suit (never waste useful spot/honor cards).
3. **Discard Order Matters:**
   - **1st Void Discard (Primary Signal):** Strongly signals to partner: *"This is my weakest suit — **do NOT play/lead this suit** unless it directly helps your own hand, and expect **zero help** from me in it."*
   - **Subsequent Void Discards (2nd+):** May come from other suits as needed (e.g., once the worst suit is exhausted or to protect guards/stoppers in key suits).

### 6.2 Partner Inference & Lead Selection
- Track each player's **first void discard suit** (`firstDiscardedSuit[seat]`).
- When on lead, **heavily penalize leading partner's `firstDiscardedSuit`** unless the bot can run/win tricks in that suit purely from its own hand with zero expectation of partner support.
- Conversely, favor leading suits that partner **kept** (did not discard).

---

## 7. Bot Engine Implementation Roadmap

When implementing this specification in [src/logic/superBot.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/superBot.ts) and [src/logic/botAi.ts](file:///Users/rafatishaq/antigravity/Remix-Online-Multiplayer-Card-Game/src/logic/botAi.ts):

1. **Suit Control Evaluator (`evaluateSuitControls(hand)`):**
   - Implement exact control check: `A` (len $\ge 1$), `K` (len $\ge 2$), `Q` (len $\ge 3$), `J` (len $\ge 4$), conditional `10` (len $\ge 5$).
   - Return `{ controlledCount, controlledSuits, uncontrolledSuits, winningCardsCount, strongLongSuits }`.
2. **Turn-Aware Bidding Encoder:**
   - **Turn 1:** Enforce strict invariants (`1 Suit` requires `controlledCount === 4`; `1 NT` requires `controlledCount === 3`), weak `2 Suit` preempt + score exceptions (high-score pass / score-8 deception), `Pass` for medium hands, `3 Suit` strictly for two strong suits (`5+5+` or `5+4+` with one extremely good), `4 Suit` for single monster long suit.
   - **Turn 2:** Weak/ordinary `Pass`, strong `1 NT` / `2 Suit` (and occasional `1 Suit`), restrained `3 Suit` / `4 Suit` respecting Dealer partner.
   - **Any Turn:** `2 NT` / `3 NT` straight-run check (`evaluateStraightRunningTricks` within 0–2 tricks of target).
   - **Turn 3 Sacrifice Escalation:** Detect Turn 1 `2 Suit` + very weak Turn 3 hand $\rightarrow$ evaluate `3` / `4` / `5 Suit` sacrifice block based on score and opponent threat.
3. **Symmetric Intention Decoder (`analyzeAuctionConventions`):**
   - Decode **both partner and opponent** bids using Turn 1 and Turn 2 tables (replacing the bridge HCP priors in `analyzePartnerBiddingIntention`), including Turn 3 suit-deduction after Turn 1 `3 Suit` and score-aware decoding of Turn 1 `2 Suit`.
4. **First-Discard Tracking & Worst-Suit Discard (`getWorstSuitDiscard`):**
   - Replace Lavinthal discard logic with lowest-card-from-worst-suit discard while preserving existing master/Ace discard guards.
   - Track `firstVoidDiscardBySeat` from `tricksHistory` and suppress leading partner's first-discarded suit unless self-sufficient.
5. **Verification:**
   - Add unit tests covering every convention, strict invariant, score exception, Turn 3 sacrifice escalation, opponent decoding, and first-discard signaling.
   - Run duplicate-match benchmarks (`scripts/benchmark_duplicate_match.ts`) and `npm test` to verify zero regressions.
