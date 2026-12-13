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
import path from 'path';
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
  getActiveBotPolicyFromDb,
  getBotFeedbackList,
  getMatchReplaysList,
  getTelemetryPool,
  initTelemetryDatabase,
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
};

function clamp(val: number, min: number, max: number): number {
  return Number(Math.min(max, Math.max(min, val)).toFixed(2));
}

function clonePolicy(p: BotPolicyData): BotPolicyData {
  return normalizeBotPolicy(JSON.parse(JSON.stringify(p)));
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
 * Builds a mixed evaluation board set: up to half from real live deals + remainder fresh deals.
 */
export function buildEvaluationBoards(replays: MatchReplayRecord[], totalBoards: number): {
  boards: GameState[];
  liveBoardsCount: number;
} {
  const maxLive = Math.floor(totalBoards / 2);
  const liveBoards = extractLiveBoardStates(replays, maxLive);
  const boards: GameState[] = [...liveBoards];

  while (boards.length < totalBoards) {
    const dealer = SEATS[boards.length % SEATS.length];
    let base = createInitialGameState(dealer);
    base = startDealRound(base, dealer);
    boards.push(base);
  }

  return { boards, liveBoardsCount: liveBoards.length };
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

  return candidates;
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

  // Fetch recent live replays & feedback
  const replays = await getMatchReplaysList(500);
  const feedback = await getBotFeedbackList({ limit: 500 });
  const liveSummary = analyzeLiveReplays(replays, feedback);
  console.log(
    `📊 Live Telemetry: ${liveSummary.validReplaysCount} completed hands analyzed, ${feedback.length} feedback events (${liveSummary.partnerShoes} partner shoes, ${liveSummary.partnerMedals} partner medals).`
  );

  // Build mixed duplicate evaluation board set
  const { boards, liveBoardsCount } = buildEvaluationBoards(replays, totalBoards);
  const freshBoardsCount = boards.length - liveBoardsCount;
  console.log(`🃏 Evaluation Set: ${boards.length} duplicate boards (${liveBoardsCount} live + ${freshBoardsCount} fresh random).\n`);

  // Generate and benchmark candidates
  const candidates = buildCandidatePolicies(champion, liveSummary.contractStats);
  let bestCandidate: { name: string; policy: BotPolicyData; evalRes: DuplicateEvalResult } | null = null;

  for (const cand of candidates) {
    const evalRes = evaluateCandidateVsChampion(cand.name, cand.policy, champion, boards);
    console.log(
      `  • ${cand.name.padEnd(34)} | Dup Win: ${evalRes.decisiveWinRate.toFixed(1)}% (${evalRes.candidateWins}W-${evalRes.championWins}L-${evalRes.ties}T) | Net Pts: ${evalRes.netPointsDiff >= 0 ? '+' : ''}${evalRes.netPointsDiff} | Blunders: ${evalRes.candidatePartnerOvertrumps + evalRes.candidateDeadTrumpLeads}`
    );

    if (
      !bestCandidate ||
      evalRes.decisiveWinRate > bestCandidate.evalRes.decisiveWinRate ||
      (evalRes.decisiveWinRate === bestCandidate.evalRes.decisiveWinRate &&
        evalRes.netPointsDiff > bestCandidate.evalRes.netPointsDiff)
    ) {
      bestCandidate = { name: cand.name, policy: cand.policy, evalRes };
    }
  }

  let promoted = false;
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
      }
    }
  }

  if (!promoted) {
    console.log('\n✅ Champion remains unbeaten. No policy changes applied.');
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
  main().catch((err) => {
    console.error('❌ Optimizer failed:', err);
    process.exit(1);
  });
}
