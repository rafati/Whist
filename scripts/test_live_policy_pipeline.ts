/**
 * Verification tests for Option 1 Live Bot Policy & Automated Optimizer Pipeline
 *
 * Verifies:
 * 1. normalizeBotPolicy & setActiveBotPolicy in-memory hot-reload
 * 2. explainPolicyDiff plain-English change generation
 * 3. policyOverride isolation & deterministic Champion-vs-Challenger duplicate benchmarking
 * 4. Promotion gate approval & rejection rules (blunders, win-rate, net-pts, casual sanity)
 */

import assert from 'assert';
import {
  DEFAULT_BOT_POLICY,
  explainPolicyDiff,
  getActiveBotPolicy,
  normalizeBotPolicy,
  setActiveBotPolicy,
} from '../src/data/botPolicy.ts';
import { createInitialGameState, startDealRound } from '../src/logic/gameLogic.ts';
import { getSuperBotBidWithReason } from '../src/logic/superBot.ts';
import {
  buildCandidatePolicies,
  evaluateCandidateVsChampion,
  shouldPromoteCandidate,
} from './optimize_bot_live.ts';

function runTests() {
  console.log('\n🧪 Running Live Bot Policy Pipeline Tests...\n');

  // 1. In-memory policy normalization & hot-reload
  const original = getActiveBotPolicy();
  const custom = normalizeBotPolicy({
    ...DEFAULT_BOT_POLICY,
    version: '9.9.9-test',
    biddingMatrix: {
      ...DEFAULT_BOT_POLICY.biddingMatrix,
      '2_Suit': { ...DEFAULT_BOT_POLICY.biddingMatrix['2_Suit'], minHCP: 14.5 },
    },
  });
  setActiveBotPolicy(custom);
  assert.strictEqual(getActiveBotPolicy().version, '9.9.9-test', 'Active policy should hot-reload in memory');
  assert.strictEqual(getActiveBotPolicy().biddingMatrix['2_Suit'].minHCP, 14.5);
  // Restore original
  setActiveBotPolicy(original);
  console.log('  ✅ Test 1 passed: normalizeBotPolicy & setActiveBotPolicy hot-reload');

  // 2. Plain-English diff explanations
  const prev = normalizeBotPolicy(DEFAULT_BOT_POLICY);
  const next = normalizeBotPolicy({
    ...DEFAULT_BOT_POLICY,
    biddingMatrix: {
      ...DEFAULT_BOT_POLICY.biddingMatrix,
      '2_Suit': { ...DEFAULT_BOT_POLICY.biddingMatrix['2_Suit'], minHCP: 14.3 },
    },
    partnershipCoefficients: {
      ...DEFAULT_BOT_POLICY.partnershipCoefficients,
      fitBonus8Trumps: 1.65,
      voidBonus: 2.8,
    },
  });
  const diffs = explainPolicyDiff(prev, next, {
    '2_Suit': { makeRate: 0.64, count: 10 },
  });
  assert.ok(diffs.some((d) => d.includes('2-Suit') && d.includes('14.30') && d.includes('64%')), 'Should explain 2-Suit HCP change with live context');
  assert.ok(diffs.some((d) => d.includes('8-card trump fit bonus') && d.includes('+0.15')), 'Should explain fitBonus8Trumps change');
  assert.ok(diffs.some((d) => d.includes('void distribution bonus') && d.includes('-0.20')), 'Should explain voidBonus change');
  console.log('  ✅ Test 2 passed: explainPolicyDiff generates plain-English explanations');

  // 3. policyOverride isolation & head-to-head duplicate benchmarking
  const boards = [];
  for (let i = 0; i < 4; i++) {
    let s = createInitialGameState('North');
    s = startDealRound(s, 'North');
    boards.push(s);
  }
  const activeBefore = getActiveBotPolicy().version;
  const ultraTight = normalizeBotPolicy({
    ...prev,
    version: 'test-ultra-tight',
    biddingMatrix: {
      ...prev.biddingMatrix,
      '1_Suit': { ...prev.biddingMatrix['1_Suit'], minHCP: 25 },
      '1_NT': { ...prev.biddingMatrix['1_NT'], minHCP: 25 },
      '2_Suit': { ...prev.biddingMatrix['2_Suit'], minHCP: 28 },
      '2_NT': { ...prev.biddingMatrix['2_NT'], minHCP: 28 },
      '3_Suit': { ...prev.biddingMatrix['3_Suit'], minHCP: 30 },
      '3_NT': { ...prev.biddingMatrix['3_NT'], minHCP: 30 },
    },
  });
  // Calling with policyOverride must NOT mutate global active policy
  getSuperBotBidWithReason(boards[0], boards[0].currentBidder || 'North', ultraTight);
  assert.strictEqual(getActiveBotPolicy().version, activeBefore, 'policyOverride must not mutate global active policy');

  const dupEval = evaluateCandidateVsChampion('ultra_tight', ultraTight, prev, boards);
  assert.strictEqual(
    dupEval.candidateWins + dupEval.championWins + dupEval.ties,
    boards.length,
    'Duplicate benchmark counts must sum to total boards'
  );
  console.log('  ✅ Test 3 passed: policyOverride isolation & duplicate-deal evaluation verified');

  // 4. Candidate generation produces bounded policies
  const candidates = buildCandidatePolicies(prev, {
    '2_Suit': { count: 10, made: 6, makeRate: 0.6 },
  });
  assert.ok(candidates.length >= 5, 'Should generate empirical + perturbation candidates');
  assert.ok(candidates.some((c) => c.name === 'live_empirical_calibration'), 'Should include live empirical calibration candidate');
  console.log('  ✅ Test 4 passed: buildCandidatePolicies generated bounded candidates');

  // 5. Promotion gate rules
  const goodEval = {
    candidateName: 'strong',
    boardsEvaluated: 60,
    candidateWins: 24,
    championWins: 16,
    ties: 20,
    decisiveWinRate: 60.0,
    netPointsDiff: 12,
    avgTricksDiff: 0.15,
    candidatePartnerOvertrumps: 0,
    candidateDeadTrumpLeads: 0,
    championPartnerOvertrumps: 0,
    championDeadTrumpLeads: 0,
  };
  assert.strictEqual(shouldPromoteCandidate(goodEval, 68.0).promote, true, 'Strong zero-blunder candidate should be approved');

  const blunderEval = { ...goodEval, candidatePartnerOvertrumps: 1 };
  assert.strictEqual(shouldPromoteCandidate(blunderEval, 68.0).promote, false, 'Candidate with blunder regression must be rejected');

  const weakDupEval = { ...goodEval, decisiveWinRate: 50.5 };
  assert.strictEqual(shouldPromoteCandidate(weakDupEval, 68.0).promote, false, 'Candidate below 53% duplicate win rate must be rejected');

  const negPtsEval = { ...goodEval, netPointsDiff: -2 };
  assert.strictEqual(shouldPromoteCandidate(negPtsEval, 68.0).promote, false, 'Candidate with negative net points must be rejected');

  assert.strictEqual(shouldPromoteCandidate(goodEval, 48.0).promote, false, 'Candidate failing CasualBot sanity gate must be rejected');
  console.log('  ✅ Test 5 passed: promotion gate approves strong policies and blocks regressions\n');

  console.log('🎉 All Live Bot Policy Pipeline tests passed!\n');
}

runTests();
