import { Card, GameState, Rank, Suit } from '../src/types.ts';
import { createInitialGameState } from '../src/logic/gameLogic.ts';
import {
  evaluateSuitControls,
  analyzeSeatAuctionConvention,
  extractBeliefState,
  getSuperBotBidWithReason,
  getSuitPreferenceDiscard,
  getFirstVoidDiscardedSuit,
  getPartnerAvoidSuit,
  getSuperBotCardPlayWithReason,
} from '../src/logic/superBot.ts';

function c(id: string): Card {
  const suit = id.slice(-1) as Suit;
  const rank = id.slice(0, -1) as Rank;
  return { id, suit, rank };
}

function hand(...ids: string[]): Card[] {
  return ids.map(c);
}

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`✅ PASS: ${msg}`);
    passed++;
  } else {
    console.error(`❌ FAIL: ${msg}`);
    failed++;
  }
}

console.log('============================================================');
console.log('🎯 RUNNING BIDDING & DISCARD CONVENTIONS TEST SUITE');
console.log('============================================================\n');

// -------------------------------------------------------------
// 1. Suit Control Evaluation (BIDDING_CONVENTIONS.md Section 1.1)
// -------------------------------------------------------------
console.log('--- 1. Suit Control Primitive (evaluateSuitControls) ---');
{
  // Singleton A = controlled; Bare K = NOT controlled; Q-x-x = controlled; J-x-x-x = controlled
  const h1 = hand(
    'AS',                     // Singleton A -> controlled
    'KH',                     // Bare K -> NOT controlled!
    'QD', '6D', '2D',         // Q-x-x -> controlled
    'JC', '8C', '5C', '2C',   // J-x-x-x -> controlled
    '9D', '4D', '3C', '4C'
  );
  const ctrl = evaluateSuitControls(h1);
  assert(ctrl.suitDetails.S.isControlled && ctrl.suitDetails.S.controlType === 'A', 'Singleton Ace counts as control');
  assert(!ctrl.suitDetails.H.isControlled, 'Bare singleton King does NOT count as control');
  assert(ctrl.suitDetails.D.isControlled && ctrl.suitDetails.D.controlType === 'Q-x-x', 'Queen with 2+ cards counts as control');
  assert(ctrl.suitDetails.C.isControlled && ctrl.suitDetails.C.controlType === 'J-x-x-x', 'Jack with 3+ cards counts as control');
  assert(ctrl.controlledCount === 3, `Expected 3 controlled suits (got ${ctrl.controlledCount})`);

  // K-x (len 2) + 10-x-x-x-x (len 5)
  const h2 = hand(
    'KS', '3S',                        // K-x -> controlled
    '10H', '8H', '6H', '4H', '2H',     // 10-x-x-x-x -> controlled
    'QD', '4D',                        // Q-x (len 2) -> NOT controlled
    'JC', '7C', '3C', '2C'             // J-x-x-x (len 4) -> controlled
  );
  const ctrl2 = evaluateSuitControls(h2);
  assert(ctrl2.suitDetails.S.isControlled && ctrl2.suitDetails.S.controlType === 'K-x', 'King with 1+ other card counts as control');
  assert(ctrl2.suitDetails.H.isControlled && ctrl2.suitDetails.H.controlType === '10-x-x-x-x', '10 with 4+ other cards (len 5) counts as control');
  assert(!ctrl2.suitDetails.D.isControlled, 'Queen with only 1 other card (len 2) does NOT count as control');
  assert(ctrl2.controlledCount === 3, `Expected 3 controlled suits (got ${ctrl2.controlledCount})`);
}

