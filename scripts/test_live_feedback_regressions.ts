/**
 * Golden Regression Test Suite (Built directly from real Dec 18-20 live game feedback!)
 *
 * Ensures SuperBot permanently preserves fixes for all real card-play lessons:
 * 1. qzt49d_r5 T2: Never lead 0-HCP 9-5-3-2 Spades when holding A-K-10-9 Clubs / K-Q-9-6 Hearts
 * 2. rzsnk6_r2 T7: Never lead 10-8-6 Hearts into unplayed JH when holding A-Q-3 Diamonds
 * 3. 3ujic5_r2 T5: Continue running established promoted master Hearts (9H, 6H) instead of switching to Clubs
 * 4. mgz2wu_r1 T5: Do not keep returning dead Diamonds (8-4-2 under JD/9D) when holding strong Clubs (Q-9-5-3)
 * 5. x1no80_r4 T4: Duck 6S in 3rd hand over partner's winning 7S when 4th-hand North is confirmed void in Spades
 * 6. p3vrwm_r7 T6: Protect Q-x Club doubleton (QC 8C) on discard instead of leaving bare QC
 * 7. lae56f_r1 T1: Declarer 1 NT with K-Q-J-9-7 Spades leads KS, never 7S
 * 8. 3ujic5_r5 T11: Cash promoted master QC in 3-card endgame instead of leading losing JH into KH
 */

import assert from 'assert';
import { createInitialGameState } from '../src/logic/gameLogic.ts';
import { getSuitPreferenceDiscard, getSuperBotCardPlayWithReason } from '../src/logic/superBot.ts';
import { Card, Rank, Seat, Suit, TrickResult } from '../src/types.ts';

function c(id: string): Card {
  const suit = id.slice(-1) as Suit;
  const rank = id.slice(0, -1) as Rank;
  return { id, rank, suit };
}

function makeTrick(
  trickNumber: number,
  plays: Array<[Seat, string]>,
  winner: Seat
): TrickResult {
  const cards = plays.map(([seat, id]) => ({ seat, card: c(id) }));
  const winPlay = cards.find((p) => p.seat === winner) || cards[0];
  return {
    trickNumber,
    leader: plays[0][0],
    ledSuit: cards[0].card.suit,
    cards,
    winner,
    winningCard: winPlay.card,
  };
}

