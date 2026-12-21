/**
 * Automated Non-AI Live Bot Optimizer (Option 1)
 *
 * Runs cleanly on GitHub Actions (cron) or locally:
 *   npm run optimize-live
 *   npx tsx scripts/optimize_bot_live.ts --dry-run --boards=40
 *
 * Pipeline:
 * 1. Connects to Neon PostgreSQL via DATABASE_URL (or local fallback)
 * 2. Loads active Champion policy + recent live match replays & human feedback
 * 3. Generates bounded candidate policies (empirical calibration + coordinate perturbations)
 * 4. Evaluates each candidate head-to-head against the Champion on duplicate deals
 *    (real live deals + fresh random deals, played twice with swapped seats)
 * 5. Promotes winner ONLY if it clears win-rate, net-points, zero-blunder, and CasualBot sanity gates
 * 6. Writes plain-English explanation + metrics to Neon bot_policies and src/data/learnedPolicy.json
 * 7. Prunes old telemetry rows to stay well within Neon's 0.5 GB free tier
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fork } from 'child_process';
import { pathToFileURL } from 'url';
import {
  BotPolicyData,
  explainPolicyDiff,
  getActiveBotPolicy,
  normalizeBotPolicy,
  saveBotPolicy,
  setActiveBotPolicy,
} from '../src/data/botPolicy.ts';
import {
  BotFeedbackRecord,
  DevFeedbackNoteRecord,
  getActiveBotPolicyFromDb,
  getBotFeedbackList,
  getMatchReplaysList,
  getTelemetryPool,
  initTelemetryDatabase,
  listDevFeedbackNotes,
  markDevFeedbackNotesAnalyzed,
  MatchReplayRecord,
  promoteBotPolicyInDb,
  pruneOldTelemetry,
  saveBotPolicyToDb,
} from '../src/services/telemetryDb.ts';
import { createInitialGameState, SEATS, startDealRound } from '../src/logic/gameLogic.ts';
import { BlunderTelemetry, simulateSingleRound } from '../src/logic/simulator.ts';
import { Card, GameState, Seat } from '../src/types.ts';

export interface LiveContractStats {
  count: number;
  made: number;
  makeRate: number;
}

export interface DuplicateEvalResult {
  candidateName: string;
  boardsEvaluated: number;
  candidateWins: number;
  championWins: number;
  ties: number;
  decisiveWinRate: number; // 0..100
  netPointsDiff: number;
  avgTricksDiff: number;
  candidatePartnerOvertrumps: number;
  candidateDeadTrumpLeads: number;
  championPartnerOvertrumps: number;
  championDeadTrumpLeads: number;
}

export interface PromotionGateConfig {
  minDuplicateWinRate: number; // e.g. 53.0
  minNetPointsDiff: number;    // e.g. 1
  minCasualWinRate: number;    // e.g. 55.0
  requireZeroBlunders: boolean;
}

export const DEFAULT_PROMOTION_GATE: PromotionGateConfig = {
  minDuplicateWinRate: 53.0,
  minNetPointsDiff: 1,
  minCasualWinRate: 55.0,
  requireZeroBlunders: true,
};

// Safe parameter bounds to prevent runaway drift
const BIDDING_HCP_BOUNDS: Record<string, { min: number; max: number }> = {
  '1_Suit': { min: 9.5, max: 11.5 },
  '1_NT': { min: 13.5, max: 15.5 },
  '2_Suit': { min: 13.5, max: 15.5 },
  '2_NT': { min: 15.5, max: 17.5 },
  '3_Suit': { min: 15.5, max: 17.5 },
  '3_NT': { min: 17.5, max: 19.5 },
};

const COEFF_BOUNDS: Record<keyof BotPolicyData['partnershipCoefficients'], { min: number; max: number }> = {
  fitBonus8Trumps: { min: 1.0, max: 2.5 },
  fitBonus9PlusTrumps: { min: 2.0, max: 3.8 },
  voidBonus: { min: 2.0, max: 3.8 },
  singletonBonus: { min: 1.2, max: 2.8 },
  doubletonBonus: { min: 0.4, max: 1.6 },
  supportRaiseMinHCP: { min: 6.5, max: 9.0 },
  biddingAggression: { min: 0.85, max: 1.6 },
  sacrificeWillingness: { min: 0.0, max: 2.0 },
};

const TACTICAL_BOUNDS: Record<keyof BotPolicyData['tacticalParameters'], { min: number; max: number }> = {
  finesseAggression: { min: 0.8, max: 2.5 },
  partnerVoidLeadPriority: { min: 1.0, max: 3.5 },
  declarerTrumpDrawPower: { min: 1.0, max: 3.0 },
  thirdHandHighMultiplier: { min: 0.8, max: 2.5 },
  secondHandLowMultiplier: { min: 0.8, max: 2.5 },
  honorDiscardProtection: { min: 1.0, max: 3.5 },
  unsupportedLeadPenalty: { min: 0.8, max: 3.0 },
};

function clamp(val: number, min: number, max: number): number {
  return Number(Math.min(max, Math.max(min, val)).toFixed(2));
}

function clonePolicy(p: BotPolicyData): BotPolicyData {
  return normalizeBotPolicy(JSON.parse(JSON.stringify(p)));
}

/**
 * Returns true if two policies have identical tunable parameters (bidding minHCP,
 * partnershipCoefficients, and tacticalParameters). Prevents evaluating or promoting
 * clamped no-op clones of the Champion (e.g., when a parameter is already at its floor/ceiling).
 */
export function policiesAreTunableEqual(a: BotPolicyData, b: BotPolicyData): boolean {
  const na = normalizeBotPolicy(a);
  const nb = normalizeBotPolicy(b);

  for (const key of Object.keys(BIDDING_HCP_BOUNDS)) {
    const va = na.biddingMatrix[key]?.minHCP;
    const vb = nb.biddingMatrix[key]?.minHCP;
    if (va !== vb) return false;
  }
  for (const key of Object.keys(COEFF_BOUNDS) as Array<keyof BotPolicyData['partnershipCoefficients']>) {
    if (na.partnershipCoefficients[key] !== nb.partnershipCoefficients[key]) return false;
  }
  for (const key of Object.keys(TACTICAL_BOUNDS) as Array<keyof BotPolicyData['tacticalParameters']>) {
    if (na.tacticalParameters[key] !== nb.tacticalParameters[key]) return false;
  }
  return true;
}

function cloneGameState(state: GameState): GameState {
  return JSON.parse(JSON.stringify(state));
}

function bumpPatchVersion(version: string): string {
  const parts = version.split('.').map((n) => parseInt(n, 10));
  const major = Number.isFinite(parts[0]) ? parts[0] : 3;
  const minor = Number.isFinite(parts[1]) ? parts[1] : 0;
  const patch = Number.isFinite(parts[2]) ? parts[2] + 1 : 1;
  return `${major}.${minor}.${patch}`;
}

/**
 * Computes empirical contract make rates from completed live SuperBot replays.
 */