// -------------------------------------------------------------
// 2. Turn 1 Strict Prerequisites (1 Suit = 4 controls, 1 NT = 3 controls)
// -------------------------------------------------------------
console.log('\n--- 2. Turn 1 Opening Conventions (1 Suit & 1 NT Strict Invariants) ---');
{
  // 2A: All 4 suits controlled + ~5 tricks -> Turn 1 MUST bid 1 Suit!
  const h4Ctrl = hand(
    'AS', '9S', '4S',
    'KH', '8H', '3H',
    'AD', 'QD', '6D', '2D',
    'KC', '7C', '2C'
  ); // 16 HCP, all 4 suits controlled
  const st1: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: h4Ctrl, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const dec1 = getSuperBotBidWithReason(st1, 'West');
  assert(
    dec1.bid.type === 'bid' && dec1.bid.level === 1 && dec1.bid.contractType === 'Suit',
    `Turn 1 with all 4 suits controlled bids 1 Suit (got ${dec1.bid.type} ${dec1.bid.level ?? ''} ${dec1.bid.contractType ?? ''} - ${dec1.reason})`
  );

  // 2B: Only 3 suits controlled (bare K in Hearts!) -> MUST NOT bid 1 Suit; bids 1 NT!
  const h3Ctrl = hand(
    'AS', 'QS', '8S', '4S',
    'KH', // Bare King -> NOT controlled!
    'AD', 'KD', '7D', '3D',
    'KC', '9C', '5C', '2C'
  );
  const st2: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: h3Ctrl, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const dec2 = getSuperBotBidWithReason(st2, 'West');
  assert(
    dec2.bid.type === 'bid' && dec2.bid.level === 1 && dec2.bid.contractType === 'NT',
    `Turn 1 with 3 suits controlled (bare K in 4th) bids 1 NT, never 1 Suit (got ${dec2.bid.type} ${dec2.bid.level ?? ''} ${dec2.bid.contractType ?? ''})`
  );

  // 2C: 3 suits controlled + VOID in 4th suit with very strong other 3 suits -> 1 NT allowed!
  const h3CtrlVoid = hand(
    'AS', 'KS', '9S', '4S',
    // Void in Hearts!
    'AD', 'QD', '8D', '5D', '2D',
    'AC', 'JC', '7C', '3C'
  );
  const stVoid: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: h3CtrlVoid, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const decVoid = getSuperBotBidWithReason(stVoid, 'West');
  assert(
    decVoid.bid.type === 'bid' && decVoid.bid.level === 1 && decVoid.bid.contractType === 'NT',
    `Turn 1 with 3 very strong suits + void in 4th bids 1 NT (got ${decVoid.bid.type} ${decVoid.bid.level ?? ''} ${decVoid.bid.contractType ?? ''})`
  );

  // 2D: Only 2 suits controlled, medium hand -> NEVER 1 Suit and NEVER 1 NT (Pass!)
  const h2Ctrl = hand(
    'AS', '9S', '5S', '2S',
    'KH', '8H', '4H',
    '9D', '6D', '3D',
    '8C', '5C', '2C'
  ); // 7 HCP, 2 controls, no 5+ suit
  const stMed: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: h2Ctrl, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const decMed = getSuperBotBidWithReason(stMed, 'West');
  assert(
    decMed.bid.type === 'pass',
    `Turn 1 medium hand (2 controls, 7 HCP, no 5+ suit) Passes (got ${decMed.bid.type} ${decMed.bid.level ?? ''} ${decMed.bid.contractType ?? ''})`
  );
}

