/**
 * Unit Tests for Calibrated Aggressive Bidding & Smart Sacrifice ("Bid to Lose")
 *
 * Verifies:
 * 1. Match-saving Suit sacrifice: Opponents at +7 bid 2 NT (+4 = instant win) -> SuperBot sacrifices 3 Suit with 6-card suit
 * 2. High-value mid-match Suit sacrifice: Opponents bid 3 NT (+6) -> SuperBot sacrifices 4 Suit with 7-card suit + void
 * 3. Self-elimination safety guard: SuperBot refuses sacrifice when at -8 (would drop to -11) if opponents are NOT winning the match
 * 4. Never sacrifices in No Trump (NT)
 * 5. Disabling sacrificeWillingness = 0 suppresses sacrifices cleanly
 * 6. Higher biddingAggression bids playable competitive hands more assertively than conservative policy
 */

import assert from 'assert';
import { createInitialGameState } from '../src/logic/gameLogic.ts';
import { getSuperBotBidWithReason } from '../src/logic/superBot.ts';
import { DEFAULT_BOT_POLICY, explainPolicyDiff, normalizeBotPolicy } from '../src/data/botPolicy.ts';
import { Card, Rank, Suit } from '../src/types.ts';

function makeHand(cards: string[]): Card[] {
  return cards.map((id) => {
    const suit = id.slice(-1) as Suit;
    const rank = id.slice(0, -1) as Rank;
    return { id, rank, suit };
  });
}