export function analyzeLiveReplays(
  replays: MatchReplayRecord[],
  feedback: BotFeedbackRecord[]
): {
  validReplaysCount: number;
  contractStats: Record<string, LiveContractStats>;
  partnerShoes: number;
  partnerMedals: number;
} {
  const contractStats: Record<string, LiveContractStats> = {};
  let validReplaysCount = 0;

  for (const r of replays) {
    if (!r.contractLevel || !r.contractType || !r.declarer) continue;
    const totalTricks = (r.tricksWonTeamA || 0) + (r.tricksWonTeamB || 0);
    if (totalTricks < 13) continue; // Skip incomplete/abandoned hands

    validReplaysCount++;
    const key = `${r.contractLevel}_${r.contractType}`;
    if (!contractStats[key]) {
      contractStats[key] = { count: 0, made: 0, makeRate: 0 };
    }
    contractStats[key].count++;

    const declarerTeam = r.declarer === 'North' || r.declarer === 'South' ? 'TeamA' : 'TeamB';
    const tricksNeeded = 6 + r.contractLevel;
    const declarerTricks = declarerTeam === 'TeamA' ? r.tricksWonTeamA : r.tricksWonTeamB;
    if (declarerTricks >= tricksNeeded) {
      contractStats[key].made++;
    }
  }

  for (const key of Object.keys(contractStats)) {
    const entry = contractStats[key];
    entry.makeRate = entry.count > 0 ? entry.made / entry.count : 0;
  }

  let partnerShoes = 0;
  let partnerMedals = 0;
  for (const fb of feedback) {
    if (fb.isPartner && fb.sentiment === 'bad_move') partnerShoes++;
    if (fb.isPartner && fb.sentiment === 'good_move') partnerMedals++;
  }

  return { validReplaysCount, contractStats, partnerShoes, partnerMedals };
}

/**
 * Extracts valid 13-card-per-seat initial board states from live match replays
 * so candidates are tested on real deals people actually played.
 */
export function extractLiveBoardStates(replays: MatchReplayRecord[], maxBoards: number): GameState[] {
  const boards: GameState[] = [];
  for (const r of replays) {
    if (boards.length >= maxBoards) break;
    if (!r.initialHands) continue;
    const validHands = SEATS.every(
      (s: Seat) => Array.isArray(r.initialHands[s]) && r.initialHands[s].length === 13
    );
    if (!validHands) continue;

    const dealer: Seat = SEATS.includes(r.dealer) ? r.dealer : 'North';
    const base = createInitialGameState(dealer);
    const state = startDealRound(base, dealer);
    state.hands = {
      North: r.initialHands.North.map((c: Card) => ({ ...c })),
      West: r.initialHands.West.map((c: Card) => ({ ...c })),
      South: r.initialHands.South.map((c: Card) => ({ ...c })),
      East: r.initialHands.East.map((c: Card) => ({ ...c })),
    };
    boards.push(state);
  }
  return boards;
}

/**
 * Extracts valid 4-seat board states from pending dev feedback notes so flagged deals
 * are prioritized directly in the duplicate-deal evaluation set.
 */
export function extractDevNoteBoardStates(
  notes: DevFeedbackNoteRecord[],
  maxBoards: number
): GameState[] {
  const boards: GameState[] = [];
  for (const note of notes) {
    if (boards.length >= maxBoards) break;
    const hands = note.snapshot?.initialHands;
    if (!hands) continue;
    const validHands = SEATS.every(
      (s: Seat) => Array.isArray(hands[s]) && hands[s].length === 13
    );
    if (!validHands) continue;

    const dealer: Seat =
      note.snapshot?.dealer && SEATS.includes(note.snapshot.dealer) ? note.snapshot.dealer : 'North';
    const base = createInitialGameState(dealer);
    const state = startDealRound(base, dealer);
    state.hands = {
      North: hands.North.map((c: Card) => ({ ...c })),
      West: hands.West.map((c: Card) => ({ ...c })),
      South: hands.South.map((c: Card) => ({ ...c })),
      East: hands.East.map((c: Card) => ({ ...c })),
    };
    boards.push(state);
  }
  return boards;
}

/**
 * Builds a mixed evaluation board set: flagged dev-note deals + live deals + fresh deals.
 */
export function buildEvaluationBoards(
  replays: MatchReplayRecord[],
  totalBoards: number,
  devNotes: DevFeedbackNoteRecord[] = []
): {
  boards: GameState[];
  liveBoardsCount: number;
  devNoteBoardsCount: number;
} {
  const maxPriority = Math.floor(totalBoards / 2);
  const devBoards = extractDevNoteBoardStates(devNotes, Math.min(15, maxPriority));
  const remainingLiveSlots = Math.max(0, maxPriority - devBoards.length);
  const liveBoards = extractLiveBoardStates(replays, remainingLiveSlots);
  const boards: GameState[] = [...devBoards, ...liveBoards];

  while (boards.length < totalBoards) {
    const dealer = SEATS[boards.length % SEATS.length];
    let base = createInitialGameState(dealer);
    base = startDealRound(base, dealer);
    boards.push(base);
  }

  return {
    boards,
    liveBoardsCount: liveBoards.length,
    devNoteBoardsCount: devBoards.length,
  };
}

/**
 * Applies bounded non-AI tag adjustments when pending dev notes flag bidding OR card-play issues.
 */
export function buildDevTagCandidate(
  champion: BotPolicyData,
  devNotes: DevFeedbackNoteRecord[]
): BotPolicyData | null {
  let overbids = 0;
  let underbids = 0;
  let badDiscards = 0;
  let badTrumps = 0;
  let badLeads = 0;
  let missedFinesses = 0;

  for (const n of devNotes) {
    if (n.category === 'overbid') overbids++;
    if (n.category === 'underbid') underbids++;
    if (n.category === 'bad_discard') badDiscards++;
    if (n.category === 'bad_trump') badTrumps++;
    if (n.category === 'bad_lead') badLeads++;
    if (n.category === 'missed_finesse') missedFinesses++;
  }

  const candidate = clonePolicy(champion);
  let changed = false;

  if (overbids > 0 || underbids > 0) {
    const delta = overbids >= underbids ? 0.25 : -0.2;
    for (const key of Object.keys(candidate.biddingMatrix)) {
      const bound = BIDDING_HCP_BOUNDS[key];
      if (!bound) continue;
      const next = clamp(candidate.biddingMatrix[key].minHCP + delta, bound.min, bound.max);
      if (next !== candidate.biddingMatrix[key].minHCP) {
        candidate.biddingMatrix[key].minHCP = next;
        changed = true;
      }
    }
  }

  if (badDiscards > 0) {
    const next = clamp(
      candidate.tacticalParameters.honorDiscardProtection + 0.4,
      TACTICAL_BOUNDS.honorDiscardProtection.min,
      TACTICAL_BOUNDS.honorDiscardProtection.max
    );
    if (next !== candidate.tacticalParameters.honorDiscardProtection) {
      candidate.tacticalParameters.honorDiscardProtection = next;
      changed = true;
    }
  }

  if (badTrumps > 0) {
    const next = clamp(
      candidate.tacticalParameters.declarerTrumpDrawPower + 0.3,
      TACTICAL_BOUNDS.declarerTrumpDrawPower.min,
      TACTICAL_BOUNDS.declarerTrumpDrawPower.max
    );
    if (next !== candidate.tacticalParameters.declarerTrumpDrawPower) {
      candidate.tacticalParameters.declarerTrumpDrawPower = next;
      changed = true;
    }
  }

  if (badLeads > 0) {
    const nextLead = clamp(
      candidate.tacticalParameters.unsupportedLeadPenalty + 0.35,
      TACTICAL_BOUNDS.unsupportedLeadPenalty.min,
      TACTICAL_BOUNDS.unsupportedLeadPenalty.max
    );
    const nextVoid = clamp(
      candidate.tacticalParameters.partnerVoidLeadPriority + 0.2,
      TACTICAL_BOUNDS.partnerVoidLeadPriority.min,
      TACTICAL_BOUNDS.partnerVoidLeadPriority.max
    );
    if (
      nextLead !== candidate.tacticalParameters.unsupportedLeadPenalty ||
      nextVoid !== candidate.tacticalParameters.partnerVoidLeadPriority
    ) {
      candidate.tacticalParameters.unsupportedLeadPenalty = nextLead;
      candidate.tacticalParameters.partnerVoidLeadPriority = nextVoid;
      changed = true;
    }
  }

  if (missedFinesses > 0) {
    const next = clamp(
      candidate.tacticalParameters.finesseAggression + 0.25,
      TACTICAL_BOUNDS.finesseAggression.min,
      TACTICAL_BOUNDS.finesseAggression.max
    );
    if (next !== candidate.tacticalParameters.finesseAggression) {
      candidate.tacticalParameters.finesseAggression = next;
      changed = true;
    }
  }

  return changed ? candidate : null;
}