// -------------------------------------------------------------
// 3. Turn 1 2 Suit (Very Weak Preempt) + Score Exceptions
// -------------------------------------------------------------
console.log('\n--- 3. Turn 1 2 Suit Weak Preempt & Score-Based Exceptions ---');
{
  const veryWeakHand = hand(
    'KS', '7S', '3S',
    '9H', '6H', '2H',
    '8D', '5D', '4D', '2D',
    '7C', '4C', '2C'
  ); // 3 HCP, 1 winning card (K-x), no 5+ suit

  // 3A: Score 0-0 -> Turn 1 bids 2 Suit preempt!
  const stWeak0: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    matchScores: { TeamA: 0, TeamB: 0 },
    hands: { West: veryWeakHand, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const decWeak0 = getSuperBotBidWithReason(stWeak0, 'West');
  assert(
    decWeak0.bid.type === 'bid' && decWeak0.bid.level === 2 && decWeak0.bid.contractType === 'Suit',
    `Turn 1 very weak hand at score 0-0 bids 2 Suit preempt (got ${decWeak0.bid.type} ${decWeak0.bid.level ?? ''} ${decWeak0.bid.contractType ?? ''})`
  );

  // 3B: High score (+7) -> Turn 1 protects lead and PASSES instead of risking -2!
  const stWeakHigh: GameState = {
    ...stWeak0,
    matchScores: { TeamA: 0, TeamB: 7 }, // West is TeamB
  };
  const decWeakHigh = getSuperBotBidWithReason(stWeakHigh, 'West');
  assert(
    decWeakHigh.bid.type === 'pass',
    `Turn 1 very weak hand at high score (+7) Passes to protect lead (got ${decWeakHigh.bid.type})`
  );

  // 3C: Score = 8 (need +2 to win) with makeable 5-card suit hand (2 controls) -> deceptive 2 Suit clincher!
  const makeableHand = hand(
    'AS', 'KS', 'JS', '8S', '3S',
    'AH', '9H', '4H',
    '7D', '5D', '2D',
    '6C', '3C'
  ); // 12 HCP, 2 controls, 5 Spades
  const stClincher: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    matchScores: { TeamA: 0, TeamB: 8 },
    hands: { West: makeableHand, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const decClincher = getSuperBotBidWithReason(stClincher, 'West');
  assert(
    decClincher.bid.type === 'bid' && decClincher.bid.level === 2 && decClincher.bid.contractType === 'Suit',
    `Turn 1 at score 8 bids deceptive 2 Suit with makeable hand to clinch +2 win (got ${decClincher.bid.type} ${decClincher.bid.level ?? ''} ${decClincher.bid.contractType ?? ''})`
  );
}

// -------------------------------------------------------------
// 4. Turn 1 3 Suit (Two Strong Suits) & 4 Suit (Single Monster Suit)
// -------------------------------------------------------------
console.log('\n--- 4. Turn 1 3 Suit (Two Suits) & 4 Suit (Single Monster Suit) ---');
{
  // 4A: Two 5-card strong controlling suits -> Turn 1 bids 3 Suit!
  const twoSuitedHand = hand(
    'AS', 'KS', '9S', '6S', '3S',
    'AH', 'QH', '10H', '5H', '2H',
    '7D', '4D',
    '3C'
  );
  const st3S: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: twoSuitedHand, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const dec3S = getSuperBotBidWithReason(st3S, 'West');
  assert(
    dec3S.bid.type === 'bid' && dec3S.bid.level === 3 && dec3S.bid.contractType === 'Suit',
    `Turn 1 with two 5+ controlling suits bids 3 Suit (got ${dec3S.bid.type} ${dec3S.bid.level ?? ''} ${dec3S.bid.contractType ?? ''})`
  );

  // 4B: Single monster 7-card suit (A-K-Q) + side K-Q-x (15 HCP, <8 straight NT tricks) -> Turn 1 bids 4 Suit (NOT 3 Suit!)
  const singleMonsterHand = hand(
    'AS', 'KS', 'QS', '9S', '7S', '5S', '2S',
    'KH', 'QH', '4H',
    '8D', '5D',
    'KC'
  );
  const st4S: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 0,
    hands: { West: singleMonsterHand, North: [], South: [], East: [] },
    bids: [],
    highestBid: null,
    highestBidder: null,
  };
  const dec4S = getSuperBotBidWithReason(st4S, 'West');
  assert(
    dec4S.bid.type === 'bid' && dec4S.bid.level === 4 && dec4S.bid.contractType === 'Suit',
    `Turn 1 with single monster suit (A-K-Q len 7) bids 4 Suit, not 3 Suit (got ${dec4S.bid.type} ${dec4S.bid.level ?? ''} ${dec4S.bid.contractType ?? ''})`
  );
}

// -------------------------------------------------------------
// 5. Turn 2 Conventions (Always Turn 2 Rules, Even After Turn 1 Pass)
// -------------------------------------------------------------
console.log('\n--- 5. Turn 2 Conventions ---');
{
  // 5A: Weak hand on Turn 2 after Turn 1 Pass -> MUST PASS (never preempt with 2 Suit!)
  const weakT2 = hand(
    'KS', '7S', '3S',
    '9H', '6H', '2H',
    '8D', '5D', '4D', '2D',
    '7C', '4C', '2C'
  );
  const stT2Weak: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 1,
    hands: { South: weakT2, North: [], East: [], West: [] },
    bids: [{ seat: 'West', type: 'pass' }],
    highestBid: null,
    highestBidder: null,
  };
  const decT2Weak = getSuperBotBidWithReason(stT2Weak, 'South');
  assert(
    decT2Weak.bid.type === 'pass',
    `Turn 2 weak hand after Turn 1 Pass MUST Pass (never preempts 2 Suit; got ${decT2Weak.bid.type})`
  );

  // 5B: Strong 4-suit control hand on Turn 2 after Turn 1 Pass -> 1 NT
  const strong4CtrlT2 = hand(
    'AS', '9S', '4S',
    'KH', '8H', '3H',
    'AD', 'QD', '6D', '2D',
    'KC', '7C', '2C'
  );
  const stT2NT: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 1,
    hands: { South: strong4CtrlT2, North: [], East: [], West: [] },
    bids: [{ seat: 'West', type: 'pass' }],
    highestBid: null,
    highestBidder: null,
  };
  const decT2NT = getSuperBotBidWithReason(stT2NT, 'South');
  assert(
    decT2NT.bid.type === 'bid' && decT2NT.bid.level === 1 && decT2NT.bid.contractType === 'NT',
    `Turn 2 with 4-suit control after Turn 1 Pass bids 1 NT (got ${decT2NT.bid.type} ${decT2NT.bid.level ?? ''} ${decT2NT.bid.contractType ?? ''})`
  );

  // 5C: Very good 5+ suit hand on Turn 2 after Turn 1 Pass -> 2 Suit (stronger than Turn 2 1 Suit!)
  const veryGoodSuitT2 = hand(
    'AS', 'KS', 'JS', '8S', '4S',
    'AH', '9H', '3H',
    'KD', '6D', '2D',
    '7C', '4C'
  ); // 15 HCP, 3 controls, 5 Spades
  const stT2Strong: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 1,
    hands: { South: veryGoodSuitT2, North: [], East: [], West: [] },
    bids: [{ seat: 'West', type: 'pass' }],
    highestBid: null,
    highestBidder: null,
  };
  const decT2Strong = getSuperBotBidWithReason(stT2Strong, 'South');
  assert(
    decT2Strong.bid.type === 'bid' && decT2Strong.bid.level === 2 && decT2Strong.bid.contractType === 'Suit',
    `Turn 2 very good hand bids 2 Suit (got ${decT2Strong.bid.type} ${decT2Strong.bid.level ?? ''} ${decT2Strong.bid.contractType ?? ''})`
  );
}

