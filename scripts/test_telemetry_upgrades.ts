import { Card, GameState, Rank, Seat, Suit } from '../src/types.ts';
import { createInitialGameState } from '../src/logic/gameLogic.ts';
import {
  evaluateStraightRunningTricks,
  getGrandmasterOpeningLead,
  getSuitPreferenceDiscard,
  getSuperBotBidWithReason,
  getSuperBotCardPlayWithReason,
} from '../src/logic/superBot.ts';
import { getBotBid } from '../src/logic/botAi.ts';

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
console.log('🏆 RUNNING TELEMETRY-DRIVEN GRANDMASTER UPGRADE TESTS');
console.log('============================================================\n');

// -------------------------------------------------------------
// Test 1: NT-over-Opponent-NT Rule (No Straight Suit -> MUST NOT bid NT!)
// Replays real disaster: South:1NT East:P North:2NT -> West (Dealer) has 14 HCP balanced (NO running suit!)
// -------------------------------------------------------------
console.log('--- Test 1: Anti-NT-Over-Opponent-NT Rule ---');
{
  const westBalancedNoStraight = hand(
    'AS', '9S', '4S',
    'KH', 'JH', '6H',
    'KD', 'QD', '7D', '3D',
    'QC', '8C', '5C'
  ); // 14 HCP balanced, only 1 immediate top trick (AS)

  const state: GameState = {
    ...createInitialGameState('West'),
    phase: 'bidding',
    dealer: 'West',
    auctionTurnsCount: 3,
    hands: { West: westBalancedNoStraight, North: [], South: [], East: [] },
    bids: [
      { seat: 'South', type: 'bid', level: 1, contractType: 'NT' },
      { seat: 'East', type: 'pass' },
      { seat: 'North', type: 'bid', level: 2, contractType: 'NT' },
    ],
    highestBid: { seat: 'North', type: 'bid', level: 2, contractType: 'NT' },
    highestBidder: 'North',
  };

  const superDec = getSuperBotBidWithReason(state, 'West');
  assert(
    !(superDec.bid.type === 'bid' && superDec.bid.contractType === 'NT'),
    `SuperBot refuses suicidal NT Dealer Match over opponent's 2NT without running suits (chose ${superDec.bid.type} - ${superDec.reason})`
  );

  const casualDec = getBotBid(state, 'West');
  assert(
    !(casualDec.type === 'bid' && casualDec.contractType === 'NT'),
    `CasualBot refuses suicidal NT Dealer Match over opponent's 2NT without running suits (chose ${casualDec.type})`
  );

  // Also test Turn 2/3 overcall over opponent's 1 NT with balanced 16 HCP (no straight running suit)
  const north16Balanced = hand(
    'AS', 'QS', '5S',
    'KH', 'JH', '7H',
    'AD', '10D', '4D',
    'KC', 'JC', '8C', '2C'
  ); // 16 HCP balanced, 2 Aces, NO straight running suit!
  const stateTurn2: GameState = {
    ...createInitialGameState('East'),
    phase: 'bidding',
    dealer: 'East',
    auctionTurnsCount: 1,
    hands: { North: north16Balanced, South: [], East: [], West: [] },
    bids: [{ seat: 'West', type: 'bid', level: 1, contractType: 'NT' }],
    highestBid: { seat: 'West', type: 'bid', level: 1, contractType: 'NT' },
    highestBidder: 'West',
  };
  const turn2Dec = getSuperBotBidWithReason(stateTurn2, 'North');
  assert(
    !(turn2Dec.bid.type === 'bid' && turn2Dec.bid.contractType === 'NT'),
    `SuperBot refuses to overbid opponent's 1NT with 2NT without straight running suits (chose ${turn2Dec.bid.type})`
  );
}

// -------------------------------------------------------------
// Test 2: NT-over-Opponent-NT Exception (1-2 Straight Running Suits -> SHOULD steal NT lead!)
// -------------------------------------------------------------
console.log('\n--- Test 2: Straight Running Suits Steal NT Lead ---');
{
  const westStraightMonster = hand(
    'AS', 'KS', 'QS', 'JS', '10S', '7S', // 6 solid running Spades!
    'AH', 'KH', 'QH',                     // 3 solid running Hearts! (9 running tricks off Trick 1!)
    '5D', '3D',
    '4C', '2C'
  );
  const analysis = evaluateStraightRunningTricks(westStraightMonster);
  assert(analysis.straightSuitCount >= 1 && analysis.canFulfillFromLead(8), `Straight-suit analyzer detects >= 8 running tricks (got ${analysis.solidRunningTricks})`);

  const stateMatch2NT: GameState = {
    ...createInitialGameState('West'),
    phase: 'bidding',
    dealer: 'West',
    auctionTurnsCount: 3,
    hands: { West: westStraightMonster, North: [], South: [], East: [] },
    bids: [
      { seat: 'South', type: 'bid', level: 1, contractType: 'NT' },
      { seat: 'East', type: 'pass' },
      { seat: 'North', type: 'bid', level: 2, contractType: 'NT' },
    ],
    highestBid: { seat: 'North', type: 'bid', level: 2, contractType: 'NT' },
    highestBidder: 'North',
  };

  const superDec = getSuperBotBidWithReason(stateMatch2NT, 'West');
  assert(
    superDec.bid.type === 'bid' && superDec.bid.contractType === 'NT' && superDec.bid.level === 2,
    `SuperBot steals 2NT over opponent's 2NT with 2 straight running suits (got ${superDec.bid.level} ${superDec.bid.contractType})`
  );
}