/**
 * Hybrid Gemini AI candidate synthesizer: reads written human dev notes + hand transcripts
 * and proposes bounded policy adjustments + per-note tactical diagnoses.
 * Always clamped within safe bounds and validated through the duplicate-deal gate.
 */
export async function synthesizeGeminiCandidateFromNotes(
  champion: BotPolicyData,
  devNotes: DevFeedbackNoteRecord[]
): Promise<{
  candidate: BotPolicyData | null;
  noteResponses: Map<string, string>;
  overallSummary: string | null;
}> {
  const noteResponses = new Map<string, string>();
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || devNotes.length === 0) {
    return { candidate: null, noteResponses, overallSummary: null };
  }

  try {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

    const compactNotes = devNotes.slice(0, 15).map((n) => {
      const initialHandsCompact = n.snapshot?.initialHands
        ? Object.fromEntries(
            SEATS.map((s) => [s, (n.snapshot.initialHands?.[s] || []).map((c: Card) => c.id).join(' ')])
          )
        : undefined;
      const tricksTranscript = (n.snapshot?.tricksHistory || []).map((t: any, i: number) => {
        const plays = (t.cards || []).map((p: any) => `${p.seat?.[0] || '?'}:${p.card?.id || '?'}`).join(' ');
        return `T${t.trickNumber || i + 1}(${t.ledSuit || '?'}): ${plays} -> ${t.winner || '?'}`;
      });
      return {
        id: n.id,
        roundNumber: n.roundNumber,
        scope: n.scope,
        category: n.category,
        targetSeat: n.targetSeat,
        flaggedTrickNumber: n.isCurrentTrick ? 'live' : n.trickIndex != null ? n.trickIndex + 1 : null,
        selectedCardId: n.selectedCardId,
        selectedBidIndex: n.selectedBidIndex != null ? n.selectedBidIndex + 1 : null,
        noteText: n.noteText,
        contract: n.snapshot?.contractLevel
          ? `${n.snapshot.contractLevel} ${n.snapshot.contractType} (Trump: ${n.snapshot.trumpSuit}, Declarer: ${n.snapshot.declarer})`
          : 'Bidding',
        initialHands: initialHandsCompact,
        auction: (n.snapshot?.auctionHistory || []).map(
          (b: any) => `${b.seat}:${b.type === 'pass' ? 'Pass' : `${b.level}${b.contractType}`}`
        ),
        fullTricksTranscript: tricksTranscript,
      };
    });

    const prompt = `You are a Tarneeb / Whist 400 AI Strategy Engineer.
A human developer left written feedback notes on recent live games played by SuperBot.
IMPORTANT: Both BIDDING and CARD-PLAY TECHNIQUES are live-tunable via policy parameters!
- Bidding: biddingMatrix minHCP, partnershipCoefficients
- Card-Play Techniques (tacticalParameters):
  * honorDiscardProtection (1.0..3.5): higher protects A-K suits, Kings, and Queens from being discarded
  * declarerTrumpDrawPower (1.0..3.0): higher makes declarer & partner draw opponent trumps earlier to prevent ruffs
  * unsupportedLeadPenalty (0.8..3.0): higher avoids leading weak unsupported side suits as defender
  * partnerVoidLeadPriority (1.0..3.5): higher prioritizes short-suit / partner-void ruff leads on defense
  * finesseAggression (0.8..2.5): higher leads low toward tenaces / working suits before cashing
  * thirdHandHighMultiplier (0.8..2.5): higher plays stronger 3rd-hand honors
  * secondHandLowMultiplier (0.8..2.5): higher enforces strict 2nd-hand ducking

Current Champion Policy (active tunable parameters):
${JSON.stringify(
  {
    biddingMatrix: Object.fromEntries(
      Object.entries(champion.biddingMatrix).map(([k, v]) => [k, { minHCP: v.minHCP, minSuitLength: v.minSuitLength }])
    ),
    partnershipCoefficients: champion.partnershipCoefficients,
    tacticalParameters: champion.tacticalParameters,
  },
  null,
  2
)}

Human Dev Feedback Notes (treat category like bad_discard/bad_lead/bad_trump/overbid as criticism of a mistake):
${JSON.stringify(compactNotes, null, 2)}

Task:
1. For each note, write a concise 1-2 sentence response explaining which live parameter(s) (bidding or card-play tacticalParameters) you adjusted to address it, or if it additionally needs a code-level rule change in superBot.ts.
2. Propose targeted, conservative adjustments to biddingMatrix minHCP, partnershipCoefficients, and/or tacticalParameters.

Return ONLY valid JSON:
{
  "overallSummary": "1-2 sentence summary of what you learned from the dev notes",
  "biddingMinHcpUpdates": { "1_Suit": number, "1_NT": number, "2_Suit": number, "2_NT": number, "3_Suit": number, "3_NT": number },
  "partnershipCoefficientsUpdates": { "fitBonus8Trumps": number, "fitBonus9PlusTrumps": number, "voidBonus": number, "singletonBonus": number, "doubletonBonus": number, "supportRaiseMinHCP": number, "biddingAggression": number, "sacrificeWillingness": number },
  "tacticalParametersUpdates": { "honorDiscardProtection": number, "declarerTrumpDrawPower": number, "unsupportedLeadPenalty": number, "partnerVoidLeadPriority": number, "finesseAggression": number, "thirdHandHighMultiplier": number, "secondHandLowMultiplier": number },
  "noteResponses": [
    { "id": "exact note id", "response": "1-2 sentence plain-English reply to the developer" }
  ]
}`;

    const aiRes = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
      },
    });

    let raw = (aiRes.text || '').trim();
    raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(raw);

    const candidate = clonePolicy(champion);
    let changed = false;

    if (parsed.biddingMinHcpUpdates && typeof parsed.biddingMinHcpUpdates === 'object') {
      for (const [key, val] of Object.entries(parsed.biddingMinHcpUpdates)) {
        const bound = BIDDING_HCP_BOUNDS[key];
        if (bound && typeof val === 'number' && Number.isFinite(val) && candidate.biddingMatrix[key]) {
          const clamped = clamp(val, bound.min, bound.max);
          if (clamped !== candidate.biddingMatrix[key].minHCP) {
            candidate.biddingMatrix[key].minHCP = clamped;
            changed = true;
          }
        }
      }
    }

    if (parsed.partnershipCoefficientsUpdates && typeof parsed.partnershipCoefficientsUpdates === 'object') {
      for (const [key, val] of Object.entries(parsed.partnershipCoefficientsUpdates)) {
        const k = key as keyof BotPolicyData['partnershipCoefficients'];
        const bound = COEFF_BOUNDS[k];
        if (bound && typeof val === 'number' && Number.isFinite(val)) {
          const clamped = clamp(val, bound.min, bound.max);
          if (clamped !== candidate.partnershipCoefficients[k]) {
            candidate.partnershipCoefficients[k] = clamped;
            changed = true;
          }
        }
      }
    }

    if (parsed.tacticalParametersUpdates && typeof parsed.tacticalParametersUpdates === 'object') {
      for (const [key, val] of Object.entries(parsed.tacticalParametersUpdates)) {
        const k = key as keyof BotPolicyData['tacticalParameters'];
        const bound = TACTICAL_BOUNDS[k];
        if (bound && typeof val === 'number' && Number.isFinite(val)) {
          const clamped = clamp(val, bound.min, bound.max);
          if (clamped !== candidate.tacticalParameters[k]) {
            candidate.tacticalParameters[k] = clamped;
            changed = true;
          }
        }
      }
    }

    if (Array.isArray(parsed.noteResponses)) {
      for (const item of parsed.noteResponses) {
        if (item?.id && typeof item.response === 'string') {
          noteResponses.set(item.id, item.response.trim());
        }
      }
    }

    return {
      candidate: changed ? candidate : null,
      noteResponses,
      overallSummary: typeof parsed.overallSummary === 'string' ? parsed.overallSummary.trim() : null,
    };
  } catch (err) {
    console.warn('⚠️ [Gemini Hybrid] Could not synthesize candidate from dev notes, continuing in non-AI mode:', err);
    return { candidate: null, noteResponses, overallSummary: null };
  }
}