// -------------------------------------------------------------
// 6. Turn 3 Sacrifice Escalation & Any-Turn 2NT/3NT Running Tricks
// -------------------------------------------------------------
console.log('\n--- 6. Turn 3 Sacrifice Escalation & Any-Turn Straight-Run NT ---');
{
  // 6A: Turn 1 partner bid weak 2 Suit, Turn 2 opponent bid 2 NT, Turn 3 is ALSO very weak -> Sacrifice 3 Suit!
  const veryWeakT3 = hand(
    '9S', '6S', '2S',
    'QH', '8H', '4H', // Only 1 control (Q-x-x), 2 HCP, no 5+ suit
    '8D', '5D', '3D', '2D',
    '7C', '5C', '2C'
  );
  const stSac: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 2,
    hands: { East: veryWeakT3, North: [], South: [], West: [] },
    bids: [
      { seat: 'West', type: 'bid', level: 2, contractType: 'Suit' }, // Turn 1 partner weak preempt
      { seat: 'South', type: 'bid', level: 2, contractType: 'NT' },  // Turn 2 opponent big NT
    ],
    highestBid: { seat: 'South', type: 'bid', level: 2, contractType: 'NT' },
    highestBidder: 'South',
  };
  const decSac = getSuperBotBidWithReason(stSac, 'East');
  assert(
    decSac.bid.type === 'bid' && decSac.bid.level === 3 && decSac.bid.contractType === 'Suit',
    `Turn 3 sacrifice-escalates to 3 Suit when both partners are very weak vs opponent 2 NT (got ${decSac.bid.type} ${decSac.bid.level ?? ''} ${decSac.bid.contractType ?? ''})`
  );

  // 6B: Any-Turn 3 NT with 9 straight running tricks from lead!
  const nineRunning = hand(
    'AS', 'KS', 'QS', 'JS', '8S', // 5 running Spades
    'AH', 'KH', 'QH', 'JH',       // 4 running Hearts -> 9 straight running tricks!
    '5D', '3D',
    '6C', '2C'
  );
  const stRun3NT: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    auctionTurnsCount: 1,
    hands: { South: nineRunning, North: [], East: [], West: [] },
    bids: [{ seat: 'West', type: 'bid', level: 1, contractType: 'Suit' }],
    highestBid: { seat: 'West', type: 'bid', level: 1, contractType: 'Suit' },
    highestBidder: 'West',
  };
  const decRun3NT = getSuperBotBidWithReason(stRun3NT, 'South');
  assert(
    decRun3NT.bid.type === 'bid' && decRun3NT.bid.level === 3 && decRun3NT.bid.contractType === 'NT',
    `Any-Turn 3 NT fires with 9 straight running tricks from lead (got ${decRun3NT.bid.type} ${decRun3NT.bid.level ?? ''} ${decRun3NT.bid.contractType ?? ''})`
  );
}