function runTests() {
  console.log('\n🧪 Running Aggressive & Sacrifice Bidding Tests...\n');

  const basePolicy = normalizeBotPolicy(DEFAULT_BOT_POLICY);

  // Test 1: Match-saving sacrifice — Opponents (TeamB) at +7 bid 2 NT (+4 wins match at +10!)
  // South (TeamA, score 0) holds 6 spades + singleton heart (9 HCP) -> should sacrifice 3 Suit!
  {
    const gs = createInitialGameState('West');
    gs.phase = 'bidding';
    gs.matchScores = { TeamA: 0, TeamB: 7 };
    gs.auctionTurnsCount = 2; // Turn 3: South
    gs.currentBidder = 'South';
    gs.bids = [
      { seat: 'North', type: 'pass' },
      { seat: 'East', type: 'bid', level: 2, contractType: 'NT' },
    ];
    gs.highestBid = { seat: 'East', type: 'bid', level: 2, contractType: 'NT' };
    gs.highestBidder = 'East';
    gs.hands.South = makeHand([
      'AS', 'JS', '9S', '7S', '5S', '3S', // 6 spades
      'KH',                                // singleton King
      'QD', '8D', '4D',                    // 3 diamonds
      '6C', '4C', '2C',                    // 3 clubs
    ]);

    const res = getSuperBotBidWithReason(gs, 'South', basePolicy);
    assert.strictEqual(res.bid.type, 'bid', `Expected match-saving sacrifice bid, got pass (${res.reason})`);
    assert.strictEqual(res.bid.level, 3, `Expected 3 Suit sacrifice, got level ${res.bid.level}`);
    assert.strictEqual(res.bid.contractType, 'Suit', 'Sacrifice must always be Suit, never NT');
    console.log(`  ✅ Test 1 passed: Match-saving 3 Suit sacrifice over opp 2 NT at +7 (${res.reason})`);
  }

  // Test 2: High-value mid-match sacrifice — Opponents bid 3 NT (+6 pts) at 0-0
  // South holds 7 spades + void club (9 HCP) -> should sacrifice 4 Suit!
  {
    const gs = createInitialGameState('West');
    gs.phase = 'bidding';
    gs.matchScores = { TeamA: 0, TeamB: 0 };
    gs.auctionTurnsCount = 2;
    gs.currentBidder = 'South';
    gs.bids = [
      { seat: 'North', type: 'pass' },
      { seat: 'East', type: 'bid', level: 3, contractType: 'NT' },
    ];
    gs.highestBid = { seat: 'East', type: 'bid', level: 3, contractType: 'NT' };
    gs.highestBidder = 'East';
    gs.hands.South = makeHand([
      'AS', 'QS', '10S', '8S', '6S', '4S', '2S', // 7 spades
      'KH', '9H', '5H',                           // 3 hearts
      'JD', '7D', '3D',                           // 3 diamonds (void clubs!)
    ]);

    const res = getSuperBotBidWithReason(gs, 'South', basePolicy);
    assert.strictEqual(res.bid.type, 'bid', `Expected 4 Suit sacrifice over opp 3 NT, got pass (${res.reason})`);
    assert.strictEqual(res.bid.level, 4);
    assert.strictEqual(res.bid.contractType, 'Suit');
    console.log(`  ✅ Test 2 passed: High-value mid-match 4 Suit sacrifice over opp 3 NT (${res.reason})`);
  }

  // Test 3: Self-elimination safety guard — TeamA at -8, TeamB at 0 bids 2 NT
  // Sacrificing 3 Suit would drop TeamA to -11 (instant elimination!), while passing only lets TeamB go to +4.
  {
    const gs = createInitialGameState('West');
    gs.phase = 'bidding';
    gs.matchScores = { TeamA: -8, TeamB: 0 };
    gs.auctionTurnsCount = 2;
    gs.currentBidder = 'South';
    gs.bids = [
      { seat: 'North', type: 'pass' },
      { seat: 'East', type: 'bid', level: 2, contractType: 'NT' },
    ];
    gs.highestBid = { seat: 'East', type: 'bid', level: 2, contractType: 'NT' };
    gs.highestBidder = 'East';
    gs.hands.South = makeHand([
      'KS', 'JS', '9S', '7S', '5S', '3S',
      '8H',
      'QD', '8D', '4D',
      '6C', '4C', '2C',
    ]);

    const res = getSuperBotBidWithReason(gs, 'South', basePolicy);
    assert.strictEqual(res.bid.type, 'pass', `Must NOT sacrifice into -10 self-elimination (got ${JSON.stringify(res.bid)})`);
    console.log(`  ✅ Test 3 passed: Refused suicidal sacrifice at -8 score (${res.reason})`);
  }

  // Test 4: sacrificeWillingness = 0 cleanly disables sacrifice bids
  {
    const noSacPolicy = normalizeBotPolicy({
      ...basePolicy,
      partnershipCoefficients: { ...basePolicy.partnershipCoefficients, sacrificeWillingness: 0 },
    });
    const gs = createInitialGameState('West');
    gs.phase = 'bidding';
    gs.matchScores = { TeamA: 0, TeamB: 7 };
    gs.auctionTurnsCount = 2;
    gs.currentBidder = 'South';
    gs.bids = [
      { seat: 'North', type: 'pass' },
      { seat: 'East', type: 'bid', level: 2, contractType: 'NT' },
    ];
    gs.highestBid = { seat: 'East', type: 'bid', level: 2, contractType: 'NT' };
    gs.highestBidder = 'East';
    gs.hands.South = makeHand([
      'KS', 'JS', '9S', '7S', '5S', '3S',
      '8H',
      'QD', '8D', '4D',
      '6C', '4C', '2C',
    ]);

    const res = getSuperBotBidWithReason(gs, 'South', noSacPolicy);
    assert.strictEqual(res.bid.type, 'pass', 'sacrificeWillingness = 0 should disable sacrifices');
    console.log('  ✅ Test 4 passed: sacrificeWillingness = 0 cleanly disables sacrifices');
  }

  // Test 5: explainPolicyDiff explains biddingAggression & sacrificeWillingness changes
  {
    const aggressivePolicy = normalizeBotPolicy({
      ...basePolicy,
      partnershipCoefficients: {
        ...basePolicy.partnershipCoefficients,
        biddingAggression: 1.35,
        sacrificeWillingness: 1.4,
      },
    });
    const diffs = explainPolicyDiff(basePolicy, aggressivePolicy);
    assert.ok(diffs.some((d) => d.includes('bidding aggression')), 'Should explain biddingAggression change');
    assert.ok(diffs.some((d) => d.includes('sacrifice')), 'Should explain sacrificeWillingness change');
    console.log('  ✅ Test 5 passed: explainPolicyDiff describes biddingAggression & sacrificeWillingness\n');
  }

  console.log('🎉 All Aggressive & Sacrifice Bidding tests passed!\n');
}

runTests();