/**
 * Generates bounded candidate policies from the Champion + live telemetry statistics.
 */
export function buildCandidatePolicies(
  champion: BotPolicyData,
  contractStats: Record<string, LiveContractStats>
): Array<{ name: string; policy: BotPolicyData }> {
  const candidates: Array<{ name: string; policy: BotPolicyData }> = [];

  // 1. Live Empirical Calibration candidate (EMA-style clamped adjustment from real make rates)
  const calibrated = clonePolicy(champion);
  let calibrationChanged = false;
  for (const key of Object.keys(calibrated.biddingMatrix)) {
    const stat = contractStats[key];
    const bound = BIDDING_HCP_BOUNDS[key];
    if (!stat || stat.count < 3 || !bound) continue;

    const entry = calibrated.biddingMatrix[key];
    entry.empiricalWinRate = Number((entry.empiricalWinRate * 0.85 + stat.makeRate * 0.15).toFixed(3));
    if (stat.makeRate < 0.68) {
      const nextHcp = clamp(entry.minHCP + 0.25, bound.min, bound.max);
      if (nextHcp !== entry.minHCP) {
        entry.minHCP = nextHcp;
        calibrationChanged = true;
      }
    } else if (stat.makeRate > 0.84) {
      const nextHcp = clamp(entry.minHCP - 0.2, bound.min, bound.max);
      if (nextHcp !== entry.minHCP) {
        entry.minHCP = nextHcp;
        calibrationChanged = true;
      }
    }
  }
  if (calibrationChanged) {
    candidates.push({ name: 'live_empirical_calibration', policy: calibrated });
  }

  // 2. Slightly tighter Suit bidding (reduces -set penalties on 2_Suit / 3_Suit)
  const tighterSuit = clonePolicy(champion);
  tighterSuit.biddingMatrix['2_Suit'].minHCP = clamp(
    tighterSuit.biddingMatrix['2_Suit'].minHCP + 0.3,
    BIDDING_HCP_BOUNDS['2_Suit'].min,
    BIDDING_HCP_BOUNDS['2_Suit'].max
  );
  tighterSuit.biddingMatrix['3_Suit'].minHCP = clamp(
    tighterSuit.biddingMatrix['3_Suit'].minHCP + 0.3,
    BIDDING_HCP_BOUNDS['3_Suit'].min,
    BIDDING_HCP_BOUNDS['3_Suit'].max
  );
  candidates.push({ name: 'tighter_high_suit_bids', policy: tighterSuit });

  // 3. Slightly more aggressive 1-level Suit / NT capture
  const assertiveOpening = clonePolicy(champion);
  assertiveOpening.biddingMatrix['1_Suit'].minHCP = clamp(
    assertiveOpening.biddingMatrix['1_Suit'].minHCP - 0.25,
    BIDDING_HCP_BOUNDS['1_Suit'].min,
    BIDDING_HCP_BOUNDS['1_Suit'].max
  );
  assertiveOpening.biddingMatrix['1_NT'].minHCP = clamp(
    assertiveOpening.biddingMatrix['1_NT'].minHCP - 0.25,
    BIDDING_HCP_BOUNDS['1_NT'].min,
    BIDDING_HCP_BOUNDS['1_NT'].max
  );
  candidates.push({ name: 'assertive_opening_bids', policy: assertiveOpening });

  // 4. Stronger trump-fit valuation
  const strongerFit = clonePolicy(champion);
  strongerFit.partnershipCoefficients.fitBonus8Trumps = clamp(
    strongerFit.partnershipCoefficients.fitBonus8Trumps + 0.15,
    COEFF_BOUNDS.fitBonus8Trumps.min,
    COEFF_BOUNDS.fitBonus8Trumps.max
  );
  strongerFit.partnershipCoefficients.fitBonus9PlusTrumps = clamp(
    strongerFit.partnershipCoefficients.fitBonus9PlusTrumps + 0.15,
    COEFF_BOUNDS.fitBonus9PlusTrumps.min,
    COEFF_BOUNDS.fitBonus9PlusTrumps.max
  );
  candidates.push({ name: 'stronger_trump_fit_bonus', policy: strongerFit });

  // 5. More conservative distribution points (reduces overbidding shapely weak hands)
  const conservativeDist = clonePolicy(champion);
  conservativeDist.partnershipCoefficients.voidBonus = clamp(
    conservativeDist.partnershipCoefficients.voidBonus - 0.2,
    COEFF_BOUNDS.voidBonus.min,
    COEFF_BOUNDS.voidBonus.max
  );
  conservativeDist.partnershipCoefficients.singletonBonus = clamp(
    conservativeDist.partnershipCoefficients.singletonBonus - 0.15,
    COEFF_BOUNDS.singletonBonus.min,
    COEFF_BOUNDS.singletonBonus.max
  );
  candidates.push({ name: 'conservative_distribution_points', policy: conservativeDist });

  // 6. Tighter NT thresholds (protects against -6 / -8 NT sets)
  const tighterNT = clonePolicy(champion);
  tighterNT.biddingMatrix['2_NT'].minHCP = clamp(
    tighterNT.biddingMatrix['2_NT'].minHCP + 0.3,
    BIDDING_HCP_BOUNDS['2_NT'].min,
    BIDDING_HCP_BOUNDS['2_NT'].max
  );
  tighterNT.biddingMatrix['3_NT'].minHCP = clamp(
    tighterNT.biddingMatrix['3_NT'].minHCP + 0.3,
    BIDDING_HCP_BOUNDS['3_NT'].min,
    BIDDING_HCP_BOUNDS['3_NT'].max
  );
  candidates.push({ name: 'tighter_nt_thresholds', policy: tighterNT });

  // 7. [Card Play] Stronger honor discard protection & 2nd-hand discipline
  const protectHonors = clonePolicy(champion);
  protectHonors.tacticalParameters.honorDiscardProtection = clamp(
    protectHonors.tacticalParameters.honorDiscardProtection + 0.4,
    TACTICAL_BOUNDS.honorDiscardProtection.min,
    TACTICAL_BOUNDS.honorDiscardProtection.max
  );
  protectHonors.tacticalParameters.secondHandLowMultiplier = clamp(
    protectHonors.tacticalParameters.secondHandLowMultiplier + 0.2,
    TACTICAL_BOUNDS.secondHandLowMultiplier.min,
    TACTICAL_BOUNDS.secondHandLowMultiplier.max
  );
  candidates.push({ name: 'cardplay_honor_protection', policy: protectHonors });

  // 8. [Card Play] More assertive declarer & partner trump extraction
  const drawTrumps = clonePolicy(champion);
  drawTrumps.tacticalParameters.declarerTrumpDrawPower = clamp(
    drawTrumps.tacticalParameters.declarerTrumpDrawPower + 0.35,
    TACTICAL_BOUNDS.declarerTrumpDrawPower.min,
    TACTICAL_BOUNDS.declarerTrumpDrawPower.max
  );
  candidates.push({ name: 'cardplay_trump_extraction', policy: drawTrumps });

  // 9. [Card Play] Disciplined defensive leads (avoid weak unsupported leads, favor ruff leads)
  const disciplinedLeads = clonePolicy(champion);
  disciplinedLeads.tacticalParameters.unsupportedLeadPenalty = clamp(
    disciplinedLeads.tacticalParameters.unsupportedLeadPenalty + 0.35,
    TACTICAL_BOUNDS.unsupportedLeadPenalty.min,
    TACTICAL_BOUNDS.unsupportedLeadPenalty.max
  );
  disciplinedLeads.tacticalParameters.partnerVoidLeadPriority = clamp(
    disciplinedLeads.tacticalParameters.partnerVoidLeadPriority + 0.25,
    TACTICAL_BOUNDS.partnerVoidLeadPriority.min,
    TACTICAL_BOUNDS.partnerVoidLeadPriority.max
  );
  candidates.push({ name: 'cardplay_defensive_leads', policy: disciplinedLeads });

  // 10. [Bidding] Assertive bidding style (captures more playable contracts)
  const assertiveStyle = clonePolicy(champion);
  assertiveStyle.partnershipCoefficients.biddingAggression = clamp(
    (assertiveStyle.partnershipCoefficients.biddingAggression ?? 1.15) + 0.15,
    COEFF_BOUNDS.biddingAggression.min,
    COEFF_BOUNDS.biddingAggression.max
  );
  candidates.push({ name: 'assertive_bidding_style', policy: assertiveStyle });

  // 11. [Bidding] Tactical Suit sacrifice defense against big opponent NT / match-winning bids
  const sacrificeDefense = clonePolicy(champion);
  sacrificeDefense.partnershipCoefficients.sacrificeWillingness = clamp(
    (sacrificeDefense.partnershipCoefficients.sacrificeWillingness ?? 1.0) + 0.3,
    COEFF_BOUNDS.sacrificeWillingness.min,
    COEFF_BOUNDS.sacrificeWillingness.max
  );
  candidates.push({ name: 'tactical_sacrifice_defense', policy: sacrificeDefense });

  // Filter out any candidate that clamped to an exact clone of the Champion (no-op)
  return candidates.filter((c) => !policiesAreTunableEqual(c.policy, champion));
}

