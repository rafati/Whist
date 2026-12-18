# Automated Live Bot Optimization & Dev Feedback System

This document describes the production architecture that automatically analyzes live games, incorporates developer written feedback, and safely promotes improved SuperBot policies with zero downtime on Render.

---

## 1. Architecture Overview

```text
[Live Render Server (server.ts)]
  ├─ Writes completed replays, throwable feedback & dev written notes -> Neon PostgreSQL
  ├─ Polls Neon bot_policies every 5 min -> hot-reloads active policy in memory (zero restart)
  ├─ Pins each room to one policy version for the duration of a match
  └─ Exposes ?dev=true UI controls (Dev Sim Lab + visual Dev Feedback modal)

[GitHub Actions Cron (.github/workflows/bot-optimizer.yml)]
  ├─ Runs daily at 03:00 UTC or on demand from Dev Sim Lab ("Run Optimizer Now")
  ├─ Reads live replays, feedback & pending dev notes from Neon
  ├─ Builds non-AI candidates + optional Hybrid Gemini AI candidate (from written dev notes)
  ├─ Runs 60-board Champion-vs-Challenger duplicate-deal benchmark (swapped seats)
  ├─ Enforces 4 promotion safety gates before promoting in Neon
  ├─ Commits updated src/data/learnedPolicy.json to main with [skip render] (permanent backup)
  └─ Prunes telemetry older than 45 days / 5,000 rows (stays well within Neon 0.5 GB free tier)
```

---

## 2. Environment Variables & Secrets

### Render Web Service (`Environment`)
| Variable | Required | Purpose |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | Neon PostgreSQL **pooled** connection string (`-pooler`). |
| `GITHUB_TOKEN` | For UI trigger | Fine-grained GitHub PAT scoped to `rafati/Whist` with **Actions: Read & write**, **Contents: Read-only**, **Metadata: Read-only**. Powers **Run Optimizer Now** and live job status polling in Dev Sim Lab. |

### GitHub Repository (`Settings → Secrets and variables → Actions`)
| Secret | Required | Purpose |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | Same Neon PostgreSQL pooled connection string. |
| `GEMINI_API_KEY` | Optional | Enables Hybrid Gemini AI analysis of written developer feedback notes (`dev_feedback_notes`). If omitted, the job runs cleanly in pure non-AI mode. |

---

## 3. Using Dev Mode (`?dev=true`)

Append `?dev=true` to the app URL (e.g. `https://<your-render-url>/?dev=true`) to unlock developer controls:

### A. Leaving Written Feedback (`DevFeedbackModal`)
Available in **three places**:
1. **During live play**: Click the bottom-left **`📝 Dev Note`** pill (or open the table menu → **Dev Bot Feedback Note**).
2. **End of a round**: Click **`Dev Feedback`** inside the **Round Summary** modal before clicking *Deal Next Round*.
3. **End of a match**: Click **`Give Dev Feedback on Last Round / Match`** inside the **Game Over** modal before starting a new game.

Inside the modal you can:
* Choose the scope: **Trick / Move**, **Bidding**, **Whole Round**, or **Whole Game**.
* Visually inspect played tricks (mini-cards with suit/rank/seat/winner crown) or auction bids and click the exact trick, card, or bid.
* Pick a quick category tag (`Overbid`, `Underbid`, `Bad Lead`, `Bad Trump Play`, `Bad Discard`, `Missed Finesse`, `Great Play`, `Other`) and write a free-text note (English or Arabic).
* The server automatically enriches the saved note with all 4 seats' authoritative `initialHands` so the optimizer can replay the exact deal.

### B. Managing Policies & Viewing Results (`Dev Sim Lab`)
Open **Dev Sim Lab** from the Lobby header or table menu:
* **Policy History tab**:
  * Shows every promoted policy (`Live` / `Archived`), duplicate-deal benchmark scores, and plain-English parameter change explanations.
  * **Run Optimizer Now** (with optional **Dry Run** toggle) triggers GitHub Actions remotely.
  * Live job status banner auto-polls every 5 seconds while queued/running and auto-refreshes history when finished.
* **Dev Notes tab**:
  * Lists all submitted written notes (`Pending Next Run` / `Analyzed`) alongside the optimizer / Gemini response for each note.
* **Learned Policy & Bidding tab**:
  * Displays both the live **bidding thresholds** (`biddingMatrix` & `partnershipCoefficients`) and the live **card-play techniques** (`honorDiscardProtection`, `declarerTrumpDrawPower`, `unsupportedLeadPenalty`, `partnerVoidLeadPriority`, `finesseAggression`, `thirdHandHighMultiplier`, `secondHandLowMultiplier`) currently active at all tables.

---

## 4. Promotion Safety Gates

A candidate policy (whether non-AI or Gemini-proposed) is promoted **only** if it passes all 4 checks:
1. **Duplicate Win Rate** ≥ `53.0%` against the current Champion across 60 duplicate boards (each played twice with swapped seats).
2. **Net Points Differential** ≥ `+1` over the Champion.
3. **Zero Blunder Regression**: `candidateBlunders <= championBlunders` (partner overtrumps + dead trump leads).
4. **CasualBot Sanity Check** ≥ `55.0%` duplicate win rate.

---

## 5. API Endpoints

* `GET /api/bot-brain` — Active in-memory policy JSON.
* `GET /api/bot-brain/history` — Version timeline with plain-English changelogs and benchmark metrics.
* `POST /api/bot-brain/trigger-optimize` — Dispatches the GitHub Actions optimizer (`{ dryRun, boards }`).
* `GET /api/bot-brain/optimizer-status` — Returns latest GitHub Actions run status (`queued` / `in_progress` / `completed`).
* `POST /api/telemetry/dev-feedback` — Saves a written dev feedback note with server-enriched 4-hand snapshot.
* `GET /api/telemetry/dev-feedback` — Lists saved dev feedback notes (`?status=pending|analyzed&limit=50`).