// -------------------------------------------------------------
// Test 3: Level-Calibrated Turn-4 Dealer Match 3-Suit (Stops 38% Overbidding!)
// -------------------------------------------------------------
console.log('\n--- Test 3: Turn-4 Dealer Match 3-Suit Calibration ---');
{
  // Real failed 3-Suit profile: 9 HCP, 5-card suit, partner passed
  const weakDealer3Suit = hand(
    'KS', 'JS', '8S', '5S', '2S',
    'QH', '9H', '4H',
    'KD', '6D', '3D',
    '7C', '4C'
  ); // 9 HCP, 5 Spades
  const stateWeak3S: GameState = {
    ...createInitialGameState('West'),
    phase: 'bidding',
    dealer: 'West',
    auctionTurnsCount: 3,
    hands: { West: weakDealer3Suit, North: [], South: [], East: [] },
    bids: [
      { seat: 'South', type: 'bid', level: 2, contractType: 'Suit' },
      { seat: 'East', type: 'pass' },
      { seat: 'North', type: 'bid', level: 3, contractType: 'Suit' },
    ],
    highestBid: { seat: 'North', type: 'bid', level: 3, contractType: 'Suit' },
    highestBidder: 'North',
  };

  const decWeak = getSuperBotBidWithReason(stateWeak3S, 'West');
  assert(
    decWeak.bid.type === 'pass',
    `SuperBot Dealer refuses weak 9-HCP match of 3 Suit when partner passed (got ${decWeak.bid.type})`
  );
}

// -------------------------------------------------------------
// Test 4: NEVER Discard an Ace When Safe Spot Discards Exist (52 live blunders!)
// Exact hand from live replay: East holds [AC, 10H, 9H, 8H, 5H, 4H, 3H], void in led suit S
// -------------------------------------------------------------
console.log('\n--- Test 4: Zero Ace Discards ---');
{
  const eastHand = hand('AC', '10H', '9H', '8H', '5H', '4H', '3H');
  const state: GameState = {
    ...createInitialGameState('North'),
    phase: 'playing',
    trumpSuit: 'D',
    declarer: 'South',
    winningBid: { seat: 'South', type: 'bid', level: 1, contractType: 'Suit' },
    hands: { East: eastHand, North: [], South: [], West: [] },
    cardsCount: { East: 7, North: 6, South: 6, West: 7 },
    currentTrick: [
      { seat: 'North', card: c('AS') },
      { seat: 'West', card: c('4S') },
      { seat: 'South', card: c('7S') },
    ],
    tricksHistory: [],
  };

  const disc = getSuitPreferenceDiscard(state, 'East', eastHand, 'D');
  assert(disc.id !== 'AC', `getSuitPreferenceDiscard preserves bare AC and discards safe Heart spot (chose ${disc.id})`);

  const playDec = getSuperBotCardPlayWithReason(state, 'East', 'D');
  assert(playDec.card.id !== 'AC', `SuperBot never discards bare AC when 6 Heart spots exist (chose ${playDec.card.id})`);
}

// -------------------------------------------------------------
// Test 5: Second-Hand Play — Capture King with Ace & Never Split Honors Under Ace!
// Exact real shoe scenarios!
// -------------------------------------------------------------
console.log('\n--- Test 5: Second-Hand Ace-Over-King & Never Split Under Ace ---');
{
  // 5A: Opponent leads KH (trump), bot holds [AH, 6H, 2H] + side cards -> MUST play AH!
  const northHandK = hand('AH', '6H', '2H', '8S', '10C', '8C', '5C', 'AD', '10D', '8D', '2D');
  const stateK: GameState = {
    ...createInitialGameState('South'),
    phase: 'playing',
    trumpSuit: 'H',
    declarer: 'East',
    winningBid: { seat: 'East', type: 'bid', level: 1, contractType: 'Suit' },
    hands: { North: northHandK, South: [], East: [], West: [] },
    cardsCount: { North: 11, South: 11, East: 10, West: 11 },
    currentTrick: [{ seat: 'East', card: c('KH') }],
    tricksHistory: [],
  };
  const playK = getSuperBotCardPlayWithReason(stateK, 'North', 'H');
  assert(
    playK.card.id === 'AH',
    `Second hand captures opponent's KH with AH instead of ducking 2H (chose ${playK.card.id} - ${playK.reason})`
  );

  // 5B: Opponent leads AD, bot holds [KD, QD, 10D, 8D, 6D] -> MUST duck 6D, NOT throw QD!
  const northHandA = hand('KD', 'QD', '10D', '8D', '6D', 'KH', 'AC', 'JC', '9C');
  const stateA: GameState = {
    ...createInitialGameState('South'),
    phase: 'playing',
    trumpSuit: 'NT',
    declarer: 'South',
    winningBid: { seat: 'South', type: 'bid', level: 3, contractType: 'NT' },
    hands: { North: northHandA, South: [], East: [], West: [] },
    cardsCount: { North: 9, South: 9, East: 8, West: 9 },
    currentTrick: [{ seat: 'East', card: c('AD') }],
    tricksHistory: [],
  };
  const playA = getSuperBotCardPlayWithReason(stateA, 'North', 'NT');
  assert(
    playA.card.id === '6D',
    `Second hand ducks lowest 6D under opponent's AD instead of throwing QD (chose ${playA.card.id} - ${playA.reason})`
  );
}