/**
 * Plays Candidate vs. Champion head-to-head on identical duplicate boards (swapped seats).
 */
export function evaluateCandidateVsChampion(
  candidateName: string,
  candidate: BotPolicyData,
  champion: BotPolicyData,
  boards: GameState[]
): DuplicateEvalResult {
  let candidateWins = 0;
  let championWins = 0;
  let ties = 0;
  let totalCandPointsNS = 0;
  let totalChampPointsNS = 0;
  let totalCandTricksNS = 0;
  let totalChampTricksNS = 0;
  let candOvertrumps = 0;
  let candDeadTrumps = 0;
  let champOvertrumps = 0;
  let champDeadTrumps = 0;

  for (const baseBoard of boards) {
    // Run A: Candidate plays TeamA (NS), Champion plays TeamB (EW)
    const telA: BlunderTelemetry = {
      teamAPartnerOvertrumps: 0,
      teamBPartnerOvertrumps: 0,
      teamADeadTrumpLeads: 0,
      teamBDeadTrumpLeads: 0,
    };
    const resA = simulateSingleRound(cloneGameState(baseBoard), 'super', 'super', telA, {
      teamA: candidate,
      teamB: champion,
    });
    const scoreA = resA.roundScores[resA.roundScores.length - 1];
    candOvertrumps += telA.teamAPartnerOvertrumps;
    candDeadTrumps += telA.teamADeadTrumpLeads;
    champOvertrumps += telA.teamBPartnerOvertrumps;
    champDeadTrumps += telA.teamBDeadTrumpLeads;

    // Run B: Champion plays TeamA (NS), Candidate plays TeamB (EW)
    const telB: BlunderTelemetry = {
      teamAPartnerOvertrumps: 0,
      teamBPartnerOvertrumps: 0,
      teamADeadTrumpLeads: 0,
      teamBDeadTrumpLeads: 0,
    };
    const resB = simulateSingleRound(cloneGameState(baseBoard), 'super', 'super', telB, {
      teamA: champion,
      teamB: candidate,
    });
    const scoreB = resB.roundScores[resB.roundScores.length - 1];
    candOvertrumps += telB.teamBPartnerOvertrumps;
    candDeadTrumps += telB.teamBDeadTrumpLeads;
    champOvertrumps += telB.teamAPartnerOvertrumps;
    champDeadTrumps += telB.teamADeadTrumpLeads;

    const candTricksNS = resA.teamTricksWon.TeamA;
    const champTricksNS = resB.teamTricksWon.TeamA;
    totalCandTricksNS += candTricksNS;
    totalChampTricksNS += champTricksNS;

    const candDeltaNS =
      scoreA.contractTeam === 'TeamA' ? scoreA.scoreDeltaBidTeam : scoreA.scoreDeltaDefTeam;
    const champDeltaNS =
      scoreB.contractTeam === 'TeamA' ? scoreB.scoreDeltaBidTeam : scoreB.scoreDeltaDefTeam;

    totalCandPointsNS += candDeltaNS;
    totalChampPointsNS += champDeltaNS;

    if (candDeltaNS > champDeltaNS || (candDeltaNS === champDeltaNS && candTricksNS > champTricksNS)) {
      candidateWins++;
    } else if (champDeltaNS > candDeltaNS || (candDeltaNS === champDeltaNS && champTricksNS > candTricksNS)) {
      championWins++;
    } else {
      ties++;
    }
  }

  const decisive = candidateWins + championWins;
  const decisiveWinRate = decisive > 0 ? Number(((candidateWins / decisive) * 100).toFixed(1)) : 50.0;

  return {
    candidateName,
    boardsEvaluated: boards.length,
    candidateWins,
    championWins,
    ties,
    decisiveWinRate,
    netPointsDiff: totalCandPointsNS - totalChampPointsNS,
    avgTricksDiff: Number(((totalCandTricksNS - totalChampTricksNS) / Math.max(1, boards.length)).toFixed(3)),
    candidatePartnerOvertrumps: candOvertrumps,
    candidateDeadTrumpLeads: candDeadTrumps,
    championPartnerOvertrumps: champOvertrumps,
    championDeadTrumpLeads: champDeadTrumps,
  };
}

