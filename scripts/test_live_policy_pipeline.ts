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
import { getSuitPreferenceDiscard, getSuperBotBidWithReason } from '../src/logic/superBot.ts';
import {
  DevFeedbackNoteRecord,
  listDevFeedbackNotes,
  markDevFeedbackNotesAnalyzed,
  saveDevFeedbackNote,
} from '../src/services/telemetryDb.ts';
import {
  buildCandidatePolicies,
  buildDevTagCandidate,
  buildEvaluationBoards,
  evaluateCandidateVsChampion,
  extractDevNoteBoardStates,
  policiesAreTunableEqual,
  shouldPromoteCandidate,
} from './optimize_bot_live.ts';
import fs from 'fs';
import path from 'path';

async function runTests() {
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
  console.log('  ✅ Test 5 passed: promotion gate approves strong policies and blocks regressions');

  // 6. Dev feedback notes -> board extraction, tag candidate & local persistence round-trip
  const sampleDeal = startDealRound(createInitialGameState('North'), 'North');
  const testNoteId = `devnote_unit_test_${Date.now()}`;
  const sampleNote: DevFeedbackNoteRecord = {
    id: testNoteId,
    roomId: 'unit-test-room',
    roundNumber: 2,
    scope: 'bidding',
    selectedBidIndex: 1,
    targetSeat: 'North',
    category: 'overbid',
    noteText: 'North overbid 2 Suit with weak trumps',
    authorName: 'TestDev',
    policyVersion: prev.version,
    snapshot: {
      dealer: 'North',
      initialHands: sampleDeal.hands,
      auctionHistory: [],
      tricksHistory: [],
    },
    status: 'pending',
    optimizerResponse: null,
    timestamp: Date.now(),
  };

  const extracted = extractDevNoteBoardStates([sampleNote], 5);
  assert.strictEqual(extracted.length, 1, 'Should extract 1 valid 4-seat board from dev note');

  const evalSet = buildEvaluationBoards([], 8, [sampleNote]);
  assert.strictEqual(evalSet.boards.length, 8);
  assert.strictEqual(evalSet.devNoteBoardsCount, 1, 'Should prioritize dev-flagged deal in evaluation set');

  const tagCand = buildDevTagCandidate(prev, [sampleNote]);
  assert.ok(tagCand !== null, 'Overbid dev note should generate a bounded tag candidate');
  assert.ok(
    tagCand!.biddingMatrix['2_Suit'].minHCP > prev.biddingMatrix['2_Suit'].minHCP,
    'Overbid dev note should tighten minHCP'
  );

  // Test local persistence round-trip and clean up the temporary test entry afterward
  const notesFile = path.resolve(process.cwd(), 'data', 'telemetry_dev_notes.jsonl');
  const existedBefore = fs.existsSync(notesFile);
  const priorContent = existedBefore ? fs.readFileSync(notesFile, 'utf8') : null;
  try {
    const saved = await saveDevFeedbackNote(sampleNote);
    assert.strictEqual(saved, true, 'saveDevFeedbackNote should succeed');
    const pendingList = await listDevFeedbackNotes({ status: 'pending', limit: 20 });
    assert.ok(pendingList.some((n) => n.id === testNoteId), 'Saved note should appear in pending list');
    const marked = await markDevFeedbackNotesAnalyzed([
      { id: testNoteId, optimizerResponse: 'Tightened 2-Suit threshold and tested on duplicate deals.' },
    ]);
    assert.strictEqual(marked, 1, 'markDevFeedbackNotesAnalyzed should update 1 note');
    const analyzedList = await listDevFeedbackNotes({ status: 'analyzed', limit: 20 });
    const found = analyzedList.find((n) => n.id === testNoteId);
    assert.ok(found && found.optimizerResponse?.includes('Tightened 2-Suit'), 'Analyzed note should persist optimizer response');
  } finally {
    if (existedBefore && priorContent !== null) {
      fs.writeFileSync(notesFile, priorContent, 'utf8');
    } else if (fs.existsSync(notesFile)) {
      fs.unlinkSync(notesFile);
    }
  }
  console.log('  ✅ Test 6 passed: dev feedback note extraction, tag adjustment & persistence round-trip');

  // 7. Live card-play techniques: honorDiscardProtection protects A-K suit & K honor, and explainPolicyDiff explains [Card Play] changes
  const discardState = createInitialGameState('South');
  discardState.phase = 'playing';
  discardState.trumpSuit = 'NT';
  discardState.declarer = 'South';
  discardState.currentTrick = [{ seat: 'South', card: { id: '8D', rank: '8', suit: 'D' } }];
  discardState.hands.North = [
    { id: 'AH', rank: 'A', suit: 'H' },
    { id: 'KH', rank: 'K', suit: 'H' },
    { id: '4H', rank: '4', suit: 'H' },
    { id: 'KS', rank: 'K', suit: 'S' },
    { id: '3C', rank: '3', suit: 'C' },
    { id: '5C', rank: '5', suit: 'C' },
  ];
  const highProtect = normalizeBotPolicy({
    ...prev,
    tacticalParameters: { ...prev.tacticalParameters, honorDiscardProtection: 2.4 },
  });
  const chosenDiscard = getSuitPreferenceDiscard(discardState, 'North', discardState.hands.North, 'NT', highProtect);
  assert.strictEqual(chosenDiscard.suit, 'C', `Should discard from weak Clubs instead of A-K Hearts or KS (got ${chosenDiscard.id})`);

  const cardPlayDiffs = explainPolicyDiff(prev, highProtect);
  assert.ok(
    cardPlayDiffs.some((d) => d.includes('[Card Play]') && d.includes('honor discard protection')),
    'explainPolicyDiff should describe [Card Play] tacticalParameter changes'
  );

  const cardPlayTagCand = buildDevTagCandidate(prev, [
    { ...sampleNote, category: 'bad_discard' },
    { ...sampleNote, category: 'bad_trump' },
    { ...sampleNote, category: 'bad_lead' },
  ]);
  assert.ok(cardPlayTagCand !== null, 'Card-play dev tags should produce a bounded candidate');
  assert.ok(
    cardPlayTagCand!.tacticalParameters.honorDiscardProtection > prev.tacticalParameters.honorDiscardProtection,
    'bad_discard tag should raise honorDiscardProtection'
  );
  assert.ok(
    cardPlayTagCand!.tacticalParameters.declarerTrumpDrawPower > prev.tacticalParameters.declarerTrumpDrawPower,
    'bad_trump tag should raise declarerTrumpDrawPower'
  );
  assert.ok(
    cardPlayTagCand!.tacticalParameters.unsupportedLeadPenalty > prev.tacticalParameters.unsupportedLeadPenalty,
    'bad_lead tag should raise unsupportedLeadPenalty'
  );
  console.log('  ✅ Test 7 passed: live card-play techniques (honor discard protection, diffs, dev tags)');

  // 8. Optimizer no-op clone filter: when Champion is already at 1_Suit/1_NT floor (9.50 / 13.50),
  //    assertive_opening_bids clamps to an identical clone and MUST be excluded!
  const flooredChamp = normalizeBotPolicy({
    ...prev,
    biddingMatrix: {
      ...prev.biddingMatrix,
      '1_Suit': { ...prev.biddingMatrix['1_Suit'], minHCP: 9.5 },
      '1_NT': { ...prev.biddingMatrix['1_NT'], minHCP: 13.5 },
    },
  });
  assert.strictEqual(policiesAreTunableEqual(flooredChamp, flooredChamp), true);
  const filteredCands = buildCandidatePolicies(flooredChamp, {});
  assert.ok(
    !filteredCands.some((c) => c.name === 'assertive_opening_bids'),
    'Clamped no-op assertive_opening_bids clone must be filtered out'
  );
  assert.ok(
    filteredCands.every((c) => !policiesAreTunableEqual(c.policy, flooredChamp)),
    'No candidate returned by buildCandidatePolicies may be tunable-identical to champion'
  );
  console.log('  ✅ Test 8 passed: no-op clamped candidates are filtered out (prevents v3.5.3997 bug)\n');

  console.log('🎉 All Live Bot Policy Pipeline tests passed!\n');
}

runTests().catch((err) => {
  console.error('❌ Pipeline tests failed:', err);
  process.exit(1);
});