// -------------------------------------------------------------
// 7. Symmetric Opponent Decoding & Bayesian Belief Update
// -------------------------------------------------------------
console.log('\n--- 7. Symmetric Opponent Decoding ---');
{
  const stOppWeak: GameState = {
    ...createInitialGameState('North'),
    phase: 'bidding',
    dealer: 'North',
    matchScores: { TeamA: 0, TeamB: 0 },
    bids: [{ seat: 'West', type: 'bid', level: 2, contractType: 'Suit' }],
    highestBid: { seat: 'West', type: 'bid', level: 2, contractType: 'Suit' },
    highestBidder: 'West',
  };
  const oppAnalysis0 = analyzeSeatAuctionConvention(stOppWeak, 'West');
  assert(oppAnalysis0.isVeryWeakPreempt === true, 'Opponent Turn 1 2 Suit at score 0 decoded as very weak preempt');

  const beliefsWeak = extractBeliefState(stOppWeak);
  assert(beliefsWeak.West.isPasser === true && (beliefsWeak.West.maxHCP ?? 37) <= 7, 'Bayesian beliefs mark Turn 1 2 Suit as weak (maxHCP <= 7)');

  const stOppScore8: GameState = {
    ...stOppWeak,
    matchScores: { TeamA: 0, TeamB: 8 },
  };
  const oppAnalysis8 = analyzeSeatAuctionConvention(stOppScore8, 'West');
  assert(oppAnalysis8.isPossibleDeceptiveClincher === true, 'Opponent Turn 1 2 Suit at score 8 decoded as possible deceptive clincher');
}

// -------------------------------------------------------------
// 8. Card-Play First Void Discard ("Worst Suit = Avoid")
// -------------------------------------------------------------
console.log('\n--- 8. Card-Play First Void Discard Convention ---');
{
  // 8A: Bot discards LOWEST card from WORST suit (2C from [7C, 2C], not 7C and not from stronger D/H)
  const discHand = hand('AS', 'KS', 'QH', '9H', '4H', 'KD', '8D', '7C', '2C');
  const stDisc: GameState = {
    ...createInitialGameState('North'),
    phase: 'playing',
    trumpSuit: 'NT',
    declarer: 'East',
    hands: { South: discHand, North: [], East: [], West: [] },
    currentTrick: [{ seat: 'East', card: c('10S') }], // Wait: South has Spades, so lead something South is void in
    tricksHistory: [],
  };
  // Make South void in Spades so South must discard from H, D, or C
  const discHandVoidS = hand('QH', '9H', '4H', 'KD', '8D', '7C', '2C');
  stDisc.hands.South = discHandVoidS;
  const chosenDisc = getSuitPreferenceDiscard(stDisc, 'South', discHandVoidS, 'NT');
  assert(chosenDisc.id === '2C', `Discards lowest card of worst suit (2C), got ${chosenDisc.id}`);

  // 8B: First void discard is tracked chronologically (ignores 2nd discard from another suit)
  const stFirstDisc: GameState = {
    ...createInitialGameState('North'),
    phase: 'playing',
    trumpSuit: 'NT',
    declarer: 'East',
    winningBid: { seat: 'East', type: 'bid', level: 1, contractType: 'NT' },
    hands: {
      North: hand('QH', '8H', '4H', 'QD', '9D', '3D', '7C', '4C', '2C'),
      South: [],
      East: [],
      West: [],
    },
    cardsCount: { North: 9, South: 9, East: 9, West: 9 },
    currentTrick: [],
    tricksHistory: [
      {
        trickNumber: 1,
        leader: 'East',
        ledSuit: 'S',
        cards: [
          { seat: 'East', card: c('AS') },
          { seat: 'South', card: c('2C') }, // FIRST void discard = Clubs!
          { seat: 'West', card: c('5S') },
          { seat: 'North', card: c('3S') },
        ],
        winner: 'East',
        winningCard: c('AS'),
      },
      {
        trickNumber: 2,
        leader: 'East',
        ledSuit: 'S',
        cards: [
          { seat: 'East', card: c('KS') },
          { seat: 'South', card: c('2H') }, // SECOND void discard = Hearts (secondary)
          { seat: 'West', card: c('6S') },
          { seat: 'North', card: c('4S') },
        ],
        winner: 'East',
        winningCard: c('KS'),
      },
    ],
  };

  assert(getFirstVoidDiscardedSuit(stFirstDisc, 'South', 'NT') === 'C', 'First void discard chronologically returns C (ignoring later H discard)');
  assert(getPartnerAvoidSuit(stFirstDisc, 'North', 'NT') === 'C', 'getPartnerAvoidSuit for North returns C');

  // 8C: When North leads with equal-length suits [C, D, H], North avoids leading partner's first-discarded suit C!
  const leadDec = getSuperBotCardPlayWithReason(stFirstDisc, 'North', 'NT');
  assert(
    leadDec.card.suit !== 'C',
    `North avoids leading partner's first-discarded suit C (led ${leadDec.card.id} - ${leadDec.reason})`
  );
}

console.log('\n============================================================');
console.log(`🎯 CONVENTIONS TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('============================================================\n');

if (failed > 0) {
  process.exit(1);
}