/**
 * Sanity check: ensures a candidate policy still decisively beats CasualBot on duplicate boards.
 */
export function evaluateCandidateVsCasual(candidate: BotPolicyData, boards: GameState[]): number {
  let superWins = 0;
  let casualWins = 0;
  for (const baseBoard of boards) {
    const resA = simulateSingleRound(cloneGameState(baseBoard), 'super', 'casual', undefined, {
      teamA: candidate,
    });
    const scoreA = resA.roundScores[resA.roundScores.length - 1];

    const resB = simulateSingleRound(cloneGameState(baseBoard), 'casual', 'super', undefined, {
      teamB: candidate,
    });
    const scoreB = resB.roundScores[resB.roundScores.length - 1];

    const superDeltaNS =
      scoreA.contractTeam === 'TeamA' ? scoreA.scoreDeltaBidTeam : scoreA.scoreDeltaDefTeam;
    const casualDeltaNS =
      scoreB.contractTeam === 'TeamA' ? scoreB.scoreDeltaBidTeam : scoreB.scoreDeltaDefTeam;

    if (superDeltaNS > casualDeltaNS || (superDeltaNS === casualDeltaNS && resA.teamTricksWon.TeamA > resB.teamTricksWon.TeamA)) {
      superWins++;
    } else if (casualDeltaNS > superDeltaNS || (superDeltaNS === casualDeltaNS && resB.teamTricksWon.TeamA > resA.teamTricksWon.TeamA)) {
      casualWins++;
    }
  }
  const decisive = superWins + casualWins;
  return decisive > 0 ? Number(((superWins / decisive) * 100).toFixed(1)) : 50.0;
}

export function shouldPromoteCandidate(
  evalRes: DuplicateEvalResult,
  casualWinRate: number,
  gate: PromotionGateConfig = DEFAULT_PROMOTION_GATE
): { promote: boolean; reason: string } {
  const candBlunders = evalRes.candidatePartnerOvertrumps + evalRes.candidateDeadTrumpLeads;
  const champBlunders = evalRes.championPartnerOvertrumps + evalRes.championDeadTrumpLeads;

  if (gate.requireZeroBlunders && candBlunders > champBlunders) {
    return {
      promote: false,
      reason: `Rejected: tactical blunder regression (candidate=${candBlunders} > champion=${champBlunders}).`,
    };
  }
  if (evalRes.decisiveWinRate < gate.minDuplicateWinRate) {
    return {
      promote: false,
      reason: `Rejected: duplicate win rate ${evalRes.decisiveWinRate}% < ${gate.minDuplicateWinRate}% threshold.`,
    };
  }
  if (evalRes.netPointsDiff < gate.minNetPointsDiff) {
    return {
      promote: false,
      reason: `Rejected: net points differential ${evalRes.netPointsDiff} < +${gate.minNetPointsDiff} threshold.`,
    };
  }
  if (casualWinRate < gate.minCasualWinRate) {
    return {
      promote: false,
      reason: `Rejected: CasualBot sanity check ${casualWinRate}% < ${gate.minCasualWinRate}% threshold.`,
    };
  }
  return {
    promote: true,
    reason: `Approved: ${evalRes.decisiveWinRate}% duplicate win rate (+${evalRes.netPointsDiff} net pts, ${casualWinRate}% vs Casual, blunders ${candBlunders} <= ${champBlunders}).`,
  };
}

/**
 * Evaluates all candidates in parallel across available CPU cores (e.g., 4 cores on GitHub Actions)
 * using child_process.fork workers. Produces 100% identical results to sequential evaluation,
 * with automatic sequential fallback if workers cannot be spawned.
 */