// -------------------------------------------------------------
// Test 6: Defender Opening Lead NEVER Falls Through Into Declarer Trump Pull!
// Exact real shoe hand: defending 4Suit(D) holding [AS, 7S, 4S, AH, 9H, AC, QC, 5C, 2C, QD, 10D, 9D, 5D]
// -------------------------------------------------------------
console.log('\n--- Test 6: Defender Opening Lead Does Not Pull Trumps ---');
{
  const northDefHand = hand('AS', '7S', '4S', 'AH', '9H', 'AC', 'QC', '5C', '2C', 'QD', '10D', '9D', '5D');
  const stateDef: GameState = {
    ...createInitialGameState('South'),
    phase: 'playing',
    trumpSuit: 'D',
    declarer: 'East',
    winningBid: { seat: 'East', type: 'bid', level: 4, contractType: 'Suit' },
    hands: { North: northDefHand, South: [], East: [], West: [] },
    cardsCount: { North: 13, South: 13, East: 13, West: 13 },
    currentTrick: [],
    tricksHistory: [],
  };
  const lead = getGrandmasterOpeningLead(stateDef, 'North', 'D');
  assert(
    lead.suit !== 'D',
    `Defender with 3 Aces + 4 trumps never falls through to lead declarer's trump QD (chose ${lead.id})`
  );
}

// -------------------------------------------------------------
// Test 7: 4th-Seat Endgame ALWAYS Wins When Able (Fixes 43 live blunders!)
// Exact Trick 11 scenario: East holds [AS, 9S, 4H], opponent winning with QS
// -------------------------------------------------------------
console.log('\n--- Test 7: 4th-Seat Endgame Always Wins When Able ---');
{
  const eastHand = hand('AS', '9S', '4H');
  const state4th: GameState = {
    ...createInitialGameState('North'),
    phase: 'playing',
    trumpSuit: 'C',
    declarer: 'South',
    winningBid: { seat: 'South', type: 'bid', level: 1, contractType: 'Suit' },
    hands: {
      East: eastHand,
      North: hand('5S', '7H'),
      West: hand('3S', '8H'),
      South: hand('10H', '2H'),
    },
    cardsCount: { East: 3, North: 2, West: 2, South: 2 },
    currentTrick: [
      { seat: 'South', card: c('QS') },
      { seat: 'East', card: c('2S') }, // dummy placeholder overwritten below
    ],
    tricksHistory: [],
  };
  // Proper 3-card trick where South led QS, West played 6S, North played 7S -> East is 4th hand!
  state4th.currentTrick = [
    { seat: 'North', card: c('7S') },
    { seat: 'West', card: c('6S') },
    { seat: 'South', card: c('QS') },
  ];

  const play4th = getSuperBotCardPlayWithReason(state4th, 'East', 'C');
  assert(
    play4th.card.id === 'AS',
    `4th-hand endgame wins trick with AS over QS instead of throwing 9S (chose ${play4th.card.id} - ${play4th.reason})`
  );
}

// -------------------------------------------------------------
// Test 8: Declarer NT Trick-1 Lead Preserves Isolated Ace Stopper!
// Exact real shoe hand: [AH, 9H, 8H, 6H, 4H, QS, 9S, 2S, QC, 10C, 6C, KD, QD]
// -------------------------------------------------------------
console.log('\n--- Test 8: Declarer NT Trick-1 Lead Preserves Isolated Ace ---');
{
  const declNtHand = hand('AH', '9H', '8H', '6H', '4H', 'QS', '9S', '2S', 'QC', '10C', '6C', 'KD', 'QD');
  const stateNtLead: GameState = {
    ...createInitialGameState('West'),
    phase: 'playing',
    trumpSuit: 'NT',
    declarer: 'North',
    winningBid: { seat: 'North', type: 'bid', level: 2, contractType: 'NT' },
    hands: { North: declNtHand, South: [], East: [], West: [] },
    cardsCount: { North: 13, South: 13, East: 13, West: 13 },
    currentTrick: [],
    tricksHistory: [],
  };
  const ntLead = getGrandmasterOpeningLead(stateNtLead, 'North', 'NT');
  assert(
    ntLead.id !== 'AH',
    `Declarer NT Trick-1 lead develops suit (4th-best 6H) instead of burning isolated AH stopper (chose ${ntLead.id})`
  );
}

console.log('\n============================================================');
console.log(`🎉 TELEMETRY UPGRADE TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('============================================================');
if (failed > 0) process.exit(1);