function runTests() {
  console.log('\n🏆 Running Golden Live-Feedback Regression Suite (Dec 18–20)...\n');

  // 1. qzt49d_r5 T2: North holds 9S-5S-3S-2S, KH-QH-9H-6H, AC-KC-10C-9C -> NEVER lead 2S!
  {
    const gs = createInitialGameState('East');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'South';
    gs.winningBid = { seat: 'South', type: 'bid', level: 2, contractType: 'NT' };
    gs.tricksHistory = [makeTrick(1, [['South', '5D'], ['East', '3D'], ['North', 'AD'], ['West', '4D']], 'North')];
    gs.currentTrick = [];
    gs.hands.North = ['9S', '5S', '3S', '2S', 'KH', 'QH', '9H', '6H', 'AC', 'KC', '10C', '9C'].map(c);
    gs.cardsCount = { North: 12, West: 12, South: 12, East: 12 };

    const res = getSuperBotCardPlayWithReason(gs, 'North', 'NT');
    assert.notStrictEqual(res.card.suit, 'S', `Must NOT lead weak 0-HCP Spades (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 1 (qzt49d_r5 T2) passed: led ${res.card.id} instead of 2S (${res.reason})`);
  }

  // 2. rzsnk6_r2 T7: North holds 10H-8H-6H, 10C, AD-QD-3D -> lead Diamonds (AD), NOT 6H into East's JH!
  {
    const gs = createInitialGameState('South');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'South';
    gs.winningBid = { seat: 'South', type: 'bid', level: 2, contractType: 'NT' };
    gs.tricksHistory = [
      makeTrick(1, [['South', '9S'], ['East', '5S'], ['North', '4S'], ['West', '3S']], 'South'),
      makeTrick(2, [['South', 'AS'], ['East', '6S'], ['North', '3C'], ['West', '7S']], 'South'),
      makeTrick(3, [['South', 'QS'], ['East', 'KS'], ['North', '6C'], ['West', '8S']], 'East'),
      makeTrick(4, [['East', '4H'], ['North', 'KH'], ['West', '3H'], ['South', '7H']], 'North'),
      makeTrick(5, [['North', 'AH'], ['West', '2D'], ['South', '8C'], ['East', '2H']], 'North'),
      makeTrick(6, [['North', 'QH'], ['West', '4D'], ['South', 'QC'], ['East', '5H']], 'North'),
    ];
    gs.currentTrick = [];
    gs.hands.North = ['10H', '8H', '6H', '10C', 'AD', 'QD', '3D'].map(c);
    gs.cardsCount = { North: 7, West: 7, South: 7, East: 7 };

    const res = getSuperBotCardPlayWithReason(gs, 'North', 'NT');
    assert.strictEqual(res.card.suit, 'D', `Must switch to strong A-Q-3 Diamonds instead of 10-8-6 Hearts (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 2 (rzsnk6_r2 T7) passed: led ${res.card.id} instead of 6H (${res.reason})`);
  }

  // 3. 3ujic5_r2 T5: North has 2 guaranteed promoted Heart masters (9H, 6H; both opps void!) -> keep running Hearts!
  {
    const gs = createInitialGameState('West');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'North';
    gs.winningBid = { seat: 'North', type: 'bid', level: 1, contractType: 'NT' };
    gs.tricksHistory = [
      makeTrick(1, [['North', 'KH'], ['West', 'AH'], ['South', '2H'], ['East', '4H']], 'West'),
      makeTrick(2, [['West', '2S'], ['South', '6S'], ['East', '9S'], ['North', 'KS']], 'North'),
      makeTrick(3, [['North', 'QH'], ['West', 'JH'], ['South', '3H'], ['East', '5H']], 'North'),
      makeTrick(4, [['North', '10H'], ['West', '4S'], ['South', '7H'], ['East', '3S']], 'North'),
    ];
    gs.currentTrick = [];
    gs.hands.North = ['AS', '5S', '9H', '6H', 'AC', '10C', '6C', '7D', '2D'].map(c);
    gs.cardsCount = { North: 9, West: 9, South: 9, East: 9 };

    const res = getSuperBotCardPlayWithReason(gs, 'North', 'NT');
    assert.strictEqual(res.card.id, '9H', `Must continue running established promoted master 9H (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 3 (3ujic5_r2 T5) passed: led ${res.card.id} (${res.reason})`);
  }

  // 4. mgz2wu_r1 T5: North has dead 8D-4D-2D (AD/KD gone, West won T3 with KD) + strong QC-9C-5C-3C -> switch to Clubs!
  {
    const gs = createInitialGameState('East');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'South';
    gs.winningBid = { seat: 'South', type: 'bid', level: 2, contractType: 'NT' };
    gs.tricksHistory = [
      makeTrick(1, [['South', '4H'], ['East', '2H'], ['North', 'KH'], ['West', '7H']], 'North'),
      makeTrick(2, [['North', '3D'], ['West', '5D'], ['South', 'AD'], ['East', '10D']], 'South'),
      makeTrick(3, [['South', '6D'], ['East', '2S'], ['North', 'QD'], ['West', 'KD']], 'West'),
      makeTrick(4, [['West', 'JC'], ['South', '2C'], ['East', 'KC'], ['North', 'AC']], 'North'),
    ];
    gs.currentTrick = [];
    gs.hands.North = ['AS', '7S', 'QC', '9C', '5C', '3C', '8D', '4D', '2D'].map(c);
    gs.cardsCount = { North: 9, West: 9, South: 9, East: 9 };

    const res = getSuperBotCardPlayWithReason(gs, 'North', 'NT');
    assert.notStrictEqual(res.card.suit, 'D', `Must NOT keep bleeding dead Diamonds (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 4 (mgz2wu_r1 T5) passed: led ${res.card.id} instead of dead 2D (${res.reason})`);
  }

  // 5. x1no80_r4 T4: East 3rd hand over partner West's winning 7S when 4th-hand North is confirmed void in Spades -> duck 6S!
  {
    const gs = createInitialGameState('East');
    gs.phase = 'playing';
    gs.trumpSuit = 'S';
    gs.declarer = 'East';
    gs.winningBid = { seat: 'East', type: 'bid', level: 1, contractType: 'Suit' };
    gs.tricksHistory = [
      makeTrick(1, [['North', 'KH'], ['West', '9H'], ['South', '2H'], ['East', 'AH']], 'East'),
      makeTrick(2, [['East', 'AS'], ['North', 'KS'], ['West', '9S'], ['South', '2S']], 'East'),
      makeTrick(3, [['East', '5S'], ['North', '6C'], ['West', 'QS'], ['South', '3S']], 'West'),
    ];
    gs.currentTrick = [
      { seat: 'West', card: c('7S') },
      { seat: 'South', card: c('4S') },
    ];
    gs.hands.East = ['JS', '8S', '6S', '8H', '5H', '3H', 'KC', '9C', '4C', '2C'].map(c);
    gs.cardsCount = { North: 10, West: 9, South: 9, East: 10 };

    const res = getSuperBotCardPlayWithReason(gs, 'East', 'S');
    assert.strictEqual(res.card.id, '6S', `Must duck 6S instead of burning JS when 4th-hand North is void in Spades (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 5 (x1no80_r4 T4) passed: ducked ${res.card.id} instead of burning JS (${res.reason})`);
  }

  // 6. p3vrwm_r7 T6: East holds KS-JS, KH-JH-10H-8H, QC-8C (void in Diamonds after KC fell) -> protect QC-8C, discard 8H!
  {
    const gs = createInitialGameState('South');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'South';
    gs.winningBid = { seat: 'South', type: 'bid', level: 2, contractType: 'NT' };
    gs.tricksHistory = [
      makeTrick(1, [['South', 'KC'], ['East', '6C'], ['North', '5C'], ['West', '9C']], 'South'),
      makeTrick(2, [['South', '2C'], ['East', '7C'], ['North', 'JC'], ['West', '4S']], 'North'),
      makeTrick(3, [['North', 'KD'], ['West', '2D'], ['South', '7H'], ['East', '7D']], 'North'),
      makeTrick(4, [['North', 'AH'], ['West', '5H'], ['South', '3S'], ['East', '4H']], 'North'),
      makeTrick(5, [['North', 'QD'], ['West', '4D'], ['South', '5S'], ['East', '9D']], 'North'),
    ];
    gs.currentTrick = [
      { seat: 'North', card: c('AD') },
      { seat: 'West', card: c('5D') },
      { seat: 'South', card: c('7S') },
    ];
    gs.hands.East = ['KS', 'JS', 'KH', 'JH', '10H', '8H', 'QC', '8C'].map(c);
    gs.cardsCount = { North: 7, West: 7, South: 7, East: 8 };

    const discard = getSuitPreferenceDiscard(gs, 'East', gs.hands.East, 'NT');
    assert.notStrictEqual(discard.id, '8C', `Must protect Q-x Club stopper (QC 8C) instead of discarding 8C (got ${discard.id})`);
    assert.strictEqual(discard.id, '8H', `Expected safe Heart discard 8H, got ${discard.id}`);
    console.log(`  ✅ Case 6 (p3vrwm_r7 T6) passed: discarded ${discard.id} to protect Q-x Club stopper`);
  }

  // 7. lae56f_r1 T1: Declarer 1 NT with K-Q-J-9-7 Spades leads KS, never 7S!
  {
    const gs = createInitialGameState('North');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'South';
    gs.winningBid = { seat: 'South', type: 'bid', level: 1, contractType: 'NT' };
    gs.tricksHistory = [];
    gs.currentTrick = [];
    gs.hands.South = ['KS', 'QS', 'JS', '9S', '7S', 'KH', '10H', 'JC', '4C', 'AD', '8D', '6D', '5D'].map(c);
    gs.cardsCount = { North: 13, West: 13, South: 13, East: 13 };

    const res = getSuperBotCardPlayWithReason(gs, 'South', 'NT');
    assert.strictEqual(res.card.id, 'KS', `Declarer 1 NT with K-Q-J-9-7 must lead KS (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 7 (lae56f_r1 T1) passed: led ${res.card.id} (${res.reason})`);
  }

  // 8. 3ujic5_r5 T11: 3-card NT endgame (East holds [JH, QC, 10C], AC/KC gone, KH out) -> cash master QC!
  {
    const gs = createInitialGameState('North');
    gs.phase = 'playing';
    gs.trumpSuit = 'NT';
    gs.declarer = 'East';
    gs.winningBid = { seat: 'East', type: 'bid', level: 2, contractType: 'NT' };
    gs.tricksHistory = [
      makeTrick(1, [['East', '4H'], ['North', 'QH'], ['West', '8H'], ['South', '3H']], 'North'),
      makeTrick(2, [['North', '5S'], ['West', '3S'], ['South', '2S'], ['East', '10S']], 'East'),
      makeTrick(3, [['East', '2H'], ['North', 'AH'], ['West', '6H'], ['South', '5H']], 'North'),
      makeTrick(4, [['North', 'JD'], ['West', '5D'], ['South', 'KD'], ['East', 'AD']], 'East'),
      makeTrick(5, [['East', '7H'], ['North', '4D'], ['West', '6D'], ['South', '10H']], 'South'),
      makeTrick(6, [['South', '7D'], ['East', 'QD'], ['North', '9D'], ['West', '8D']], 'East'),
      makeTrick(7, [['East', 'KC'], ['North', 'AC'], ['West', '4C'], ['South', '2C']], 'North'),
      makeTrick(8, [['North', '10D'], ['West', '4S'], ['South', '2D'], ['East', '9H']], 'North'),
      makeTrick(9, [['North', '6S'], ['West', '8S'], ['South', '3C'], ['East', 'QS']], 'East'),
      makeTrick(10, [['East', 'AS'], ['North', '7S'], ['West', '9S'], ['South', '5C']], 'East'),
    ];
    gs.currentTrick = [];
    gs.hands.East = ['JH', 'QC', '10C'].map(c);
    gs.hands.North = ['KS', '8C', '6C'].map(c);
    gs.hands.West = ['JS', '9C', '7C'].map(c);
    gs.hands.South = ['KH', 'JC', '3D'].map(c);
    gs.cardsCount = { North: 3, West: 3, South: 3, East: 3 };

    const res = getSuperBotCardPlayWithReason(gs, 'East', 'NT');
    assert.strictEqual(res.card.id, 'QC', `Must cash guaranteed master QC instead of leading losing JH (got ${res.card.id}: ${res.reason})`);
    console.log(`  ✅ Case 8 (3ujic5_r5 T11) passed: cashed master ${res.card.id} (${res.reason})\n`);
  }

  console.log('🎉 All 8 Golden Live-Feedback Regression tests passed!\n');
}

runTests();