export async function evaluateCandidatesInParallel(
  candidates: Array<{ name: string; policy: BotPolicyData }>,
  champion: BotPolicyData,
  boards: GameState[],
  onResult?: (cand: { name: string; policy: BotPolicyData }, evalRes: DuplicateEvalResult) => void
): Promise<Array<{ name: string; policy: BotPolicyData; evalRes: DuplicateEvalResult }>> {
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const workerCount = Math.min(candidates.length, Math.max(1, Math.min(8, cpuCount)));

  if (workerCount <= 1 || !process.argv[1]) {
    return candidates.map((cand) => {
      const evalRes = evaluateCandidateVsChampion(cand.name, cand.policy, champion, boards);
      onResult?.(cand, evalRes);
      return { ...cand, evalRes };
    });
  }

  const scriptPath = path.resolve(process.argv[1]);
  const results: Array<{ name: string; policy: BotPolicyData; evalRes: DuplicateEvalResult }> = new Array(
    candidates.length
  );

  let nextIdx = 0;

  const runWorker = () =>
    new Promise<void>((resolve, reject) => {
      const child = fork(scriptPath, ['--eval-worker'], {
        execArgv: process.execArgv.filter((arg) => !arg.startsWith('--inspect')),
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });

      let initialized = false;

      const assignNext = () => {
        if (nextIdx >= candidates.length) {
          child.send({ type: 'shutdown' });
          return;
        }
        const idx = nextIdx++;
        const cand = candidates[idx];
        child.send({ type: 'eval', index: idx, candidateName: cand.name, candidate: cand.policy });
      };

      child.on('message', (msg: any) => {
        if (msg?.type === 'ready') {
          if (!initialized) {
            initialized = true;
            child.send({ type: 'init', champion, boards });
          }
          return;
        }
        if (msg?.type === 'inited') {
          assignNext();
          return;
        }
        if (msg?.type === 'result') {
          const idx = msg.index as number;
          const cand = candidates[idx];
          const evalRes = msg.evalRes as DuplicateEvalResult;
          results[idx] = { ...cand, evalRes };
          onResult?.(cand, evalRes);
          assignNext();
          return;
        }
        if (msg?.type === 'error') {
          child.kill();
          reject(new Error(msg.message || 'Eval worker error'));
        }
      });

      child.on('error', (err) => reject(err));
      child.on('exit', (code) => {
        if (code === 0 || nextIdx >= candidates.length) {
          resolve();
        } else {
          reject(new Error(`Eval worker exited with code ${code}`));
        }
      });
    });

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
  } catch (err) {
    console.warn('⚠️ Parallel worker pool fell back to sequential evaluation:', err);
    return candidates.map((cand) => {
      const evalRes = evaluateCandidateVsChampion(cand.name, cand.policy, champion, boards);
      onResult?.(cand, evalRes);
      return { ...cand, evalRes };
    });
  }
}

function runEvalWorkerLoop() {
  let champion: BotPolicyData | null = null;
  let boards: GameState[] = [];

  process.on('message', (msg: any) => {
    try {
      if (msg?.type === 'init') {
        champion = normalizeBotPolicy(msg.champion);
        boards = msg.boards || [];
        process.send?.({ type: 'inited' });
        return;
      }
      if (msg?.type === 'eval' && champion) {
        const evalRes = evaluateCandidateVsChampion(
          msg.candidateName,
          normalizeBotPolicy(msg.candidate),
          champion,
          boards
        );
        process.send?.({ type: 'result', index: msg.index, evalRes });
        return;
      }
      if (msg?.type === 'shutdown') {
        process.exit(0);
      }
    } catch (err: any) {
      process.send?.({ type: 'error', message: err?.message || String(err) });
      process.exit(1);
    }
  });

  process.send?.({ type: 'ready' });
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const skipPrune = args.includes('--skip-prune');
  const boardsArg = args.find((a) => a.startsWith('--boards='));
  const totalBoards = boardsArg ? Math.max(10, parseInt(boardsArg.split('=')[1], 10) || 60) : 60;

  console.log('\n============================================================');
  console.log(`🧠 AUTOMATED NON-AI LIVE BOT OPTIMIZER (${dryRun ? 'DRY RUN' : 'LIVE MODE'})`);
  console.log('============================================================\n');

  const connectedToDb = await initTelemetryDatabase();

  // Load Champion policy (DB first, fallback to local learnedPolicy.json)
  const dbChampion = connectedToDb ? await getActiveBotPolicyFromDb() : null;
  const champion = dbChampion ? normalizeBotPolicy(dbChampion) : getActiveBotPolicy();
  setActiveBotPolicy(champion);
  console.log(`🏆 Current Champion: v${champion.version} (source: ${dbChampion ? 'Neon PostgreSQL' : 'local learnedPolicy.json'})`);

  // Fetch recent live replays, throwable feedback & pending dev written notes
  const replays = await getMatchReplaysList(500);
  const feedback = await getBotFeedbackList({ limit: 500 });
  const pendingDevNotes = await listDevFeedbackNotes({ status: 'pending', limit: 30 });
  const liveSummary = analyzeLiveReplays(replays, feedback);
  console.log(
    `📊 Live Telemetry: ${liveSummary.validReplaysCount} completed hands analyzed, ${feedback.length} feedback events (${liveSummary.partnerShoes} partner shoes, ${liveSummary.partnerMedals} partner medals), ${pendingDevNotes.length} pending dev note(s).`
  );

  // Build mixed duplicate evaluation board set (flagged dev-note deals + live deals + fresh deals)
  const { boards, liveBoardsCount, devNoteBoardsCount } = buildEvaluationBoards(
    replays,
    totalBoards,
    pendingDevNotes
  );
  const freshBoardsCount = boards.length - liveBoardsCount - devNoteBoardsCount;
  console.log(
    `🃏 Evaluation Set: ${boards.length} duplicate boards (${devNoteBoardsCount} dev-flagged + ${liveBoardsCount} live + ${freshBoardsCount} fresh random).\n`
  );

  // Generate non-AI candidates + optional dev-tag & Hybrid Gemini candidates (excluding no-op clones)
  const candidates = buildCandidatePolicies(champion, liveSummary.contractStats);
  const devTagCand = buildDevTagCandidate(champion, pendingDevNotes);
  if (devTagCand && !policiesAreTunableEqual(devTagCand, champion)) {
    candidates.unshift({ name: 'dev_feedback_tag_adjustment', policy: devTagCand });
  }

  const geminiSynthesis = await synthesizeGeminiCandidateFromNotes(champion, pendingDevNotes);
  if (geminiSynthesis.candidate && !policiesAreTunableEqual(geminiSynthesis.candidate, champion)) {
    console.log(`✨ [Gemini Hybrid] Proposed candidate from ${pendingDevNotes.length} dev note(s): ${geminiSynthesis.overallSummary || 'parameter refinement'}`);
    candidates.unshift({ name: 'gemini_dev_feedback_candidate', policy: geminiSynthesis.candidate });
  } else if (pendingDevNotes.length > 0 && !process.env.GEMINI_API_KEY) {
    console.log(`ℹ️  [Gemini Hybrid] ${pendingDevNotes.length} pending dev note(s) found; GEMINI_API_KEY not set, running non-AI candidates + flagged-deal benchmarking.`);
  }
  const evalStartMs = Date.now();
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const activeWorkers = Math.min(candidates.length, Math.max(1, Math.min(8, cpuCount)));
  console.log(`⚡ Evaluating ${candidates.length} candidates across ${activeWorkers} parallel worker(s)...\n`);

  const evaluated = await evaluateCandidatesInParallel(candidates, champion, boards, (cand, evalRes) => {
    console.log(
      `  • ${cand.name.padEnd(34)} | Dup Win: ${evalRes.decisiveWinRate.toFixed(1)}% (${evalRes.candidateWins}W-${evalRes.championWins}L-${evalRes.ties}T) | Net Pts: ${evalRes.netPointsDiff >= 0 ? '+' : ''}${evalRes.netPointsDiff} | Blunders: ${evalRes.candidatePartnerOvertrumps + evalRes.candidateDeadTrumpLeads}`
    );
  });

  let bestCandidate: { name: string; policy: BotPolicyData; evalRes: DuplicateEvalResult } | null = null;
  for (const item of evaluated) {
    if (
      !bestCandidate ||
      item.evalRes.decisiveWinRate > bestCandidate.evalRes.decisiveWinRate ||
      (item.evalRes.decisiveWinRate === bestCandidate.evalRes.decisiveWinRate &&
        item.evalRes.netPointsDiff > bestCandidate.evalRes.netPointsDiff)
    ) {
      bestCandidate = item;
    }
  }
  console.log(`\n⏱️  Evaluation finished in ${((Date.now() - evalStartMs) / 1000).toFixed(1)}s.`);

  let promoted = false;
  let promotedVersion: string | null = null;
  if (bestCandidate) {
    console.log(`\n🔎 Top Candidate: ${bestCandidate.name} (${bestCandidate.evalRes.decisiveWinRate}% dup win, ${bestCandidate.evalRes.netPointsDiff >= 0 ? '+' : ''}${bestCandidate.evalRes.netPointsDiff} pts)`);
    const sanityBoards = boards.slice(0, Math.min(24, boards.length));
    const casualWinRate = evaluateCandidateVsCasual(bestCandidate.policy, sanityBoards);
    console.log(`🧪 CasualBot Sanity Check: ${casualWinRate}% duplicate win rate (${sanityBoards.length} boards)`);

    const gateDecision = shouldPromoteCandidate(bestCandidate.evalRes, casualWinRate);
    console.log(`🚦 Promotion Gate: ${gateDecision.reason}`);

    if (gateDecision.promote) {
      const nextVersion = bumpPatchVersion(champion.version);
      const changes = explainPolicyDiff(champion, bestCandidate.policy, liveSummary.contractStats);
      const candBlunders =
        bestCandidate.evalRes.candidatePartnerOvertrumps + bestCandidate.evalRes.candidateDeadTrumpLeads;
      const champBlunders =
        bestCandidate.evalRes.championPartnerOvertrumps + bestCandidate.evalRes.championDeadTrumpLeads;
      const blunderLabel =
        candBlunders === 0 ? '0 blunders' : `blunders ${candBlunders} <= ${champBlunders}`;
      const summaryText = `Promoted v${nextVersion} over v${champion.version} (${bestCandidate.name}): won ${bestCandidate.evalRes.decisiveWinRate}% of duplicate boards (+${bestCandidate.evalRes.netPointsDiff} net pts, ${blunderLabel}) across ${boards.length} boards (${liveBoardsCount} live + ${freshBoardsCount} fresh).`;

      const promotedPolicy: BotPolicyData = normalizeBotPolicy({
        ...bestCandidate.policy,
        version: nextVersion,
        lastUpdated: new Date().toISOString(),
        totalSimulatedHands: champion.totalSimulatedHands + boards.length * 2,
        totalMatchesTrained: champion.totalMatchesTrained + Math.max(1, Math.round(boards.length / 4)),
        lastChangeSummary: {
          previousVersion: champion.version,
          summary: summaryText,
          changes,
          benchmark: {
            duplicateWinRate: bestCandidate.evalRes.decisiveWinRate,
            netPointsDiff: bestCandidate.evalRes.netPointsDiff,
            boardsEvaluated: boards.length,
            liveHandsAnalyzed: liveSummary.validReplaysCount,
            casualWinRate,
          },
        },
      });

      console.log(`\n📝 Plain-English Changelog for v${nextVersion}:`);
      console.log(`   ${summaryText}`);
      for (const line of changes) {
        console.log(`   - ${line}`);
      }

      if (dryRun) {
        console.log('\n🧪 [DRY RUN] Skipping database promotion and file writes.');
      } else {
        if (connectedToDb) {
          await saveBotPolicyToDb(promotedPolicy, {
            status: 'candidate',
            source: 'auto_optimizer',
            summaryText,
            changes,
            metrics: promotedPolicy.lastChangeSummary?.benchmark || null,
          });
          await promoteBotPolicyInDb(promotedPolicy.version);
          console.log(`\n✅ Promoted v${promotedPolicy.version} as ACTIVE in Neon PostgreSQL.`);
        }
        saveBotPolicy(promotedPolicy);
        console.log(`💾 Saved v${promotedPolicy.version} to src/data/learnedPolicy.json.`);

        // Write clean commit message for GitHub Actions ([skip render] avoids restarting live Render games;
        // Render hot-reloads the new policy from Neon within 5 minutes, while normal code pushes still redeploy)
        const commitMsgLines = [
          `chore(bot): promote SuperBot policy v${promotedPolicy.version} (+${bestCandidate.evalRes.netPointsDiff} pts, ${bestCandidate.evalRes.decisiveWinRate}% dup win) [skip render]`,
          '',
          summaryText,
          '',
          ...changes.map((c) => `- ${c}`),
        ];
        fs.writeFileSync(
          path.resolve(process.cwd(), '.optimizer_commit_msg.txt'),
          commitMsgLines.join('\n') + '\n',
          'utf8'
        );
        promoted = true;
        promotedVersion = promotedPolicy.version;
      }
    }
  }

  if (!promoted) {
    console.log('\n✅ Champion remains unbeaten. No policy changes applied.');
  }

  // Mark pending dev notes as analyzed and store HONEST optimizer/Gemini responses
  if (!dryRun && pendingDevNotes.length > 0) {
    const geminiWon = promoted && bestCandidate?.name === 'gemini_dev_feedback_candidate';
    const outcomeNote = promoted
      ? `Promoted v${promotedVersion} via ${bestCandidate?.name}.`
      : `Champion v${champion.version} remained unbeaten across ${boards.length} duplicate boards.`;

    const noteUpdates = pendingDevNotes.map((n) => {
      const aiReply = geminiSynthesis.noteResponses.get(n.id);
      let responseText: string;
      if (aiReply && geminiWon) {
        responseText = `[Promoted via Gemini v${promotedVersion}] ${aiReply}`;
      } else if (aiReply) {
        responseText = `[Not promoted — Gemini proposal was outscored in ${boards.length}-board benchmark; ${outcomeNote}] Gemini note: ${aiReply}`;
      } else {
        responseText = `Reviewed in ${boards.length}-board duplicate benchmark (${devNoteBoardsCount} flagged deals included). ${outcomeNote}${
          process.env.GEMINI_API_KEY ? '' : ' Add GEMINI_API_KEY to GitHub Secrets for AI text analysis.'
        }`;
      }
      return { id: n.id, optimizerResponse: responseText };
    });
    const marked = await markDevFeedbackNotesAnalyzed(noteUpdates);
    console.log(`📝 Marked ${marked} dev feedback note(s) as analyzed.`);
  }

  if (!dryRun && !skipPrune && connectedToDb) {
    const pruned = await pruneOldTelemetry(5000, 45);
    console.log(
      `🧹 Neon Free-Tier Retention: pruned ${pruned.deletedReplays} old replays and ${pruned.deletedFeedback} old feedback rows.`
    );
  }

  const pool = getTelemetryPool();
  if (pool) {
    await pool.end();
  }
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  if (process.argv.includes('--eval-worker')) {
    runEvalWorkerLoop();
  } else {
    main().catch((err) => {
      console.error('❌ Optimizer failed:', err);
      process.exit(1);
    });
  }
}
