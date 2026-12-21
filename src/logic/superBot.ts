import {
  Bid,
  Card,
  ContractType,
  GameState,
  Rank,
  Seat,
  Suit,
  TrumpSuit,
} from '../types.ts';
import {
  getBidRank,
  getDealerPrivileges,
  getNextSeat,
  getPartner,
  getTeam,
  isBidHigher,
  isCardLegal,
  RANK_VALUES,
  SUITS,
  RANKS,
  evaluateTrickWinner,
  calculateRoundScores,
  SEATS,
} from './gameLogic.ts';
import { calculateHCP, getStrongestSuit } from './botAi.ts';
import { getActiveBotPolicy, type BotPolicyData } from '../data/botPolicy.ts';

// -------------------------------------------------------------
// Card & Hand Utilities
// -------------------------------------------------------------

export function cardToKey(card: Card): string {
  return `${card.rank}${card.suit}`;
}

export function cardToInt(card: Card): number {
  const suitIndex = card.suit === 'S' ? 0 : card.suit === 'H' ? 1 : card.suit === 'D' ? 2 : 3;
  const rankIndex = RANK_VALUES[card.rank] - 2;
  return suitIndex * 13 + rankIndex;
}

export function intToCard(val: number): Card {
  const suitIdx = Math.floor(val / 13);
  const rankIdx = val % 13;
  const suits: Suit[] = ['S', 'H', 'D', 'C'];
  return {
    id: `${RANKS[rankIdx]}${suits[suitIdx]}`,
    suit: suits[suitIdx],
    rank: RANKS[rankIdx],
  };
}

// -------------------------------------------------------------
// -------------------------------------------------------------
// Information State & Bayesian Belief Tracker
// -------------------------------------------------------------

export interface PlayerBelief {
  voids: Record<Suit, boolean>;
  minHCP: number;
  maxHCP?: number;
  isBalanced?: boolean;
  bidSuit?: Suit | null;
  isNtBidder?: boolean;
  isSuitBidder?: boolean;
  isPasser?: boolean;
}

export interface SeatCardDistribution {
  seat: Seat;
  remainingCount: number;
  suitExpectedCounts: Record<Suit, number>;
  suitVoidProbabilities: Record<Suit, number>;
  cardProbabilities: Record<string, number>;
  minHCP: number;
  maxHCP: number;
  expectedHCP: number;
}

export interface BayesianBeliefState {
  unseenCards: Card[];
  unseenCountBySuit: Record<Suit, number>;
  playerDistributions: Record<Seat, SeatCardDistribution>;
  getCardProbability: (seat: Seat, cardId: string) => number;
  getMasterProbability: (seat: Seat, suit: Suit) => number;
}

export function extractBeliefState(gameState: GameState): Record<Seat, PlayerBelief> {
  const beliefs: Record<Seat, PlayerBelief> = {
    North: { voids: { S: false, H: false, D: false, C: false }, minHCP: 0, maxHCP: 37, isBalanced: false, bidSuit: null, isNtBidder: false, isSuitBidder: false, isPasser: false },
    West: { voids: { S: false, H: false, D: false, C: false }, minHCP: 0, maxHCP: 37, isBalanced: false, bidSuit: null, isNtBidder: false, isSuitBidder: false, isPasser: false },
    South: { voids: { S: false, H: false, D: false, C: false }, minHCP: 0, maxHCP: 37, isBalanced: false, bidSuit: null, isNtBidder: false, isSuitBidder: false, isPasser: false },
    East: { voids: { S: false, H: false, D: false, C: false }, minHCP: 0, maxHCP: 37, isBalanced: false, bidSuit: null, isNtBidder: false, isSuitBidder: false, isPasser: false },
  };

  // 1. Analyze Bidding History for minimum HCP and shape clues (Convention-Aware)
  let openingBidSeen = false;
  const bidsList = gameState.bids || [];
  for (let i = 0; i < bidsList.length; i++) {
    const bid = bidsList[i];
    const isTurn1 = i === 0;
    const isTurn2 = i === 1;
    if (bid.type === 'bid' && bid.level) {
      openingBidSeen = true;
      const seatTeam = getTeam(bid.seat);
      const seatScore = gameState.matchScores?.[seatTeam] ?? 0;

      // Turn 1 2 Suit is a VERY WEAK preemptive blocker (unless score >= 8 deceptive clincher)
      if (isTurn1 && bid.contractType === 'Suit' && bid.level === 2 && seatScore < 8) {
        beliefs[bid.seat].isPasser = true;
        beliefs[bid.seat].isSuitBidder = false;
        beliefs[bid.seat].minHCP = 0;
        beliefs[bid.seat].maxHCP = 7;
        continue;
      }

      beliefs[bid.seat].isPasser = false;
      if (bid.contractType === 'NT') {
        beliefs[bid.seat].isNtBidder = true;
        beliefs[bid.seat].isBalanced = true;
        beliefs[bid.seat].minHCP = Math.max(beliefs[bid.seat].minHCP, bid.level >= 2 ? 16 : 14);
        beliefs[bid.seat].maxHCP = bid.level === 1 ? 18 : bid.level === 2 ? 22 : 37;
      } else {
        beliefs[bid.seat].isSuitBidder = true;
        if (isTurn1 && bid.level === 1) {
          // Turn 1 1 Suit = All 4 suits controlled (strong hand)
          beliefs[bid.seat].minHCP = Math.max(beliefs[bid.seat].minHCP, 11);
        } else if (isTurn2 && bid.level === 2) {
          // Turn 2 2 Suit = Very good hand
          beliefs[bid.seat].minHCP = Math.max(beliefs[bid.seat].minHCP, 12);
        } else if (bid.level >= 3) {
          beliefs[bid.seat].minHCP = Math.max(beliefs[bid.seat].minHCP, 13);
        } else {
          beliefs[bid.seat].minHCP = Math.max(beliefs[bid.seat].minHCP, 10);
        }
      }
    } else if (bid.type === 'pass') {
      beliefs[bid.seat].isPasser = true;
      beliefs[bid.seat].maxHCP = openingBidSeen ? 12 : 9;
    }
  }

  // If declarer chose a trump suit in a suit contract, declarer holds primary length in trump suit
  if (gameState.declarer && gameState.trumpSuit && gameState.trumpSuit !== 'NT') {
    beliefs[gameState.declarer].bidSuit = gameState.trumpSuit;
  }

  // 2. Analyze Tricks History for confirmed suit voids
  for (const trick of gameState.tricksHistory || []) {
    const ledSuit = trick.ledSuit;
    for (const play of trick.cards) {
      if (play.card.suit !== ledSuit) {
        beliefs[play.seat].voids[ledSuit] = true;
      }
    }
  }

  // Check current ongoing trick
  if (gameState.currentTrick && gameState.currentTrick.length > 1) {
    const ledSuit = gameState.currentTrick[0].card.suit;
    for (let i = 1; i < gameState.currentTrick.length; i++) {
      const play = gameState.currentTrick[i];
      if (play.card.suit !== ledSuit) {
        beliefs[play.seat].voids[ledSuit] = true;
      }
    }
  }

  return beliefs;
}

export function getRemainingUnseenCards(gameState: GameState, observerSeat: Seat): Card[] {
  const myHand = gameState.hands[observerSeat] || [];
  const knownPlayed = new Set<string>();

  for (const card of myHand) knownPlayed.add(card.id);
  for (const trick of gameState.tricksHistory) {
    for (const play of trick.cards) knownPlayed.add(play.card.id);
  }
  for (const play of gameState.currentTrick) knownPlayed.add(play.card.id);

  const unseen: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const id = `${rank}${suit}`;
      if (!knownPlayed.has(id)) {
        unseen.push({ id, suit, rank });
      }
    }
  }
  return unseen;
}

export function getUnseenCountBySuit(gameState: GameState, observerSeat: Seat): Record<Suit, number> {
  const unseen = getRemainingUnseenCards(gameState, observerSeat);
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of unseen) counts[c.suit]++;
  return counts;
}

function createEmptySeatDistribution(
  seat: Seat,
  remainingCount: number,
  belief?: PlayerBelief
): SeatCardDistribution {
  return {
    seat,
    remainingCount,
    suitExpectedCounts: { S: 0, H: 0, D: 0, C: 0 },
    suitVoidProbabilities: { S: 0, H: 0, D: 0, C: 0 },
    cardProbabilities: {},
    minHCP: belief?.minHCP ?? 0,
    maxHCP: belief?.maxHCP ?? (belief?.isPasser ? 9 : 37),
    expectedHCP: 0,
  };
}

export function reconstructHandProbabilities(
  gameState: GameState,
  observerSeat: Seat
): BayesianBeliefState {
  const unseenCards = getRemainingUnseenCards(gameState, observerSeat);
  const unseenCountBySuit: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of unseenCards) unseenCountBySuit[c.suit]++;

  const beliefs = extractBeliefState(gameState);
  const otherSeats: Seat[] = (['North', 'West', 'South', 'East'] as Seat[]).filter((s) => s !== observerSeat);

  const getSeatRemainingCount = (s: Seat): number => {
    if (gameState.cardsCount && typeof gameState.cardsCount[s] === 'number' && gameState.cardsCount[s] > 0) {
      return gameState.cardsCount[s];
    }
    if (gameState.hands && gameState.hands[s]?.length) {
      return gameState.hands[s].length;
    }
    const tricksPlayed = gameState.tricksHistory?.length || 0;
    const inCurTrick = gameState.currentTrick?.some((p) => p.seat === s) ? 1 : 0;
    return Math.max(0, 13 - tricksPlayed - inCurTrick);
  };

  const neededCounts: Record<Seat, number> = {
    North: getSeatRemainingCount('North'),
    West: getSeatRemainingCount('West'),
    South: getSeatRemainingCount('South'),
    East: getSeatRemainingCount('East'),
  };

  const distributions: Record<Seat, SeatCardDistribution> = {
    North: createEmptySeatDistribution('North', neededCounts.North, beliefs.North),
    West: createEmptySeatDistribution('West', neededCounts.West, beliefs.West),
    South: createEmptySeatDistribution('South', neededCounts.South, beliefs.South),
    East: createEmptySeatDistribution('East', neededCounts.East, beliefs.East),
  };

  // Compute Bayesian posterior probability for each unseen card
  for (const card of unseenCards) {
    const eligibleSeats = otherSeats.filter((s) => neededCounts[s] > 0 && !beliefs[s].voids[card.suit]);
    const targetSeats = eligibleSeats.length > 0 ? eligibleSeats : otherSeats.filter((s) => neededCounts[s] > 0);

    if (targetSeats.length === 0) continue;

    const weights: Record<Seat, number> = { North: 0, West: 0, South: 0, East: 0 };
    let totalWeight = 0;

    for (const seat of targetSeats) {
      const belief = beliefs[seat];
      const wCapacity = Math.max(1, neededCounts[seat]);

      // Suit clue factor
      let wSuit = 1.0;
      if (gameState.declarer === seat && gameState.trumpSuit === card.suit) {
        wSuit = 2.5; // Declarer holds long trumps (5+ expected)
      } else if (belief.bidSuit === card.suit) {
        wSuit = 2.4; // Suit bidder holds 5+ cards in their bid suit
      } else if (belief.bidSuit && belief.bidSuit !== card.suit) {
        wSuit = 0.8; // Bid a different suit
      } else if (belief.isNtBidder) {
        wSuit = 1.0; // NT bidder has balanced distribution (min 2 cards per suit)
      }

      // Honor / HCP clue factor
      let wHcp = 1.0;
      const isHonor = ['A', 'K', 'Q', 'J'].includes(card.rank);
      const isLowSpot = ['2', '3', '4', '5'].includes(card.rank);

      if (isHonor) {
        if (belief.isNtBidder) wHcp = 2.6; // 15-17 HCP holds concentrated honors
        else if (belief.isSuitBidder) wHcp = 1.8; // 10+ HCP opener
        else if (belief.isPasser) wHcp = 0.35; // Passed auction, rarely holds top honors
      } else if (isLowSpot) {
        if (belief.isPasser) wHcp = 1.6;
        else if (belief.isNtBidder) wHcp = 0.7;
      }

      const w = wCapacity * wSuit * wHcp;
      weights[seat] = w;
      totalWeight += w;
    }

    if (totalWeight > 0) {
      for (const seat of targetSeats) {
        const prob = weights[seat] / totalWeight;
        distributions[seat].cardProbabilities[card.id] = prob;
        distributions[seat].suitExpectedCounts[card.suit] += prob;
        if (['A', 'K', 'Q', 'J'].includes(card.rank)) {
          const hcpVal = card.rank === 'A' ? 4 : card.rank === 'K' ? 3 : card.rank === 'Q' ? 2 : 1;
          distributions[seat].expectedHCP += prob * hcpVal;
        }
      }
    }
  }

  // Finalize void probabilities
  for (const seat of otherSeats) {
    const dist = distributions[seat];
    const b = beliefs[seat];
    for (const suit of SUITS) {
      if (b.voids[suit]) {
        dist.suitVoidProbabilities[suit] = 1.0;
        dist.suitExpectedCounts[suit] = 0;
      } else if (unseenCountBySuit[suit] === 0) {
        dist.suitVoidProbabilities[suit] = 1.0;
        dist.suitExpectedCounts[suit] = 0;
      } else {
        const unseenInSuit = unseenCards.filter((c) => c.suit === suit);
        let probAllAbsent = 1.0;
        for (const c of unseenInSuit) {
          probAllAbsent *= (1.0 - (dist.cardProbabilities[c.id] || 0));
        }
        dist.suitVoidProbabilities[suit] = Math.min(1.0, Math.max(0.0, probAllAbsent));
      }
    }
  }

  return {
    unseenCards,
    unseenCountBySuit,
    playerDistributions: distributions,
    getCardProbability: (seat: Seat, cardId: string) => distributions[seat]?.cardProbabilities[cardId] ?? 0,
    getMasterProbability: (seat: Seat, suit: Suit) => {
      const unseenInSuit = unseenCards.filter((c) => c.suit === suit);
      if (unseenInSuit.length === 0) return 0;
      unseenInSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      return distributions[seat]?.cardProbabilities[unseenInSuit[0].id] ?? 0;
    },
  };
}

// Count remaining opponent trumps using Bayesian posterior distributions
export function countRemainingOpponentTrumps(
  gameState: GameState,
  mySeat: Seat,
  trumpSuit: TrumpSuit
): number {
  if (trumpSuit === 'NT') return 0;
  const partner = getPartner(mySeat);
  const opp1 = getNextSeat(mySeat);
  const opp2 = getNextSeat(partner);
  const myHand = gameState.hands[mySeat] || [];
  const myTrumps = myHand.filter((c) => c.suit === trumpSuit).length;

  let trumpsPlayed = 0;
  let opp1TrumpsPlayed = 0;
  let opp2TrumpsPlayed = 0;
  for (const trick of gameState.tricksHistory || []) {
    for (const p of trick.cards) {
      if (p.card.suit === trumpSuit) {
        trumpsPlayed++;
        if (p.seat === opp1) opp1TrumpsPlayed++;
        else if (p.seat === opp2) opp2TrumpsPlayed++;
      }
    }
  }
  for (const p of gameState.currentTrick || []) {
    if (p.card.suit === trumpSuit) {
      trumpsPlayed++;
      if (p.seat === opp1) opp1TrumpsPlayed++;
      else if (p.seat === opp2) opp2TrumpsPlayed++;
    }
  }

  // Known remaining trumps outside bot's hand
  const trumpsOutsideMyHand = Math.max(0, 13 - trumpsPlayed - myTrumps);
  if (trumpsOutsideMyHand === 0) return 0;

  const beliefs = extractBeliefState(gameState);
  const opp1RemainingCards = gameState.cardsCount?.[opp1] ?? gameState.hands?.[opp1]?.length ?? 0;
  const opp2RemainingCards = gameState.cardsCount?.[opp2] ?? gameState.hands?.[opp2]?.length ?? 0;
  const opp1IsVoid = beliefs[opp1].voids[trumpSuit] || opp1RemainingCards === 0;
  const opp2IsVoid = beliefs[opp2].voids[trumpSuit] || opp2RemainingCards === 0;

  if (opp1IsVoid && opp2IsVoid) {
    return 0;
  }

  if (beliefs[partner].voids[trumpSuit]) {
    return trumpsOutsideMyHand;
  }

  // If opponents have already played 4+ trumps across tricks and one opponent showed void:
  if (opp1TrumpsPlayed + opp2TrumpsPlayed >= 4 && (opp1IsVoid || opp2IsVoid)) {
    return 0;
  }

  // Use Bayesian posterior distributions to estimate opponent trumps
  const bayesian = reconstructHandProbabilities(gameState, mySeat);
  const opp1Expected = opp1IsVoid ? 0 : (bayesian.playerDistributions[opp1]?.suitExpectedCounts[trumpSuit] || 0);
  const opp2Expected = opp2IsVoid ? 0 : (bayesian.playerDistributions[opp2]?.suitExpectedCounts[trumpSuit] || 0);
  const expectedTotal = opp1Expected + opp2Expected;

  if (expectedTotal < 0.75) {
    return 0;
  }

  return Math.min(trumpsOutsideMyHand, Math.max(0, Math.round(expectedTotal)));
}

// -------------------------------------------------------------
// World Determinization / Belief Sampler
// -------------------------------------------------------------

export function sampleConsistentDeals(
  gameState: GameState,
  mySeat: Seat,
  count: number = 5
): Array<Record<Seat, Card[]>> {
  const myHand = gameState.hands[mySeat] || [];
  const knownPlayed = new Set<string>();

  for (const card of myHand) knownPlayed.add(card.id);
  for (const trick of gameState.tricksHistory) {
    for (const play of trick.cards) knownPlayed.add(play.card.id);
  }
  for (const play of gameState.currentTrick) knownPlayed.add(play.card.id);

  const unknownCards: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const id = `${rank}${suit}`;
      if (!knownPlayed.has(id)) {
        unknownCards.push({ id, suit, rank });
      }
    }
  }

  const otherSeats: Seat[] = (['North', 'West', 'South', 'East'] as Seat[]).filter(
    (s) => s !== mySeat
  );

  const neededCounts: Record<Seat, number> = {
    North: gameState.cardsCount?.North ?? gameState.hands?.North?.length ?? 0,
    West: gameState.cardsCount?.West ?? gameState.hands?.West?.length ?? 0,
    South: gameState.cardsCount?.South ?? gameState.hands?.South?.length ?? 0,
    East: gameState.cardsCount?.East ?? gameState.hands?.East?.length ?? 0,
  };

  // Sanity check: Ensure total needed cards do not exceed available unknown cards
  const totalNeeded = otherSeats.reduce((acc, s) => acc + neededCounts[s], 0);
  if (totalNeeded > unknownCards.length) {
    for (const s of otherSeats) {
      const alreadyPlayed = gameState.currentTrick.some((p) => p.seat === s);
      neededCounts[s] = Math.max(0, myHand.length - (alreadyPlayed ? 1 : 0));
    }
  }

  const beliefs = extractBeliefState(gameState);
  const bayesian = reconstructHandProbabilities(gameState, mySeat);
  const sampledWorlds: Array<Record<Seat, Card[]>> = [];

  // Sort unknown cards so that suits with fewer eligible players are placed first (Most Constrained First)
  const suitFlexibility: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const s of SUITS) {
    suitFlexibility[s] = otherSeats.filter((seat) => !beliefs[seat].voids[s]).length;
  }

  let nodeCount = 0;
  const MAX_CSP_NODES = 1500;

  function backtrackCSP(
    cards: Card[],
    cardIdx: number,
    candidateHands: Record<Seat, Card[]>
  ): boolean {
    if (otherSeats.every((s) => candidateHands[s].length === neededCounts[s])) {
      return true;
    }
    if (cardIdx >= cards.length) {
      return false;
    }
    if (++nodeCount > MAX_CSP_NODES) {
      return false;
    }

    const card = cards[cardIdx];
    const eligible = otherSeats.filter(
      (s) => candidateHands[s].length < neededCounts[s] && !beliefs[s].voids[card.suit]
    );

    // Weighted shuffle of eligible seats according to Bayesian probability for diversity across trials
    const weightedEligible = eligible.map((s) => ({
      seat: s,
      score: (bayesian.getCardProbability(s, card.id) + 0.1) * (0.5 + Math.random()),
    }));
    weightedEligible.sort((a, b) => b.score - a.score);
    const sortedSeats = weightedEligible.map((x) => x.seat);

    for (const targetSeat of sortedSeats) {
      candidateHands[targetSeat].push(card);
      if (backtrackCSP(cards, cardIdx + 1, candidateHands)) {
        return true;
      }
      candidateHands[targetSeat].pop();
    }

    return false;
  }

  for (let attempt = 0; attempt < count * 4 && sampledWorlds.length < count; attempt++) {
    nodeCount = 0;
    const shuffled = [...unknownCards];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    // Sort by flexibility ascending (most constrained suits dealt first)
    shuffled.sort((a, b) => suitFlexibility[a.suit] - suitFlexibility[b.suit]);

    const candidateHands: Record<Seat, Card[]> = {
      North: mySeat === 'North' ? [...myHand] : [],
      West: mySeat === 'West' ? [...myHand] : [],
      South: mySeat === 'South' ? [...myHand] : [],
      East: mySeat === 'East' ? [...myHand] : [],
    };

    if (backtrackCSP(shuffled, 0, candidateHands)) {
      sampledWorlds.push(candidateHands);
    }
  }

  // Fallback: If constrained sampling failed due to contradictory beliefs, assign remaining cards
  if (sampledWorlds.length === 0) {
    const candidateHands: Record<Seat, Card[]> = {
      North: mySeat === 'North' ? [...myHand] : [],
      West: mySeat === 'West' ? [...myHand] : [],
      South: mySeat === 'South' ? [...myHand] : [],
      East: mySeat === 'East' ? [...myHand] : [],
    };
    let idx = 0;
    for (const s of otherSeats) {
      const countNeeded = neededCounts[s];
      candidateHands[s] = unknownCards.slice(idx, idx + countNeeded);
      idx += countNeeded;
    }
    sampledWorlds.push(candidateHands);
  }

  return sampledWorlds;
}

// -------------------------------------------------------------
// Master Card Tracker (Promoted Winners)
// -------------------------------------------------------------

/**
 * Determines whether a given card is currently the highest remaining unplayed card in its suit.
 * (e.g. Ace is always master; King is master if Ace has been played; Queen is master if Ace & King have been played).
 */
export function isMasterCard(card: Card, gameState: GameState): boolean {
  const suit = card.suit;
  const rankVal = RANK_VALUES[card.rank];
  if (rankVal === 14) return true; // Ace is always the natural master card

  // Collect all played cards of this suit from tricks history and current trick
  const playedRanks = new Set<string>();
  for (const trick of gameState.tricksHistory || []) {
    for (const p of trick.cards || []) {
      if (p.card.suit === suit) {
        playedRanks.add(p.card.rank);
      }
    }
  }
  for (const p of gameState.currentTrick || []) {
    if (p.card.suit === suit) {
      playedRanks.add(p.card.rank);
    }
  }

  // Check if every rank strictly higher than card.rank has already been played
  for (const r of RANKS) {
    if (RANK_VALUES[r] > rankVal && !playedRanks.has(r)) {
      return false;
    }
  }

  return true;
}

// -------------------------------------------------------------
// Exact Micro-DDS (Alpha-Beta Minimax Solver for Mid & Endgame Tricks)
// -------------------------------------------------------------

/**
 * Exact Alpha-Beta Minimax Solver for double-dummy mid/endgame play (tricks 8-13, <= 6 cards per player).
 * Computes the exact maximum number of remaining tricks targetTeam can win against optimal defense.
 */
export function solveMicroDDS(
  hands: Record<Seat, Card[]>,
  trumpSuit: TrumpSuit,
  targetTeam: 'TeamA' | 'TeamB',
  leader: Seat,
  currentTrickCards: Array<{ seat: Seat; card: Card }> = [],
  alpha: number = 0,
  beta: number = 13,
  nodeCounter: { count: number; aborted?: boolean } = { count: 0 }
): number {
  const totalRemaining =
    hands.North.length +
    hands.West.length +
    hands.South.length +
    hands.East.length +
    currentTrickCards.length;
  if (totalRemaining === 0) {
    return 0;
  }

  // Micro-DDS handles up to 6 cards per player (<= 24 cards total).
  // If node budget is exceeded, mark aborted so callers NEVER trust a corrupted 0 bound!
  if (totalRemaining > 24 || ++nodeCounter.count > 25000) {
    nodeCounter.aborted = true;
    return isFinite(alpha) ? alpha : 0;
  }

  const currentSeat: Seat =
    currentTrickCards.length === 0
      ? leader
      : getNextSeat(currentTrickCards[currentTrickCards.length - 1].seat);
  const hand = hands[currentSeat];
  if (!hand || hand.length === 0) {
    return 0;
  }

  const ledSuit = currentTrickCards.length === 0 ? null : currentTrickCards[0].card.suit;
  let legalCards = ledSuit ? hand.filter((c) => c.suit === ledSuit) : hand;
  if (legalCards.length === 0) {
    legalCards = hand;
  }

  const isMaximizer = getTeam(currentSeat) === targetTeam;
  let bestVal = isMaximizer ? -1 : 999;

  // Move ordering: try higher cards first (and trumps first when void) for faster alpha-beta cutoffs
  const sortedCards = [...legalCards].sort((a, b) => {
    const aTrump = trumpSuit !== 'NT' && a.suit === trumpSuit ? 1 : 0;
    const bTrump = trumpSuit !== 'NT' && b.suit === trumpSuit ? 1 : 0;
    if (aTrump !== bTrump) return bTrump - aTrump;
    if (a.suit !== b.suit) return a.suit.localeCompare(b.suit);
    return RANK_VALUES[b.rank] - RANK_VALUES[a.rank];
  });

  // Equivalent-card pruning: skip adjacent-rank sibling cards in the same suit (e.g. 9S & 8S)
  // when no intervening rank exists in any remaining hand! Cuts branching factor by 3x-10x with 0 accuracy loss.
  const orderedCards: Card[] = [];
  for (let i = 0; i < sortedCards.length; i++) {
    const c = sortedCards[i];
    if (i > 0 && sortedCards[i - 1].suit === c.suit) {
      const prevRank = RANK_VALUES[sortedCards[i - 1].rank];
      const currRank = RANK_VALUES[c.rank];
      if (prevRank - currRank === 1) {
        continue; // Strictly touching in same hand -> 100% strategically equivalent
      }
    }
    orderedCards.push(c);
  }

  for (let i = 0; i < orderedCards.length; i++) {
    const card = orderedCards[i];
    const cardIdx = hand.indexOf(card);
    hand.splice(cardIdx, 1);

    let score: number;
    if (currentTrickCards.length === 3) {
      // Trick completes
      const completedTrick = [
        currentTrickCards[0],
        currentTrickCards[1],
        currentTrickCards[2],
        { seat: currentSeat, card },
      ];
      const trickWinner = evaluateTrickWinner(completedTrick, trumpSuit).winner;
      const trickPoint = getTeam(trickWinner) === targetTeam ? 1 : 0;

      const rem = solveMicroDDS(
        hands,
        trumpSuit,
        targetTeam,
        trickWinner,
        [],
        alpha - trickPoint,
        beta - trickPoint,
        nodeCounter
      );
      score = trickPoint + rem;
    } else {
      currentTrickCards.push({ seat: currentSeat, card });
      score = solveMicroDDS(
        hands,
        trumpSuit,
        targetTeam,
        leader,
        currentTrickCards,
        alpha,
        beta,
        nodeCounter
      );
      currentTrickCards.pop();
    }

    // Undo move
    hand.splice(cardIdx, 0, card);

    if (nodeCounter.aborted) {
      return bestVal >= 0 && bestVal < 999 ? bestVal : 0;
    }

    if (isMaximizer) {
      if (score > bestVal) bestVal = score;
      if (bestVal > alpha) alpha = bestVal;
      if (alpha >= beta) break; // Beta cutoff
    } else {
      if (score < bestVal) bestVal = score;
      if (bestVal < beta) beta = bestVal;
      if (beta <= alpha) break; // Alpha cutoff
    }
  }

  return bestVal;
}

/**
 * Backward-compatibility wrapper for solveDoubleDummyTricks
 */
export function solveDoubleDummyTricks(
  hands: Record<Seat, Card[]>,
  trumpSuit: TrumpSuit,
  targetTeam: 'TeamA' | 'TeamB',
  leader: Seat,
  currentTrickCards: Array<{ seat: Seat; card: Card }> = [],
  depthLimit: number = 13
): number {
  return solveMicroDDS(hands, trumpSuit, targetTeam, leader, currentTrickCards);
}

/**
 * Evaluates candidate legal moves in the endgame (remaining hand <= 6 cards)
 * using exact Micro-DDS across 8 belief-consistent sampled worlds (Multi-World PIMC)
 * with principled card-play tie-breakers (3rd/4th-hand winning, A-K/honor protection,
 * partner first-discard awareness, and declarer trump extraction).
 */
export function getMicroDDSCardPlay(
  gameState: GameState,
  seat: Seat,
  trumpSuit: TrumpSuit,
  policyOverride?: BotPolicyData
): Card | null {
  const hand = gameState.hands[seat];
  if (!hand || hand.length === 0) return null;

  const policy = policyOverride || getActiveBotPolicy();
  const honorProtection = policy.tacticalParameters?.honorDiscardProtection ?? 2.0;
  const thirdHandHigh = policy.tacticalParameters?.thirdHandHighMultiplier ?? 1.3;

  const trick = gameState.currentTrick;
  const isOpeningLead = trick.length === 0;
  const isThirdHand = trick.length === 2;
  const isFourthHand = trick.length === 3;
  const ledSuit = isOpeningLead ? null : trick[0].card.suit;

  const legalCards = hand.filter((c) => isCardLegal(c, hand, ledSuit));
  if (legalCards.length <= 1) {
    return legalCards[0] || null;
  }

  // Sample belief-consistent worlds (12 in fast <=4 card endgames, 8 for 5-6 cards)
  const worldCount = hand.length <= 4 ? 12 : 8;
  const worlds = sampleConsistentDeals(gameState, seat, worldCount);
  if (worlds.length === 0) return null;

  const myTeam = getTeam(seat);
  const partner = getPartner(seat);
  const isDeclarerTeam = Boolean(gameState.declarer && getTeam(gameState.declarer) === myTeam);
  const leader = isOpeningLead ? seat : trick[0].seat;
  const oppWinningBeforePlay =
    !isOpeningLead && evaluateTrickWinner(trick, trumpSuit).winner !== partner;
  const partnerAvoidSuit = isOpeningLead ? getPartnerAvoidSuit(gameState, seat, trumpSuit) : null;
  const oppTrumpsLeft =
    isOpeningLead && trumpSuit !== 'NT' ? countRemainingOpponentTrumps(gameState, seat, trumpSuit) : 0;

  let bestCard = legalCards[0];
  let maxAvgScore = -999;
  let validCandidateCount = 0;

  // Helper to check if a candidate beats the current trick leader immediately
  const beatsTrickNow = (c: Card): boolean => {
    if (isOpeningLead) return false;
    return evaluateTrickWinner([...trick, { seat, card: c }], trumpSuit).winner === seat;
  };

  // Principled tie-breaker score (higher is better) when two moves tie on expected tricks
  const getTieBreakScore = (c: Card): number => {
    let score = 0;
    const isTrump = trumpSuit !== 'NT' && c.suit === trumpSuit;
    const isMaster = isMasterCard(c, gameState);
    const isDiscard = !isOpeningLead && ledSuit !== null && c.suit !== ledSuit && !isTrump;

    // 1. In 4th hand (or 3rd hand in-suit), strictly prefer beating opponent's winning card
    if (oppWinningBeforePlay) {
      if (isFourthHand && beatsTrickNow(c)) score += 100;
      else if (isThirdHand && c.suit === ledSuit && thirdHandHigh >= 1.0 && beatsTrickNow(c)) score += 60;
    }

    // 2. When discarding off-suit: strictly protect Aces, Masters, Kings, and A-K strong suits
    if (isDiscard) {
      if (isMaster) score -= 80;
      if (c.rank === 'A') score -= 90;
      else if (c.rank === 'K' && honorProtection >= 1.5) score -= 55;
      else if (c.rank === 'Q' && honorProtection >= 2.2) score -= 25;

      const inSuit = hand.filter((h) => h.suit === c.suit);
      const hasAK = inSuit.some((h) => h.rank === 'A') && inSuit.some((h) => h.rank === 'K');
      if (hasAK && honorProtection >= 1.5) score -= 45;
      // Prefer discarding lower rank cards from weaker suits
      score -= calculateHCP(inSuit) * 1.5;
      score -= RANK_VALUES[c.rank] * 0.5;
      return score;
    }

    // 3. On lead: avoid partner's first-discarded worst suit, strongly prefer cashing guaranteed masters,
    //    and favor declarer trump draw when >= 2 opp trumps left
    if (isOpeningLead) {
      if (partnerAvoidSuit && c.suit === partnerAvoidSuit && !isMaster) score -= 35;
      if (isDeclarerTeam && isTrump && oppTrumpsLeft >= 2) score += 20;
      if (isTrump && oppTrumpsLeft === 0) score -= 50;
      if (isMaster && (!isTrump || oppTrumpsLeft > 0)) score += 35;
    }

    // 4. Conserve trumps and high honors when otherwise tied
    if (isTrump && !isOpeningLead && !beatsTrickNow(c)) score -= 20;
    if (!isOpeningLead && !beatsTrickNow(c) && isMaster) score -= 40;
    score -= RANK_VALUES[c.rank] * 0.4;
    return score;
  };

  for (const cand of legalCards) {
    let cardScoreSum = 0;
    let completedWorlds = 0;

    for (const deal of worlds) {
      const simHands: Record<Seat, Card[]> = {
        North: [...deal.North],
        West: [...deal.West],
        South: [...deal.South],
        East: [...deal.East],
      };

      const candIdx = simHands[seat].findIndex((c) => c.id === cand.id);
      if (candIdx !== -1) {
        simHands[seat].splice(candIdx, 1);
      }

      const counter: { count: number; aborted?: boolean } = { count: 0, aborted: false };
      let tricksWon = 0;
      const remLimit = Math.max(4, hand.length);
      if (trick.length === 3) {
        const completedTrick = [...trick, { seat, card: cand }];
        const trickWinner = evaluateTrickWinner(completedTrick, trumpSuit).winner;
        const trickPt = getTeam(trickWinner) === myTeam ? 1 : 0;
        const rem = solveMicroDDS(simHands, trumpSuit, myTeam, trickWinner, [], 0, remLimit, counter);
        tricksWon = trickPt + rem;
      } else {
        const ongoingTrick = [...trick, { seat, card: cand }];
        tricksWon = solveMicroDDS(simHands, trumpSuit, myTeam, leader, ongoingTrick, 0, remLimit, counter);
      }

      if (!counter.aborted) {
        cardScoreSum += tricksWon;
        completedWorlds++;
      }
    }

    // If search aborted on most worlds, do NOT trust partial/poisoned numbers!
    if (completedWorlds < Math.ceil(worlds.length / 2)) {
      return null;
    }

    validCandidateCount++;
    const avgScore = cardScoreSum / completedWorlds;

    if (avgScore > maxAvgScore + 1e-6) {
      maxAvgScore = avgScore;
      bestCard = cand;
    } else if (Math.abs(avgScore - maxAvgScore) <= 1e-6) {
      if (getTieBreakScore(cand) > getTieBreakScore(bestCard)) {
        bestCard = cand;
      }
    }
  }

  return validCandidateCount > 0 ? bestCard : null;
}

// -------------------------------------------------------------
// Partnership Signaling System (Attitude, Count, Suit-Preference)
// -------------------------------------------------------------

export type AttitudeSignal = 'encourage' | 'discourage';
export type CountSignal = 'even' | 'odd';

export function getAttitudeSignalCard(
  legalCardsInSuit: Card[],
  partnerLedCard: Card,
  isNT: boolean,
  hasTrumps: boolean = false
): Card {
  if (legalCardsInSuit.length <= 1) return legalCardsInSuit[0];

  // Attitude signals are given with spot cards (rank <= 9) to conserve master honors
  const spotCards = legalCardsInSuit.filter((c) => RANK_VALUES[c.rank] <= 9);
  const honors = legalCardsInSuit.filter((c) => RANK_VALUES[c.rank] >= 10);

  // Attitude evaluation:
  // Encourage when holding:
  // 1. Supporting honor (K/Q under A, A/Q under K, J/10 under Q)
  // 2. Doubleton in suit contract with side trumps (can ruff 3rd round)
  // 3. Length in NT (4+ cards in the suit)
  const hasSupportingHonor =
    (partnerLedCard.rank === 'A' && honors.some((c) => c.rank === 'K' || c.rank === 'Q')) ||
    (partnerLedCard.rank === 'K' && honors.some((c) => c.rank === 'A' || c.rank === 'Q')) ||
    (partnerLedCard.rank === 'Q' && (honors.some((c) => c.rank === 'J') || honors.some((c) => c.rank === '10')));
  const hasDoubletonRuff = !isNT && hasTrumps && legalCardsInSuit.length === 2;
  const hasNtLength = isNT && legalCardsInSuit.length >= 4;

  const shouldEncourage = hasSupportingHonor || hasDoubletonRuff || hasNtLength;

  if (spotCards.length > 0) {
    spotCards.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
    // High spot (9, 8, 7) encourages; low spot (2, 3, 4) discourages
    return shouldEncourage ? spotCards[0] : spotCards[spotCards.length - 1];
  }

  // If only honors remain, conserve highest honor by playing lowest honor
  const sortedHonors = [...honors].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
  return sortedHonors[0];
}

export function interpretPartnerAttitude(
  gameState: GameState,
  mySeat: Seat,
  suit: Suit
): AttitudeSignal | 'unknown' {
  const partner = getPartner(mySeat);
  for (let t = (gameState.tricksHistory?.length || 0) - 1; t >= 0; t--) {
    const trick = gameState.tricksHistory[t];
    if (trick.cards.length >= 2 && trick.cards[0].seat === mySeat && trick.cards[0].card.suit === suit) {
      const myCard = trick.cards[0].card;
      if (['A', 'K', 'Q'].includes(myCard.rank)) {
        const partnerPlay = trick.cards.find((p) => p.seat === partner);
        if (partnerPlay && partnerPlay.card.suit === suit) {
          const rankVal = RANK_VALUES[partnerPlay.card.rank];
          if (rankVal >= 7) return 'encourage';
          if (rankVal <= 4) return 'discourage';
          // For spot 5 or 6, check if higher spots were already accounted for in my hand or tricks
          const myHand = gameState.hands[mySeat] || [];
          const knownSpots = new Set<string>();
          for (const c of myHand) if (c.suit === suit) knownSpots.add(c.rank);
          for (const prevTrick of gameState.tricksHistory) {
            for (const p of prevTrick.cards) if (p.card.suit === suit) knownSpots.add(p.card.rank);
          }
          const higherSpotsRemaining = ['7', '8', '9'].filter((r) => !knownSpots.has(r));
          if (higherSpotsRemaining.length === 0) return 'encourage';
          return 'discourage';
        }
      }
      break; // Only evaluate the most recent lead in this suit
    }
  }
  return 'unknown';
}

export function getCountSignalCard(
  legalCardsInSuit: Card[],
  playedCountInSuit: number
): Card {
  if (legalCardsInSuit.length <= 1) return legalCardsInSuit[0];

  const totalHeldOriginally = legalCardsInSuit.length + playedCountInSuit;
  const isEvenLength = totalHeldOriginally % 2 === 0;

  // Count echo is strictly given with low spot cards (rank <= 8) to never squander honors or stoppers
  const echoSpotCards = legalCardsInSuit.filter((c) => RANK_VALUES[c.rank] <= 8);
  if (echoSpotCards.length >= 2) {
    echoSpotCards.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
    // High-Low Echo: play higher spot first, lower spot second
    return isEvenLength && playedCountInSuit === 0 ? echoSpotCards[0] : echoSpotCards[echoSpotCards.length - 1];
  }

  // Fallback: lowest card to conserve honors and stoppers
  const sorted = [...legalCardsInSuit].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
  return sorted[0];
}

export function interpretPartnerCount(
  gameState: GameState,
  mySeat: Seat,
  suit: Suit
): CountSignal | 'unknown' {
  const partner = getPartner(mySeat);
  const partnerPlaysInSuit: Card[] = [];

  for (const trick of gameState.tricksHistory || []) {
    const play = trick.cards.find((p) => p.seat === partner);
    if (play && play.card.suit === suit) {
      partnerPlaysInSuit.push(play.card);
    }
  }

  if (partnerPlaysInSuit.length >= 2) {
    const r1 = RANK_VALUES[partnerPlaysInSuit[0].rank];
    const r2 = RANK_VALUES[partnerPlaysInSuit[1].rank];
    // Count signals are strictly encoded with spot cards (<= 9). If either card is an honor (>= 10), it was played for trick-taking, not count!
    if (r1 <= 9 && r2 <= 9) {
      if (r1 > r2) return 'even';
      if (r1 < r2) return 'odd';
    }
  }
  return 'unknown';
}

/**
 * Convention #11 (BIDDING_CONVENTIONS.md Section 6):
 * Void Discard = Lowest Card from Worst Suit ("Do Not Play This Suit").
 * - Always discards the LOWEST card of the player's weakest/worst safe suit.
 * - First void discard of the round specifically signals partner to AVOID that suit.
 * - Strictly preserves Ace/master cards and K-x / Q-x-x guards via 4-tier safety pools.
 */
export function getSuitPreferenceDiscard(
  gameState: GameState,
  seat: Seat,
  legalCards: Card[],
  trumpSuit: TrumpSuit,
  policyOverride?: BotPolicyData
): Card {
  if (legalCards.length === 1) return legalCards[0];

  const policy = policyOverride || getActiveBotPolicy();
  const honorProtection = policy.tacticalParameters?.honorDiscardProtection ?? 2.0;

  const ledSuit = gameState.currentTrick?.[0]?.card.suit;
  const candidateSuits = SUITS.filter((s) => s !== ledSuit && (trumpSuit === 'NT' || s !== trumpSuit));

  // Filter strictly to non-trump cards whenever any non-trump legal cards exist
  const nonTrumpLegal = legalCards.filter((c) => trumpSuit === 'NT' || c.suit !== trumpSuit);
  const pool = nonTrumpLegal.length > 0 ? nonTrumpLegal : legalCards;

  if (candidateSuits.length <= 1) {
    const sorted = [...pool].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
    return sorted[0];
  }

  // Classify every card in pool into strict safety tiers so we NEVER discard an Ace,
  // master winner, strong A-K suit card, or unguard a K-x when safe spot discards exist!
  const isCardMaster = (c: Card) => isMasterCard(c, gameState);
  const cardsInSuit = (s: Suit) => (gameState.hands[seat] || []).filter((c) => c.suit === s);

  // Check if discarding card `c` unguards a K-x / Q-x / Q-x-x stopper or sheds from a strong A-K suit
  const wouldUnguardHonor = (c: Card): boolean => {
    const inS = cardsInSuit(c.suit);
    const hasA = inS.some((x) => x.rank === 'A');
    const hasK = inS.some((x) => x.rank === 'K');
    const hasQ = inS.some((x) => x.rank === 'Q');
    if (honorProtection >= 1.5 && hasA && hasK) return true; // Preserve A-K running/strong suit
    if (hasK && inS.length === 2 && c.rank !== 'K') return true; // K-x guard
    if (honorProtection >= 1.5 && hasQ && inS.length === 2 && c.rank !== 'Q') return true; // Q-x doubleton stopper guard
    if (hasQ && inS.length === 3 && c.rank !== 'Q') return true; // Q-x-x guard
    if (honorProtection >= 2.2 && hasK && inS.length <= 3) return true; // Extra K-x-x guard when protection is high
    return false;
  };

  // Tier 1: Non-master spot cards (<= 10) that do NOT unguard a K-x / Q-x-x / A-K suit
  const tier1SafeSpots = pool.filter(
    (c) => RANK_VALUES[c.rank] <= 10 && !isCardMaster(c) && !wouldUnguardHonor(c)
  );
  // Tier 2: Any non-master spot card (<= 10) even if it unguards a Q-x-x / K-x
  const tier2AnySpots = pool.filter((c) => RANK_VALUES[c.rank] <= 10 && !isCardMaster(c));
  // Tier 3: Non-master J/Q/K honors (never Aces/masters; prefer shedding J/Q before K when protection is high)
  const tier3NonMasterHonors = pool.filter(
    (c) => !isCardMaster(c) && c.rank !== 'A' && (honorProtection < 1.5 || c.rank !== 'K')
  );
  const tier3bNonMasterKings = pool.filter((c) => !isCardMaster(c) && c.rank !== 'A');
  // Tier 4: Last resort (only if EVERY single non-trump card is an Ace/Master!)
  const safePool =
    tier1SafeSpots.length > 0
      ? tier1SafeSpots
      : tier2AnySpots.length > 0
      ? tier2AnySpots
      : tier3NonMasterHonors.length > 0
      ? tier3NonMasterHonors
      : tier3bNonMasterKings.length > 0
      ? tier3bNonMasterKings
      : pool;

  // Only pick discard suits that ACTUALLY HAVE a card in safePool!
  const discardableSuits = candidateSuits.filter((s) => safePool.some((c) => c.suit === s));
  if (discardableSuits.length === 0) {
    const sorted = [...safePool].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
    return sorted[0];
  }

  // Evaluate each suit's strength (honors weighted by live honorDiscardProtection + length + master presence)
  // and discard from the WORST suit.
  const priorFirstDiscard = getFirstVoidDiscardedSuit(gameState, seat, trumpSuit);
  const hcpWeight = 1.5 * honorProtection;
  const suitStrength = (s: Suit): number => {
    const inS = cardsInSuit(s);
    const hcp = calculateHCP(inS);
    const hasMaster = inS.some((c) => isCardMaster(c));
    return hcp * hcpWeight + inS.length * 1.5 + (hasMaster ? 4 : 0);
  };

  const suitsToConsider = [...discardableSuits].sort((a, b) => {
    // Prefer continuing to discard from our already-signaled worst suit if still safe
    if (priorFirstDiscard && a === priorFirstDiscard && b !== priorFirstDiscard) return -1;
    if (priorFirstDiscard && b === priorFirstDiscard && a !== priorFirstDiscard) return 1;
    return suitStrength(a) - suitStrength(b); // Weakest / worst suit first
  });

  const worstSuit = suitsToConsider[0];
  const cardsInWorstSuit = safePool.filter((c) => c.suit === worstSuit);
  // ALWAYS discard the LOWEST card of the worst suit!
  cardsInWorstSuit.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
  return cardsInWorstSuit[0];
}

/**
 * Returns the VERY FIRST suit discarded by `targetSeat` when void in the led suit
 * (excluding trump ruffs). Per BIDDING_CONVENTIONS.md Section 6, the first void discard
 * is the primary signal of a player's worst / least-wanted suit.
 */
export function getFirstVoidDiscardedSuit(
  gameState: GameState,
  targetSeat: Seat,
  trumpSuit: TrumpSuit
): Suit | null {
  for (let t = 0; t < (gameState.tricksHistory?.length || 0); t++) {
    const trick = gameState.tricksHistory[t];
    const play = trick.cards.find((p) => p.seat === targetSeat);
    if (!play) continue;
    if (play.card.suit !== trick.ledSuit && (trumpSuit === 'NT' || play.card.suit !== trumpSuit)) {
      return play.card.suit;
    }
  }
  if (gameState.currentTrick && gameState.currentTrick.length > 1) {
    const ledSuit = gameState.currentTrick[0].card.suit;
    const play = gameState.currentTrick.find((p) => p.seat === targetSeat);
    if (play && play.card.suit !== ledSuit && (trumpSuit === 'NT' || play.card.suit !== trumpSuit)) {
      return play.card.suit;
    }
  }
  return null;
}

/**
 * Returns the suit partner signaled to AVOID via their first void discard.
 */
export function getPartnerAvoidSuit(
  gameState: GameState,
  mySeat: Seat,
  trumpSuit: TrumpSuit
): Suit | null {
  return getFirstVoidDiscardedSuit(gameState, getPartner(mySeat), trumpSuit);
}

/**
 * Interprets partner's first void discard as an avoid-suit signal.
 * Returns the avoided suit (or null if partner has not made a void discard yet).
 */
export function interpretPartnerDiscard(
  gameState: GameState,
  mySeat: Seat,
  trumpSuit: TrumpSuit
): Suit | null {
  return getPartnerAvoidSuit(gameState, mySeat, trumpSuit);
}

// -------------------------------------------------------------
// Partnership Suit Coordination & Contract Horizon Utilities
// -------------------------------------------------------------

export function getTricksNeededForContract(gameState: GameState, mySeat: Seat): number {
  const bid = gameState.winningBid;
  if (!bid || bid.type === 'pass') return 7;
  const myTeam = getTeam(mySeat);
  const isMyTeamDeclarer = gameState.declarer ? getTeam(gameState.declarer) === myTeam : true;
  const targetTricks = 6 + (bid.level || 1);
  const myTeamTricksWon = gameState.teamTricksWon?.[myTeam] ?? 0;
  if (isMyTeamDeclarer) {
    return Math.max(0, targetTricks - myTeamTricksWon);
  } else {
    // Defending team: target is to set declarer (14 - targetTricks)
    const neededToSet = 14 - targetTricks;
    return Math.max(0, neededToSet - myTeamTricksWon);
  }
}

export interface PartnerSuitClue {
  suit: Suit;
  reason: string;
}

/**
 * Identifies a suit initiated or preferred by our partner from trick history,
 * honor trick wins, attitude signals, or auction bids.
 */
export function getPartnerInitiatedSuit(
  gameState: GameState,
  mySeat: Seat,
  trumpSuit: TrumpSuit
): PartnerSuitClue | null {
  const partner = getPartner(mySeat);
  const beliefs = extractBeliefState(gameState);
  const myHand = gameState.hands[mySeat] || [];

  // 1. Partner's previous leads (highest priority) - scan from most recent trick backwards
  for (let t = (gameState.tricksHistory?.length || 0) - 1; t >= 0; t--) {
    const trick = gameState.tricksHistory[t];
    if (trick.cards && trick.cards.length > 0 && trick.cards[0].seat === partner) {
      const ledSuit = trick.cards[0].card.suit;
      // In suit contract, ignore trump leads unless NT
      if (trumpSuit !== 'NT' && ledSuit === trumpSuit) continue;
      // If partner is confirmed void in this suit, skip
      if (beliefs[partner]?.voids?.[ledSuit]) continue;
      // If bot holds cards in this suit, return it!
      if (myHand.some((c) => c.suit === ledSuit)) {
        return {
          suit: ledSuit,
          reason: `partner led ${trick.cards[0].card.id} on trick ${t + 1}`,
        };
      }
    }
  }

  // 2. Suits partner won with an honor (A, K, Q, J, 10)
  for (let t = (gameState.tricksHistory?.length || 0) - 1; t >= 0; t--) {
    const trick = gameState.tricksHistory[t];
    if (trick.winner === partner && trick.winningCard) {
      const winningSuit = trick.winningCard.suit;
      if (trumpSuit !== 'NT' && winningSuit === trumpSuit) continue;
      if (beliefs[partner]?.voids?.[winningSuit]) continue;
      if (['A', 'K', 'Q', 'J', '10'].includes(trick.winningCard.rank)) {
        if (myHand.some((c) => c.suit === winningSuit)) {
          return {
            suit: winningSuit,
            reason: `partner won trick ${t + 1} with honor ${trick.winningCard.id}`,
          };
        }
      }
    }
  }

  // 3. Suits partner encouraged via attitude signal
  for (const s of SUITS) {
    if (trumpSuit !== 'NT' && s === trumpSuit) continue;
    if (beliefs[partner]?.voids?.[s]) continue;
    if (myHand.some((c) => c.suit === s)) {
      const attitude = interpretPartnerAttitude(gameState, mySeat, s);
      if (attitude === 'encourage') {
        return {
          suit: s,
          reason: `partner signaled attitude encouragement in ${s}`,
        };
      }
    }
  }

  // 4. Partner's bid suit during auction
  if (beliefs[partner]?.bidSuit) {
    const bidSuit = beliefs[partner].bidSuit!;
    if (trumpSuit === 'NT' || bidSuit !== trumpSuit) {
      if (!beliefs[partner]?.voids?.[bidSuit] && myHand.some((c) => c.suit === bidSuit)) {
        return {
          suit: bidSuit,
          reason: `partner bid ${bidSuit} during auction`,
        };
      }
    }
  }

  return null;
}

/**
 * Standard Whist / Bridge card selection for returning partner's suit:
 * - Holding 2 cards left: lead HIGHER card to unblock the suit for partner.
 * - Holding 3+ cards left: lead LOWEST card to preserve honors behind opponent.
 * - Holding touching top honors (A-K or K-Q): lead top to secure immediate trick.
 */
export function selectCardToReturnPartnerSuit(
  cardsInSuit: Card[]
): { card: Card; rule: string } {
  if (cardsInSuit.length === 1) {
    return { card: cardsInSuit[0], rule: `sole card ${cardsInSuit[0].id} in partner's suit` };
  }
  const sortedDesc = [...cardsInSuit].sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);

  // Touching top honors (A-K or K-Q): lead top honor to secure trick
  if (
    sortedDesc.length >= 2 &&
    RANK_VALUES[sortedDesc[0].rank] - RANK_VALUES[sortedDesc[1].rank] === 1 &&
    RANK_VALUES[sortedDesc[0].rank] >= 13
  ) {
    return {
      card: sortedDesc[0],
      rule: `top of touching honors ${sortedDesc[0].id}-${sortedDesc[1].id}`,
    };
  }

  // Whist Golden Rule: "High from 2, Low from 3"
  if (sortedDesc.length === 2) {
    return {
      card: sortedDesc[0],
      rule: `high card ${sortedDesc[0].id} from doubleton to unblock suit for partner`,
    };
  } else {
    const lowest = sortedDesc[sortedDesc.length - 1];
    return {
      card: lowest,
      rule: `low card ${lowest.id} from length (${sortedDesc.length} cards) to preserve honors`,
    };
  }
}

// -------------------------------------------------------------
// Grandmaster Opening Lead Engine (Trick 1)
// -------------------------------------------------------------

function inSuitSplit(inSuit: Card[], preferredRank: Rank, lowerRank: Rank): Card {
  const hasLower = inSuit.some((c) => c.rank === lowerRank);
  if (hasLower) return inSuit.find((c) => c.rank === lowerRank)!;
  return inSuit.find((c) => c.rank === preferredRank)!;
}

export function getGrandmasterOpeningLead(
  gameState: GameState,
  seat: Seat,
  trumpSuit: TrumpSuit,
  policyOverride?: BotPolicyData
): Card {
  const hand = gameState.hands[seat];
  if (!hand || hand.length === 0) throw new Error('No cards in hand for seat ' + seat);

  const policy = policyOverride || getActiveBotPolicy();
  const tp = policy.tacticalParameters;
  const partnerVoidLeadPriority = tp?.partnerVoidLeadPriority ?? 2.2;
  const unsupportedLeadPenalty = tp?.unsupportedLeadPenalty ?? 1.6;

  const isNT = trumpSuit === 'NT';
  const myTeam = getTeam(seat);
  const partner = getPartner(seat);
  const declarer = gameState.declarer;
  const isDefending = declarer ? getTeam(declarer) !== myTeam : true;
  const beliefs = extractBeliefState(gameState);

  // 1. Defending Against No Trump (NT)
  if (isNT && isDefending) {
    // 1A. Partner's bid suit (if partner bid a suit during auction, lead partner's suit!)
    if (beliefs[partner]?.bidSuit) {
      const partnerSuit = beliefs[partner].bidSuit!;
      const inPartnerSuit = hand.filter((c) => c.suit === partnerSuit);
      if (inPartnerSuit.length > 0) {
        inPartnerSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
        // 4th highest if 4+ cards, otherwise top of suit
        return inPartnerSuit.length >= 4 ? inPartnerSuit[3] : inPartnerSuit[0];
      }
    }

    // 1B. Interior Sequences in 4+ card suits (10 from A-10-9, K-10-9, Q-10-9; J from A-J-10, K-J-10; Q from A-Q-J; 9 from A-9-8, K-9-8)
    for (const suit of SUITS) {
      if (declarer && beliefs[declarer]?.bidSuit === suit) continue;
      const inSuit = hand.filter((c) => c.suit === suit);
      if (inSuit.length >= 4) {
        const ranks = new Set(inSuit.map((c) => c.rank));
        // A-10-9, K-10-9, Q-10-9 (without J) -> Lead 10!
        if (ranks.has('10') && ranks.has('9') && !ranks.has('J') && (ranks.has('A') || ranks.has('K') || ranks.has('Q'))) {
          return inSuit.find((c) => c.rank === '10')!;
        }
        // A-J-10, K-J-10 (without Q) -> Lead Jack!
        if (ranks.has('J') && ranks.has('10') && !ranks.has('Q') && (ranks.has('A') || ranks.has('K'))) {
          return inSuit.find((c) => c.rank === 'J')!;
        }
        // A-Q-J (without K) -> Lead Queen!
        if (ranks.has('A') && ranks.has('Q') && ranks.has('J') && !ranks.has('K')) {
          return inSuit.find((c) => c.rank === 'Q')!;
        }
        // A-9-8, K-9-8 (without 10) -> Lead 9!
        if (ranks.has('9') && ranks.has('8') && !ranks.has('10') && (ranks.has('A') || ranks.has('K'))) {
          return inSuit.find((c) => c.rank === '9')!;
        }
      }
    }

    // 1C. Solid Touching Honor Sequence in 4+ card suit
    for (const suit of SUITS) {
      if (declarer && beliefs[declarer]?.bidSuit === suit) continue;
      const inSuit = hand.filter((c) => c.suit === suit);
      if (inSuit.length >= 4) {
        const ranks = new Set(inSuit.map((c) => c.rank));
        if (ranks.has('K') && ranks.has('Q') && ranks.has('J')) return inSuit.find((c) => c.rank === 'K')!;
        if (ranks.has('Q') && ranks.has('J') && ranks.has('10')) return inSuit.find((c) => c.rank === 'Q')!;
        if (ranks.has('J') && ranks.has('10') && ranks.has('9')) return inSuit.find((c) => c.rank === 'J')!;
        if (ranks.has('10') && ranks.has('9') && ranks.has('8')) return inSuit.find((c) => c.rank === '10')!;
      }
    }

    // 1D. 4th-Highest of Longest & Strongest Suit
    let bestSuit: Suit | null = null;
    let maxSuitLength = -1;
    let maxSuitHcp = -1;

    for (const suit of SUITS) {
      if (declarer && beliefs[declarer]?.bidSuit === suit) continue;
      const inSuit = hand.filter((c) => c.suit === suit);
      if (inSuit.length >= 4) {
        const hcp = calculateHCP(inSuit);
        const score = inSuit.length * 10 + hcp;
        if (score > maxSuitLength * 10 + maxSuitHcp) {
          maxSuitLength = inSuit.length;
          maxSuitHcp = hcp;
          bestSuit = suit;
        }
      }
    }

    if (bestSuit) {
      const inSuit = hand.filter((c) => c.suit === bestSuit);
      inSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      return inSuit[3]; // 4th highest establishes long suit
    }

    // Passive exit: lowest card from weakest suit
    const sortedHand = [...hand].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
    return sortedHand[0];
  }

  // 2. Defending Against Suit Contracts
  if (!isNT && isDefending) {
    const trumps = hand.filter((c) => c.suit === trumpSuit);
    const hasSideTrumps = trumps.length >= 1;

    // 2A. Partner's bid suit
    if (beliefs[partner]?.bidSuit && beliefs[partner].bidSuit !== trumpSuit) {
      const pSuit = beliefs[partner].bidSuit!;
      const inPSuit = hand.filter((c) => c.suit === pSuit);
      if (inPSuit.length > 0) {
        inPSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
        return inPSuit[0];
      }
    }

    // 2B. Top of Touching Honors in Side Suits (K from A-K, K from K-Q, Q from Q-J, J from J-10, 10 from 10-9)
    for (const suit of SUITS) {
      if (suit === trumpSuit) continue;
      const inSuit = hand.filter((c) => c.suit === suit);
      const ranks = new Set(inSuit.map((c) => c.rank));
      if (ranks.has('A') && ranks.has('K')) return inSuit.find((c) => c.rank === 'K')!;
      if (ranks.has('K') && ranks.has('Q')) return inSuit.find((c) => c.rank === 'K')!;
      if (ranks.has('Q') && ranks.has('J')) return inSuit.find((c) => c.rank === 'Q')!;
      if (ranks.has('J') && ranks.has('10')) return inSuit.find((c) => c.rank === 'J')!;
      if (ranks.has('10') && ranks.has('9')) return inSuit.find((c) => c.rank === '10')!;
    }

    // 2C. Singleton Lead when holding side trumps (controlled by live partnerVoidLeadPriority)
    if (hasSideTrumps && partnerVoidLeadPriority >= 1.5) {
      const singletons: Card[] = [];
      for (const suit of SUITS) {
        if (suit === trumpSuit) continue;
        const inSuit = hand.filter((c) => c.suit === suit);
        // Singleton spot card (avoid singleton Ace/King which squanders master trick)
        if (inSuit.length === 1 && inSuit[0].rank !== 'A' && inSuit[0].rank !== 'K') {
          singletons.push(inSuit[0]);
        }
      }
      if (singletons.length > 0) {
        singletons.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
        return singletons[0];
      }
    }

    // 2D. Avoid leading away from unsupported honors or weak long side suits (controlled by unsupportedLeadPenalty)
    const safeCandidates: Array<{ card: Card; penalty: number }> = [];
    for (const card of hand) {
      if (card.suit === trumpSuit) continue;
      const inSuit = hand.filter((c) => c.suit === card.suit);
      const ranks = new Set(inSuit.map((c) => c.rank));
      const hasTouchingHonor =
        (ranks.has('A') && ranks.has('K')) ||
        (ranks.has('K') && ranks.has('Q')) ||
        (ranks.has('Q') && ranks.has('J'));
      const isUnsupportedHonorSuit =
        !hasTouchingHonor && (ranks.has('K') || ranks.has('Q') || (ranks.has('A') && inSuit.length > 1));

      if (!isUnsupportedHonorSuit) {
        // Penalize leading from weak 3+ card suits with no honor support (prefer doubletons for ruffing potential)
        const hcpInSuit = calculateHCP(inSuit);
        const isWeakLongSuit = inSuit.length >= 3 && hcpInSuit === 0;
        const isDoubletonRuffable = inSuit.length === 2 && hasSideTrumps && hcpInSuit === 0;
        const penalty =
          (isWeakLongSuit ? unsupportedLeadPenalty * 2 : 0) -
          (isDoubletonRuffable ? partnerVoidLeadPriority * 0.8 : 0) +
          RANK_VALUES[card.rank] * 0.05;
        safeCandidates.push({ card, penalty });
      }
    }

    if (safeCandidates.length > 0) {
      safeCandidates.sort((a, b) => a.penalty - b.penalty);
      return safeCandidates[0].card;
    }

    // 2E. Defensive Fallback (NEVER fall through into Declarer Lead and pull trumps for declarer!):
    // Prefer cashing an off-suit Ace (if holding 2+ Aces or short suit) or leading lowest card from longest non-trump suit.
    const nonTrumpCards = hand.filter((c) => c.suit !== trumpSuit);
    if (nonTrumpCards.length > 0) {
      const sideAces = nonTrumpCards.filter((c) => c.rank === 'A');
      if (sideAces.length > 0) {
        // Prefer cashing Ace from a short side suit (length <= 3) to establish quick winners / ruffs
        sideAces.sort((a, b) => {
          const lenA = nonTrumpCards.filter((c) => c.suit === a.suit).length;
          const lenB = nonTrumpCards.filter((c) => c.suit === b.suit).length;
          return lenA - lenB;
        });
        return sideAces[0];
      }
      nonTrumpCards.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
      return nonTrumpCards[0];
    }
  }

  // 3. Declarer Lead (or fallback):
  if (!isNT) {
    const myTrumps = hand.filter((c) => c.suit === trumpSuit);
    const trumpRanks = new Set(myTrumps.map((c) => c.rank));
    // Pull trumps safely:
    // - If holding Ace of trumps, lead Ace!
    // - If holding touching K-Q of trumps, lead King!
    // - If holding 4+ trumps without A or K-Q, lead a LOW trump (avoid crashing bare K/Q into opponent's Ace!)
    if (trumpRanks.has('A') && myTrumps.length >= 2) {
      return myTrumps.find((c) => c.rank === 'A')!;
    }
    if (trumpRanks.has('K') && trumpRanks.has('Q') && myTrumps.length >= 2) {
      return myTrumps.find((c) => c.rank === 'K')!;
    }
    if (myTrumps.length >= 4) {
      myTrumps.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
      return myTrumps[0];
    }
  } else {
    // Declarer Trick-1 Lead in No Trump (NT):
    // 3A. If holding a solid straight running suit (A-K-Q+ or A-K-J-10+), cash immediately from top!
    for (const suit of SUITS) {
      const inSuit = hand.filter((c) => c.suit === suit);
      const ranks = new Set(inSuit.map((c) => c.rank));
      if (ranks.has('A') && ranks.has('K') && (ranks.has('Q') || (ranks.has('J') && ranks.has('10'))) && inSuit.length >= 4) {
        return inSuit.find((c) => c.rank === 'A')!;
      }
    }

    // 3B. If holding >= 7 immediate top running tricks overall, start cashing from longest A-K suit!
    const straight = evaluateStraightRunningTricks(hand);
    if (straight.solidRunningTricks >= 7) {
      const akSuits = SUITS.filter((s) => {
        const inS = hand.filter((c) => c.suit === s);
        return inS.some((c) => c.rank === 'A') && inS.some((c) => c.rank === 'K');
      }).sort((a, b) => hand.filter((c) => c.suit === b).length - hand.filter((c) => c.suit === a).length);
      if (akSuits.length > 0) {
        return hand.find((c) => c.suit === akSuits[0] && c.rank === 'A')!;
      }
    }

    // 3C. Develop long working suit first via touching honor sequence (K-Q-J / K-Q-10 / Q-J-10 / J-10-9),
    //     preserving isolated side Aces as entries & stoppers!
    for (const suit of SUITS) {
      const inSuit = hand.filter((c) => c.suit === suit);
      if (inSuit.length >= 4) {
        const ranks = new Set(inSuit.map((c) => c.rank));
        if (ranks.has('K') && ranks.has('Q')) return inSuit.find((c) => c.rank === 'K')!;
        if (ranks.has('Q') && ranks.has('J')) return inSuit.find((c) => c.rank === 'Q')!;
        if (ranks.has('J') && ranks.has('10')) return inSuit.find((c) => c.rank === 'J')!;
      }
    }

    // 3D. Lead 4th-best from longest 4+ card suit (do NOT burn an isolated Ace like A-9-8-6-4 on Trick 1!)
    const longSuits = SUITS
      .map((s) => ({ suit: s, cards: hand.filter((c) => c.suit === s) }))
      .filter((x) => x.cards.length >= 4)
      .sort((a, b) => b.cards.length * 10 + calculateHCP(b.cards) - (a.cards.length * 10 + calculateHCP(a.cards)));
    if (longSuits.length > 0) {
      const cards = [...longSuits[0].cards].sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      return cards[3]; // 4th-highest develops suit while keeping Ace/King stopper!
    }
  }

  // Cash side-suit Aces (in Suit contracts or when no long NT suit exists)
  const aces = hand.filter((c) => c.rank === 'A' && (isNT || c.suit !== trumpSuit));
  if (aces.length > 0) return aces[0];

  // Touching sequence in side suits
  for (const suit of SUITS) {
    if (!isNT && suit === trumpSuit) continue;
    const inSuit = hand.filter((c) => c.suit === suit);
    const ranks = new Set(inSuit.map((c) => c.rank));
    if (ranks.has('K') && ranks.has('Q')) return inSuit.find((c) => c.rank === 'K')!;
    if (ranks.has('Q') && ranks.has('J')) return inSuit.find((c) => c.rank === 'Q')!;
  }

  const strongest = getStrongestSuit(hand);
  const inStrongest = hand.filter((c) => c.suit === strongest.suit);
  if (inStrongest.length > 0) {
    inStrongest.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
    if (isNT && inStrongest.length >= 4) return inStrongest[3];
    return inStrongest[0];
  }

  return hand[0];
}

// -------------------------------------------------------------
// Tournament-Grade Super Bot Card Play (Tactical Engine)
// -------------------------------------------------------------

export interface BotCardPlayDecision {
  card: Card;
  reason: string;
}

export function getSuperBotCardPlayWithReason(
  gameState: GameState,
  seat: Seat,
  trumpSuit: TrumpSuit,
  policyOverride?: BotPolicyData
): BotCardPlayDecision {
  const hand = gameState.hands[seat];
  if (!hand || hand.length === 0) {
    throw new Error('No cards in hand for seat ' + seat);
  }

  const policy = policyOverride || getActiveBotPolicy();
  const tp = policy.tacticalParameters;
  const honorDiscardProtection = tp?.honorDiscardProtection ?? 2.0;
  const declarerTrumpDrawPower = tp?.declarerTrumpDrawPower ?? 1.8;
  const partnerVoidLeadPriority = tp?.partnerVoidLeadPriority ?? 2.2;
  const finesseAggression = tp?.finesseAggression ?? 1.4;
  const thirdHandHighMultiplier = tp?.thirdHandHighMultiplier ?? 1.3;
  const secondHandLowMultiplier = tp?.secondHandLowMultiplier ?? 1.2;

  const trick = gameState.currentTrick;
  const isOpeningLead = trick.length === 0;
  const isSecondHand = trick.length === 1;
  const isThirdHand = trick.length === 2;
  const isFourthHand = trick.length === 3;
  const ledSuit = isOpeningLead ? null : trick[0].card.suit;

  const legalCards = hand.filter((c) => isCardLegal(c, hand, ledSuit));
  if (legalCards.length === 1) {
    return { card: legalCards[0], reason: 'Forced: only legal card in hand' };
  }

  const inLedSuit = ledSuit ? legalCards.filter((c) => c.suit === ledSuit) : [];

  const isNT = trumpSuit === 'NT';
  const myTeam = getTeam(seat);
  const partner = getPartner(seat);
  const opp1 = getNextSeat(seat);
  const opp2 = getNextSeat(partner);
  const beliefs = extractBeliefState(gameState);
  const bayesian = reconstructHandProbabilities(gameState, seat);
  const isDeclarerTeam = gameState.declarer && getTeam(gameState.declarer) === myTeam;

  // Exact Mid & Endgame Micro-DDS Solver for tricks 8-13 (<= 6 cards in hand)
  const maxOtherCards = Math.max(
    ...(['North', 'West', 'South', 'East'] as Seat[])
      .filter((s) => s !== seat)
      .map((s) => gameState.cardsCount?.[s] ?? gameState.hands?.[s]?.length ?? hand.length)
  );
  if (hand.length <= 6 && maxOtherCards <= 6) {
    const microDdsPlay = getMicroDDSCardPlay(gameState, seat, trumpSuit, policy);
    if (microDdsPlay) {
      let isMicroDdsBlunder = false;
      const nonTrumpCards = legalCards.filter((c) => isNT || c.suit !== trumpSuit);

      // Invariant Guard 1: Following trick - NEVER ruff / overtrump partner's winning trick!
      if (!isOpeningLead && !isNT && microDdsPlay.suit === trumpSuit && ledSuit !== trumpSuit) {
        if (nonTrumpCards.length > 0) {
          const currentLeaderWinner = evaluateTrickWinner(trick, trumpSuit);
          if (currentLeaderWinner.winner === partner) {
            const partnerWinningRank = currentLeaderWinner.winningCard.rank;
            const partnerWinningWithTrump = currentLeaderWinner.winningCard.suit === trumpSuit;
            const isFourthHand = trick.length === 3;
            const isPartnerHonor = ['A', 'K', 'Q', 'J'].includes(partnerWinningRank);

            if (partnerWinningWithTrump || isFourthHand || isPartnerHonor) {
              isMicroDdsBlunder = true;
            }
          }
        }
      }

      // Invariant Guard 2: Leading trick - NEVER lead trump if opponents have 0 trumps
      if (isOpeningLead && !isNT && microDdsPlay.suit === trumpSuit) {
        if (nonTrumpCards.length > 0) {
          const oppTrumpsEst = countRemainingOpponentTrumps(gameState, seat, trumpSuit);
          if (oppTrumpsEst === 0) {
            isMicroDdsBlunder = true;
          }
        }
      }

      // Invariant Guard 3: Second hand holding A-K - NEVER duck!
      if (isSecondHand && inLedSuit.length >= 2) {
        const ranks = new Set(inLedSuit.map((c) => c.rank));
        if (ranks.has('A') && ranks.has('K') && microDdsPlay.rank !== 'K') {
          isMicroDdsBlunder = true;
        }
      }

      // Invariant Guard 4: Declarer with master trumps while opponents hold trumps - NEVER lead side suits before stripping trumps!
      if (isOpeningLead && !isNT && isDeclarerTeam && microDdsPlay.suit !== trumpSuit) {
        const oppTrumpsEst = countRemainingOpponentTrumps(gameState, seat, trumpSuit);
        const myTrumps = legalCards.filter((c) => c.suit === trumpSuit);
        if (oppTrumpsEst > 0 && myTrumps.length > 0) {
          myTrumps.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
          if (isMasterCard(myTrumps[0], gameState)) {
            isMicroDdsBlunder = true;
          }
        }
      }

      // Invariant Guard 5: In NT or side leads, NEVER burn an isolated stopper (<= 2 cards) while an unestablished working suit exists
      if (isOpeningLead && isMasterCard(microDdsPlay, gameState)) {
        const microPlaySuitCount = hand.filter((c) => c.suit === microDdsPlay.suit).length;
        if (microPlaySuitCount <= 2 && (isNT || microDdsPlay.suit !== trumpSuit)) {
          const hasLongWorkingSuit = SUITS.some(
            (s) => (isNT || s !== trumpSuit) && s !== microDdsPlay.suit && hand.filter((c) => c.suit === s).length >= 3
          );
          const tricksNeeded = getTricksNeededForContract(gameState, seat);
          const sureMastersCount = legalCards.filter((c) => isMasterCard(c, gameState)).length;
          if (hasLongWorkingSuit && sureMastersCount < tricksNeeded) {
            isMicroDdsBlunder = true;
          }
        }
      }

      // Invariant Guard 6: In Opening Lead (tricks 2+), return partner's initiated suit rather than switching away
      if (isOpeningLead && gameState.tricksHistory && gameState.tricksHistory.length > 0) {
        const pSuit = getPartnerInitiatedSuit(gameState, seat, trumpSuit);
        if (pSuit && microDdsPlay.suit !== pSuit.suit && legalCards.some((c) => c.suit === pSuit.suit)) {
          if (!isMasterCard(microDdsPlay, gameState)) {
            isMicroDdsBlunder = true;
          }
        }
      }

      // Invariant Guard 7: In 4th hand when opponent is winning, NEVER fail to win the trick when holding a legal winner
      if (isFourthHand) {
        const curWinBefore = evaluateTrickWinner(trick, trumpSuit);
        if (curWinBefore.winner !== partner) {
          const microWins = evaluateTrickWinner([...trick, { seat, card: microDdsPlay }], trumpSuit).winner === seat;
          if (!microWins) {
            const hasLegalWinner = legalCards.some(
              (c) => evaluateTrickWinner([...trick, { seat, card: c }], trumpSuit).winner === seat
            );
            if (hasLegalWinner) {
              isMicroDdsBlunder = true;
            }
          }
        }
      }

      // Invariant Guard 7b (3rd hand): When opponent is winning the trick in-suit (e.g., 2nd hand played Q)
      // and we can legally beat it in-suit (e.g., K over Q), NEVER passively duck under opponent's winner
      // just because omniscient minimax expects a 4th-hand ruff (tuned by live thirdHandHighMultiplier >= 1.0).
      if (isThirdHand && inLedSuit.length >= 2 && thirdHandHighMultiplier >= 1.0) {
        const curWinBefore = evaluateTrickWinner(trick, trumpSuit);
        if (curWinBefore.winner !== partner) {
          const microBeatsOpp =
            evaluateTrickWinner([...trick, { seat, card: microDdsPlay }], trumpSuit).winner === seat;
          if (!microBeatsOpp) {
            const canBeatInSuit = inLedSuit.some(
              (c) => evaluateTrickWinner([...trick, { seat, card: c }], trumpSuit).winner === seat
            );
            if (canBeatInSuit) {
              isMicroDdsBlunder = true;
            }
          }
        }
      }

      // Invariant Guard 8: NEVER discard an off-suit non-trump Ace (or King/Queen under live honorDiscardProtection)
      // or falsely signal away an A-K strong suit when safe weaker-suit discards exist
      const protectedDiscardRanks =
        honorDiscardProtection >= 2.4
          ? ['A', 'K', 'Q']
          : honorDiscardProtection >= 1.5
          ? ['A', 'K']
          : ['A'];
      if (
        !isOpeningLead &&
        microDdsPlay.suit !== ledSuit &&
        (isNT || microDdsPlay.suit !== trumpSuit)
      ) {
        const isProtectedRank = protectedDiscardRanks.includes(microDdsPlay.rank);
        const inMicroSuit = hand.filter((c) => c.suit === microDdsPlay.suit);
        const isStrongAKSuitDiscard =
          honorDiscardProtection >= 1.5 &&
          inMicroSuit.some((c) => c.rank === 'A') &&
          inMicroSuit.some((c) => c.rank === 'K');

        if (isProtectedRank) {
          const hasSaferDiscard = nonTrumpCards.some(
            (c) => !protectedDiscardRanks.includes(c.rank) && !isMasterCard(c, gameState) && RANK_VALUES[c.rank] <= 10
          );
          if (hasSaferDiscard) {
            isMicroDdsBlunder = true;
          }
        } else if (isStrongAKSuitDiscard) {
          const hasNonAKDiscard = nonTrumpCards.some((c) => {
            if (c.suit === microDdsPlay.suit) return false;
            const inOther = hand.filter((x) => x.suit === c.suit);
            return !(inOther.some((x) => x.rank === 'A') && inOther.some((x) => x.rank === 'K'));
          });
          if (hasNonAKDiscard) {
            isMicroDdsBlunder = true;
          }
        }
      }

      // Invariant Guard 9: Second hand - NEVER duck opponent's King when holding Ace, NEVER throw K/Q/J under Ace when holding spot!
      if (isSecondHand && inLedSuit.length >= 2) {
        const ledRank = trick[0].card.rank;
        const hasAceInLed = inLedSuit.some((c) => c.rank === 'A');
        if (ledRank === 'K' && hasAceInLed && microDdsPlay.rank !== 'A') {
          isMicroDdsBlunder = true;
        }
        if (
          ledRank === 'A' &&
          ['K', 'Q', 'J'].includes(microDdsPlay.rank) &&
          inLedSuit.some((c) => RANK_VALUES[c.rank] <= 10)
        ) {
          isMicroDdsBlunder = true;
        }
      }

      if (!isMicroDdsBlunder) {
        return {
          card: microDdsPlay,
          reason: `Micro-DDS minimax line: played ${microDdsPlay.id} (${hand.length} tricks remaining)`,
        };
      }
    }
  }

  // =========================================================
  // 1. LEADING A TRICK (When trick.length === 0)
  // =========================================================
  if (isOpeningLead) {
    // Trick 1 Opening Lead: Grandmaster Opening Lead Engine
    if (gameState.tricksHistory.length === 0) {
      const lead = getGrandmasterOpeningLead(gameState, seat, trumpSuit, policy);
      return { card: lead, reason: `Grandmaster trick 1 opening lead: ${lead.id}` };
    }

    // Subsequent Trick Leads (Tricks 2-13):
    // A. Declarer & Partner Continuous Trump Extraction (tuned by live declarerTrumpDrawPower):
    if (!isNT && isDeclarerTeam) {
      const opponentTrumpsLeft = countRemainingOpponentTrumps(gameState, seat, trumpSuit);
      const myTrumps = legalCards.filter((c) => c.suit === trumpSuit);
      const isDeclarerPartner = Boolean(gameState.declarer && gameState.declarer !== seat);

      if (opponentTrumpsLeft > 0 && myTrumps.length > 0) {
        myTrumps.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
        const highestTrump = myTrumps[0];
        const lowestTrump = myTrumps[myTrumps.length - 1];
        const isMaster = isMasterCard(highestTrump, gameState);
        const hasSurplus = myTrumps.length >= opponentTrumpsLeft;
        const hasTouching = myTrumps.length >= 2 && RANK_VALUES[myTrumps[0].rank] - RANK_VALUES[myTrumps[1].rank] === 1;
        // Partner of declarer leads trump to help declarer strip opponent trumps (prevents side-suit ruffs!)
        // Require opponentTrumpsLeft >= 2 so partner doesn't lead dead trumps late in the hand
        const partnerSupportDraw =
          isDeclarerPartner &&
          opponentTrumpsLeft >= 2 &&
          ((declarerTrumpDrawPower >= 1.8 && myTrumps.length >= 2) ||
            (declarerTrumpDrawPower >= 2.2 && myTrumps.length >= 1));

        if (isMaster || hasSurplus || hasTouching || partnerSupportDraw) {
          const chosen = isMaster || hasTouching ? highestTrump : lowestTrump;
          return {
            card: chosen,
            reason: partnerSupportDraw && !isMaster
              ? `Partner trump lead to draw opponent trumps: ${chosen.id} (${opponentTrumpsLeft} opp trumps left)`
              : `Continuous declarer trump extraction: ${chosen.id} (${opponentTrumpsLeft} opp trumps left)`,
          };
        }
      }
    }

    // B. Defensive Partner Void Ruffing (controlled by live partnerVoidLeadPriority):
    if (!isNT && !isDeclarerTeam && partnerVoidLeadPriority >= 1.2) {
      const partnerHasTrumps = !beliefs[partner].voids[trumpSuit] && (gameState.cardsCount?.[partner] ?? gameState.hands?.[partner]?.length ?? 0) > 0;
      if (partnerHasTrumps) {
        for (const suit of SUITS) {
          if (suit !== trumpSuit && beliefs[partner].voids[suit]) {
            const leadCards = legalCards.filter((c) => c.suit === suit);
            if (leadCards.length > 0) {
              leadCards.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
              return { card: leadCards[0], reason: `Led partner's void suit ${suit} for immediate defensive ruff` };
            }
          }
        }
      }
    }

    // C. CONTRACT GOAL & CASH-OUT EVALUATION:
    const tricksNeeded = getTricksNeededForContract(gameState, seat);
    const opponentTrumpsLeft = isNT ? 0 : countRemainingOpponentTrumps(gameState, seat, trumpSuit);

    // Guaranteed winners with Bayesian void verification in suit contracts
    const safeMasterCards = legalCards.filter((c) => {
      if (!isMasterCard(c, gameState)) return false;
      if (isNT) return true;
      if (c.suit === trumpSuit) return true;
      const opp1VoidProb = bayesian.playerDistributions[opp1]?.suitVoidProbabilities[c.suit] || 0;
      const opp2VoidProb = bayesian.playerDistributions[opp2]?.suitVoidProbabilities[c.suit] || 0;
      if (opponentTrumpsLeft > 0 && (opp1VoidProb > 0.6 || opp2VoidProb > 0.6 || beliefs[opp1].voids[c.suit] || beliefs[opp2].voids[c.suit])) {
        return false;
      }
      return true;
    });

    // C1. Cash-Out Mode: If sure master winners in hand >= tricks needed to make contract / set opponents:
    if (safeMasterCards.length >= tricksNeeded && tricksNeeded > 0) {
      safeMasterCards.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      const card = safeMasterCards[0];
      return {
        card,
        reason: `Cash-out mode: cashed guaranteed winner ${card.id} to fulfill contract (${tricksNeeded} tricks needed, ${safeMasterCards.length} sure winners in hand)`,
      };
    }

    // D. PARTNERSHIP SUIT COORDINATION: "Return Partner's Suit"
    // Inspect trick history to see if partner initiated or encouraged a suit!
    // Smart Guard: Do NOT blindly keep feeding a dead suit that was already played 2+ times,
    // lost to opponents on its last round, and where we hold 0 honors/masters while holding a stronger working suit!
    const partnerSuitInfo = getPartnerInitiatedSuit(gameState, seat, trumpSuit);
    if (partnerSuitInfo) {
      const inPartnerSuit = legalCards.filter((c) => c.suit === partnerSuitInfo.suit);
      if (inPartnerSuit.length > 0) {
        const prevTricksInPSuit = (gameState.tricksHistory || []).filter(
          (t) => t.ledSuit === partnerSuitInfo.suit
        );
        const lastTrickInPSuit = prevTricksInPSuit[prevTricksInPSuit.length - 1];
        const oppWonLastPSuit = Boolean(lastTrickInPSuit && getTeam(lastTrickInPSuit.winner) !== myTeam);
        const iHoldHonorOrMasterInPSuit = inPartnerSuit.some(
          (c) => isMasterCard(c, gameState) || RANK_VALUES[c.rank] >= RANK_VALUES['J']
        );
        const hasStrongAlternativeSuit = SUITS.some((s) => {
          if (s === partnerSuitInfo.suit || (!isNT && s === trumpSuit)) return false;
          const alt = legalCards.filter((c) => c.suit === s);
          return alt.length >= 3 && alt.some((c) => isMasterCard(c, gameState) || RANK_VALUES[c.rank] >= RANK_VALUES['Q']);
        });
        const isDeadPartnerSuit =
          isNT &&
          prevTricksInPSuit.length >= 2 &&
          oppWonLastPSuit &&
          !iHoldHonorOrMasterInPSuit &&
          hasStrongAlternativeSuit;

        if (!isDeadPartnerSuit) {
          const ret = selectCardToReturnPartnerSuit(inPartnerSuit);
          return {
            card: ret.card,
            reason: `Returned partner's initiated suit ${partnerSuitInfo.suit} (${partnerSuitInfo.reason}): ${ret.rule}`,
          };
        }
      }
    }

    // E. STOPPER CONSERVATION INVARIANT (Anti-Burn) & WORKING SUIT DEVELOPMENT:
    // In Development Mode, isolated master cards in short suits (length <= 2) are STOPPERS/ENTRIES.
    // Exception: An ALREADY-ESTABLISHED promoted master suit (top card is promoted non-Ace master, e.g. 9H 6H
    // after A-K-Q-J-10 fell) should be RUN immediately instead of switching away!
    const nonTrumpHand = isNT ? hand : hand.filter((c) => c.suit !== trumpSuit);
    const suitLengths: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
    for (const c of nonTrumpHand) suitLengths[c.suit]++;

    // E0. Continue running already-established promoted master suits (even when length === 2!)
    const establishedPromotedSuits = SUITS.filter((s) => {
      if (!isNT && s === trumpSuit) return false;
      const inS = legalCards
        .filter((c) => c.suit === s)
        .sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      if (inS.length === 0) return false;
      const top = inS[0];
      if (!isMasterCard(top, gameState) || top.rank === 'A') return false;
      // Verify it's safe (in NT always safe; in Suit only if opponents have 0 trumps or no confirmed void)
      if (!isNT && opponentTrumpsLeft > 0 && (beliefs[opp1].voids[s] || beliefs[opp2].voids[s])) {
        return false;
      }
      const bothOppsVoid = beliefs[opp1].voids[s] && beliefs[opp2].voids[s];
      return inS.length >= 2 || bothOppsVoid;
    }).sort((a, b) => suitLengths[b] - suitLengths[a]);

    if (establishedPromotedSuits.length > 0) {
      const runSuit = establishedPromotedSuits[0];
      const inRun = legalCards
        .filter((c) => c.suit === runSuit)
        .sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      return {
        card: inRun[0],
        reason: `Continued running established master suit ${runSuit}: cashed promoted master card ${inRun[0].id}`,
      };
    }

    // Convention #11: Partner's first void discard signals their WORST suit — avoid leading it
    // unless our own hand is self-sufficient in that suit (e.g., holds top master/sequence).
    const partnerAvoidSuit = getPartnerAvoidSuit(gameState, seat, trumpSuit);
    const isSelfSufficientInSuit = (s: Suit): boolean => {
      const inS = legalCards.filter((c) => c.suit === s).sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      if (inS.length === 0) return false;
      return isMasterCard(inS[0], gameState);
    };

    // Suit quality scorer for working suit selection (eliminates alphabetical S>H>D>C bias & weak-suit leads!)
    const scoreDevelopableSuit = (s: Suit): number => {
      const inS = legalCards
        .filter((c) => c.suit === s)
        .sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      const ranks = new Set(inS.map((c) => c.rank));
      const hcpInSuit = calculateHCP(inS);
      const hasMaster = inS.length > 0 && isMasterCard(inS[0], gameState);
      const hasTouchingSeq =
        (ranks.has('K') && ranks.has('Q')) ||
        (ranks.has('Q') && ranks.has('J')) ||
        (ranks.has('J') && ranks.has('10'));
      let score = inS.length * 3.0 + hcpInSuit * 1.5;
      if (hasMaster) score += 12;
      if (hasTouchingSeq) score += 9;
      // Heavily penalize empty/dead suits (0 HCP and 0 masters, e.g. 9-5-3-2 or 10-8-6 under higher honors)
      if (hcpInSuit === 0 && !hasMaster) score -= 12;
      return score;
    };

    // Suits with length >= 3 available to develop (deprioritize partner's avoided suit unless self-sufficient)
    const developableSuits = SUITS
      .filter((s) => (isNT || s !== trumpSuit) && suitLengths[s] >= 3 && legalCards.some((c) => c.suit === s))
      .sort((a, b) => {
        const aAvoid = partnerAvoidSuit === a && !isSelfSufficientInSuit(a) ? 1 : 0;
        const bAvoid = partnerAvoidSuit === b && !isSelfSufficientInSuit(b) ? 1 : 0;
        if (aAvoid !== bAvoid) return aAvoid - bAvoid;
        return scoreDevelopableSuit(b) - scoreDevelopableSuit(a);
      });

    // F. DEVELOP PRIMARY WORKING SUIT (Longest & Strongest Suit with Length >= 3)
    if (developableSuits.length > 0) {
      const targetSuit = developableSuits[0];
      const inSuit = legalCards.filter((c) => c.suit === targetSuit);
      inSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);

      // F1. Touching honors sequence in working suit: lead top honor to dislodge opponent stoppers!
      if (inSuit.some((c) => c.rank === 'K') && inSuit.some((c) => c.rank === 'Q')) {
        const kCard = inSuit.find((c) => c.rank === 'K')!;
        return { card: kCard, reason: `Led King from sequence K-Q in working suit ${targetSuit} to dislodge opponent stoppers` };
      }
      if (inSuit.some((c) => c.rank === 'Q') && inSuit.some((c) => c.rank === 'J')) {
        const qCard = inSuit.find((c) => c.rank === 'Q')!;
        return { card: qCard, reason: `Led Queen from sequence Q-J in working suit ${targetSuit} to dislodge opponent stoppers` };
      }
      if (inSuit.some((c) => c.rank === 'J') && inSuit.some((c) => c.rank === '10')) {
        const jCard = inSuit.find((c) => c.rank === 'J')!;
        return { card: jCard, reason: `Led Jack from sequence J-10 in working suit ${targetSuit} to dislodge opponent stoppers` };
      }

      // F2. Master card in working suit with length: cash master to run suit
      if (isMasterCard(inSuit[0], gameState)) {
        const isPromoted = inSuit[0].rank !== 'A';
        return {
          card: inSuit[0],
          reason: isPromoted
            ? `Cashed promoted master card: ${inSuit[0].id} in established working suit ${targetSuit}`
            : `Cashed master ${inSuit[0].id} in established long suit ${targetSuit}`,
        };
      }

      // F3. Unsupported non-master honor with length (e.g. K-x-x or Q-x-x):
      // Controlled by live finesseAggression: lead low toward tenaces when >= 1.1, else cash top honor
      const topCard = inSuit[0];
      const isHonor = ['K', 'Q', 'J'].includes(topCard.rank);
      if (isHonor && finesseAggression >= 1.1) {
        const spotIndex = inSuit.length >= 4 ? 3 : inSuit.length - 1;
        const chosen = inSuit[spotIndex];
        return { card: chosen, reason: `Led 4th-best/low ${chosen.id} to protect unsupported ${topCard.id} and develop working suit ${targetSuit}` };
      }

      // Default in working suit: lead low to develop
      return { card: inSuit[inSuit.length - 1], reason: `Led low card ${inSuit[inSuit.length - 1].id} to develop working suit ${targetSuit}` };
    }

    // G. CASH REMAINING MASTERS (When no working suits left to develop, or length >= 3)
    // INVARIANT: Never cash/burn trumps when opponents have 0 trumps remaining and non-trump cards exist!
    const cashableMasters = safeMasterCards.filter((c) => {
      if (!isNT && c.suit === trumpSuit) {
        return opponentTrumpsLeft > 0 || nonTrumpHand.length === 0;
      }
      // If no developable suits exist, or if we have length >= 3 in this suit, cashing is safe
      return developableSuits.length === 0 || hand.filter((h) => h.suit === c.suit).length >= 3;
    });

    if (cashableMasters.length > 0) {
      cashableMasters.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      const card = cashableMasters[0];
      return {
        card,
        reason: card.rank === 'A' ? `Cashed guaranteed winner: Ace of ${card.suit}` : `Cashed promoted master card: ${card.id}`,
      };
    }

    // H. SAFE PASSIVE EXIT / SECONDARY SEQUENCE (respect partner's first-discard avoid suit):
    const orderedSequenceSuits = [...SUITS].sort((a, b) => {
      const aAvoid = partnerAvoidSuit === a ? 1 : 0;
      const bAvoid = partnerAvoidSuit === b ? 1 : 0;
      return aAvoid - bAvoid;
    });
    for (const suit of orderedSequenceSuits) {
      if (!isNT && suit === trumpSuit) continue;
      const inSuit = legalCards.filter((c) => c.suit === suit);
      if (inSuit.some((c) => c.rank === 'K') && inSuit.some((c) => c.rank === 'Q')) {
        const card = inSuit.find((c) => c.rank === 'K')!;
        return { card, reason: `Led King from touching sequence K-Q in ${suit}` };
      }
      if (inSuit.some((c) => c.rank === 'Q') && inSuit.some((c) => c.rank === 'J')) {
        const card = inSuit.find((c) => c.rank === 'Q')!;
        return { card, reason: `Led Queen from touching sequence Q-J in ${suit}` };
      }
      if (inSuit.some((c) => c.rank === 'J') && inSuit.some((c) => c.rank === '10')) {
        const card = inSuit.find((c) => c.rank === 'J')!;
        return { card, reason: `Led Jack from touching sequence J-10 in ${suit}` };
      }
    }

    // I. FALLBACK: If only short masters remain, cash non-trump masters first (never burn dead trumps!)
    const nonDeadSafeMasters = safeMasterCards.filter(
      (c) => isNT || c.suit !== trumpSuit || opponentTrumpsLeft > 0 || nonTrumpHand.length === 0
    );
    if (nonDeadSafeMasters.length > 0) {
      nonDeadSafeMasters.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
      const card = nonDeadSafeMasters[0];
      return { card, reason: `Cashed master card: ${card.id}` };
    }

    // J. Passive spot lead (avoid unsupported honors, dead trumps, AND partner's first-discard avoid suit!)
    const baseLeadPool =
      !isNT && opponentTrumpsLeft === 0 && nonTrumpHand.length > 0 ? nonTrumpHand : legalCards;
    const nonAvoidPool = partnerAvoidSuit
      ? baseLeadPool.filter((c) => c.suit !== partnerAvoidSuit)
      : baseLeadPool;
    const leadPool = nonAvoidPool.length > 0 ? nonAvoidPool : baseLeadPool;
    const passiveSpots = leadPool.filter((c) => !['A', 'K', 'Q'].includes(c.rank));
    if (passiveSpots.length > 0) {
      passiveSpots.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
      return { card: passiveSpots[0], reason: `Safe passive exit: led low spot ${passiveSpots[0].id}` };
    }

    const sortedLeadPool = [...leadPool].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
    return { card: sortedLeadPool[0], reason: `Led ${sortedLeadPool[0].id}` };
  }

  // =========================================================
  // 2. FOLLOWING IN-PROGRESS TRICK (Trick has 1, 2, or 3 cards)
  // =========================================================
  const currentLeaderWinner = evaluateTrickWinner(trick, trumpSuit);
  const partnerIsWinning = currentLeaderWinner.winner === partner;

  // A. Partner is currently winning the trick:
  if (partnerIsWinning) {
    const isPartnerHonorLead = trick[0].seat === partner && ['A', 'K', 'Q'].includes(trick[0].card.rank);
    const partnerWinningRank = currentLeaderWinner.winningCard.rank;

    // 1. If following in led suit:
    if (inLedSuit.length > 0) {
      const inLedSuitAsc = [...inLedSuit].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);

      // Attitude signal: if partner led an honor (A, K, Q):
      if (isPartnerHonorLead) {
        const trumps = hand.filter((c) => c.suit === trumpSuit);
        const sig = getAttitudeSignalCard(inLedSuit, trick[0].card, isNT, trumps.length > 0);
        return { card: sig, reason: `Attitude signal (${sig.id}) to partner's honor lead` };
      }

      // If 4th hand, partner has already won the trick! Duck lowest card in led suit.
      if (isFourthHand) {
        return { card: inLedSuitAsc[0], reason: `Partner already won trick: ducked lowest card ${inLedSuitAsc[0].id} in 4th hand` };
      }

      // If partner's winning card is Ace, King, or Queen: duck lowest card to conserve honors
      if (['A', 'K', 'Q'].includes(partnerWinningRank)) {
        return { card: inLedSuitAsc[0], reason: `Partner winning with ${partnerWinningRank}: ducked ${inLedSuitAsc[0].id} to conserve strength` };
      }

      // If 3rd hand and 4th-hand opponent is CONFIRMED VOID in led suit (and cannot ruff),
      // partner has ALREADY won the trick — duck lowest card to conserve honors like J/K/A!
      if (isThirdHand && ledSuit) {
        const opp4 = getNextSeat(seat);
        const opp4VoidInLed = Boolean(beliefs[opp4]?.voids?.[ledSuit]);
        const opp4CannotRuff = isNT || ledSuit === trumpSuit || Boolean(beliefs[opp4]?.voids?.[trumpSuit]);
        if (opp4VoidInLed && opp4CannotRuff) {
          return {
            card: inLedSuitAsc[0],
            reason: `Partner winning and 4th hand (${opp4}) is confirmed void in ${ledSuit}: ducked ${inLedSuitAsc[0].id} to conserve honors`,
          };
        }
      }

      // Third Hand High when partner led spot card (3rd hand, tuned by thirdHandHighMultiplier):
      if (isThirdHand && (thirdHandHighMultiplier >= 1.0 || !['J', '10'].includes(partnerWinningRank))) {
        const winningInSuit = inLedSuit.filter((c) => {
          const test = [...trick, { seat, card: c }];
          return evaluateTrickWinner(test, trumpSuit).winner === seat;
        });

        if (winningInSuit.length > 0) {
          winningInSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
          let chosenCard = winningInSuit[0];
          for (let i = 1; i < winningInSuit.length; i++) {
            const prev = winningInSuit[i - 1];
            const curr = winningInSuit[i];
            if (RANK_VALUES[prev.rank] - RANK_VALUES[curr.rank] === 1) {
              if (chosenCard === prev) chosenCard = curr;
            } else {
              break;
            }
          }
          return { card: chosenCard, reason: `Third hand high: played ${chosenCard.id} to secure trick for partnership` };
        }
      }

      return { card: inLedSuitAsc[0], reason: `Partner winning: ducked lowest spot ${inLedSuitAsc[0].id}` };
    } else {
      // 2. Void in led suit (Partner is winning!):
      const nonTrumpCards = legalCards.filter((c) => isNT || c.suit !== trumpSuit);

      // On 4th hand: Partner ALREADY WON the trick! NEVER ruff partner's trick!
      if (isFourthHand) {
        if (nonTrumpCards.length > 0) {
          const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards, trumpSuit, policy);
          return { card: discard, reason: `Partner won trick: discarded off-suit loser ${discard.id}` };
        }
        const trumpsAsc = [...legalCards].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
        return { card: trumpsAsc[0], reason: `Partner won trick: forced lowest trump discard ${trumpsAsc[0].id}` };
      }

      // On 3rd hand:
      // INVARIANT 1: If partner is winning with a TRUMP, NEVER overtrump partner!
      if (currentLeaderWinner.winningCard.suit === trumpSuit) {
        if (nonTrumpCards.length > 0) {
          const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards, trumpSuit, policy);
          return { card: discard, reason: `Partner winning with trump: discarded loser ${discard.id}` };
        }
        const trumpsAsc = [...legalCards].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
        return { card: trumpsAsc[0], reason: `Partner winning with trump: lowest trump ${trumpsAsc[0].id}` };
      }

      // INVARIANT 2: If partner is winning with an honor (A, K, Q, J): NEVER RUFF!
      if (['A', 'K', 'Q', 'J'].includes(partnerWinningRank)) {
        if (nonTrumpCards.length > 0) {
          const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards, trumpSuit, policy);
          return { card: discard, reason: `Partner winning with ${partnerWinningRank}: discarded loser ${discard.id}` };
        }
      }

      // INVARIANT 3: If 4th hand opponent cannot beat partner's card, DO NOT RUFF!
      const opp4 = getNextSeat(seat);
      const opp4IsVoidInTrump = !isNT ? beliefs[opp4]?.voids?.[trumpSuit] : false;
      const opp4IsVoidInLed = ledSuit ? beliefs[opp4]?.voids?.[ledSuit] : false;
      if (opp4IsVoidInTrump && opp4IsVoidInLed && nonTrumpCards.length > 0) {
        const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards, trumpSuit, policy);
        return { card: discard, reason: `4th hand cannot beat partner: discarded loser ${discard.id}` };
      }

      // INVARIANT 4: Only if partner led a weak spot card (<= 9) and 4th hand might beat it:
      if (!isNT) {
        const trumps = legalCards.filter((c) => c.suit === trumpSuit);
        const winningTrumps = trumps.filter((c) => {
          const test = [...trick, { seat, card: c }];
          return evaluateTrickWinner(test, trumpSuit).winner === seat;
        });
        if (winningTrumps.length > 0) {
          winningTrumps.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
          if (nonTrumpCards.length > 0) {
            const cheapWinningTrumps = winningTrumps.filter((c) => RANK_VALUES[c.rank] <= 10);
            if (cheapWinningTrumps.length > 0) {
              return { card: cheapWinningTrumps[0], reason: `Ruffed with cheap trump ${cheapWinningTrumps[0].id} to protect weak lead` };
            }
            const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards, trumpSuit, policy);
            return { card: discard, reason: `Preserved honor trump; discarded loser ${discard.id}` };
          }
          return { card: winningTrumps[0], reason: `Ruffed with trump ${winningTrumps[0].id}` };
        }
      }

      const fallback = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards.length > 0 ? nonTrumpCards : legalCards, trumpSuit, policy);
      return { card: fallback, reason: `Partner winning: discarded ${fallback.id}` };
    }
  }

  // B. Opponent is currently winning the trick:

  // B1. SECOND HAND PLAY (trick.length === 1, opponent led, partner is 4th hand):
  if (isSecondHand) {
    if (inLedSuit.length > 0) {
      const inLedSuitAsc = [...inLedSuit].sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
      const ledCardRank = trick[0].card.rank;
      const ledRankVal = RANK_VALUES[ledCardRank];
      const ranks = new Set(inLedSuit.map((c) => c.rank));

      // 0. Opponent led the Ace (unbeatable in-suit): ALWAYS duck lowest card!
      // NEVER split K-Q / Q-J / J-10 under an opponent's Ace!
      if (ledCardRank === 'A') {
        return { card: inLedSuitAsc[0], reason: `Second hand: ducked lowest card ${inLedSuitAsc[0].id} under opponent's Ace` };
      }

      // 1. Opponent led the King: ALWAYS capture with Ace if held! Otherwise duck lowest card!
      if (ledCardRank === 'K') {
        if (ranks.has('A')) {
          const aCard = inLedSuit.find((c) => c.rank === 'A')!;
          return { card: aCard, reason: `Second hand: captured opponent's King with Ace ${aCard.id}` };
        }
        return { card: inLedSuitAsc[0], reason: `Second hand: ducked lowest card ${inLedSuitAsc[0].id} under opponent's King` };
      }

      // 2. Holding touching top master honors (A and K) against a lower lead:
      // Win with King immediately! Guarantees the trick, confirms Ace to partner, and avoids ducking blunders.
      if (ranks.has('A') && ranks.has('K')) {
        const kCard = inLedSuit.find((c) => c.rank === 'K')!;
        return { card: kCard, reason: `Second hand: played King from A-K to secure immediate trick` };
      }

      // 3. Cover an honor (Q, J, 10) with cheapest higher honor!
      if (['Q', 'J', '10'].includes(ledCardRank)) {
        const covers = inLedSuit.filter((c) => RANK_VALUES[c.rank] > ledRankVal);
        if (covers.length > 0) {
          covers.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
          return { card: covers[0], reason: `Second hand: covered opponent's ${ledCardRank} with honor ${covers[0].id}` };
        }
      }

      // 4. Second Hand Low on spot leads: split touching honors unless secondHandLowMultiplier demands strict ducking
      if (inLedSuit.length >= 2 && secondHandLowMultiplier < 1.6) {
        if (ranks.has('K') && ranks.has('Q') && ledRankVal < RANK_VALUES['Q']) {
          const qCard = inLedSuit.find((c) => c.rank === 'Q')!;
          return { card: qCard, reason: `Second hand: split touching honors K-Q with ${qCard.id}` };
        }
        if (ranks.has('Q') && ranks.has('J') && ledRankVal < RANK_VALUES['J']) {
          const split = inSuitSplit(inLedSuit, 'J', '10');
          return { card: split, reason: `Second hand: split touching honors Q-J with ${split.id}` };
        }
        if (ranks.has('J') && ranks.has('10') && ledRankVal < RANK_VALUES['10']) {
          const split = inSuitSplit(inLedSuit, '10', '9');
          return { card: split, reason: `Second hand: split touching honors J-10 with ${split.id}` };
        }
      }

      // Default Second Hand Low: play lowest spot card to protect honors & let partner in 4th hand win!
      return { card: inLedSuitAsc[0], reason: `Second hand low: ducked spot card ${inLedSuitAsc[0].id} to conserve honors` };
    } else {
      // Void in led suit as Second Hand:
      const nonTrumpCards = legalCards.filter((c) => isNT || c.suit !== trumpSuit);
      if (!isNT) {
        const trumps = legalCards.filter((c) => c.suit === trumpSuit);
        if (trumps.length > 0) {
          trumps.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
          const lowestTrump = trumps[0];
          const isHonorLead = ['A', 'K', 'Q', 'J', '10'].includes(trick[0].card.rank);
          const hasCheapNonMasterTrump = !isMasterCard(lowestTrump, gameState) && RANK_VALUES[lowestTrump.rank] <= 10;
          // Ruff if opponent led an honor, OR if we are declarer team (take control!), OR if we have a cheap non-master trump!
          if (isHonorLead || isDeclarerTeam || hasCheapNonMasterTrump) {
            return { card: lowestTrump, reason: `Second hand: ruffed opponent lead ${trick[0].card.id} with trump ${lowestTrump.id}` };
          }
        }
      }
      const discardPool = nonTrumpCards.length > 0 ? nonTrumpCards : legalCards;
      const discard = getSuitPreferenceDiscard(gameState, seat, discardPool, trumpSuit, policy);
      return { card: discard, reason: `Second hand void: discarded off-suit loser ${discard.id}` };
    }
  }

  // B2. THIRD HAND PLAY (trick.length === 2, partner led, 2nd hand opponent is winning):
  if (isThirdHand) {
    if (inLedSuit.length > 0) {
      // Third Hand High! Try to win the trick:
      const winningInSuit = inLedSuit.filter((c) => {
        const test = [...trick, { seat, card: c }];
        return evaluateTrickWinner(test, trumpSuit).winner === seat;
      });

      if (winningInSuit.length > 0) {
        winningInSuit.sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
        let chosenCard = winningInSuit[0];
        for (let i = 1; i < winningInSuit.length; i++) {
          const prev = winningInSuit[i - 1];
          const curr = winningInSuit[i];
          if (RANK_VALUES[prev.rank] - RANK_VALUES[curr.rank] === 1) {
            if (chosenCard === prev) chosenCard = curr;
          } else {
            break;
          }
        }
        return { card: chosenCard, reason: `Third hand high: contested trick with ${chosenCard.id}` };
      }

      // Cannot beat 2nd hand: give Count Signal
      let playedCountInSuit = 0;
      for (const t of gameState.tricksHistory) {
        const p = t.cards.find((c) => c.seat === seat);
        if (p && p.card.suit === ledSuit) playedCountInSuit++;
      }
      const countCard = getCountSignalCard(inLedSuit, playedCountInSuit);
      return { card: countCard, reason: `Third hand: signaled count echo with ${countCard.id}` };
    } else {
      // Void in led suit as 3rd hand:
      if (!isNT) {
        const trumps = legalCards.filter((c) => c.suit === trumpSuit);
        const winningTrumps = trumps.filter((c) => {
          const test = [...trick, { seat, card: c }];
          return evaluateTrickWinner(test, trumpSuit).winner === seat;
        });
        if (winningTrumps.length > 0) {
          winningTrumps.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
          return { card: winningTrumps[0], reason: `Third hand: ruffed opponent card with trump ${winningTrumps[0].id}` };
        }
      }
      const discard = getSuitPreferenceDiscard(gameState, seat, legalCards, trumpSuit, policy);
      return { card: discard, reason: `Third hand void: discarded off-suit loser ${discard.id}` };
    }
  }

  // B3. FOURTH HAND PLAY (trick.length === 3, last to play, opponent currently winning):
  const winningPlays: Card[] = [];
  for (const card of legalCards) {
    const testTrick = [...trick, { seat, card }];
    const res = evaluateTrickWinner(testTrick, trumpSuit);
    if (res.winner === seat) {
      winningPlays.push(card);
    }
  }

  if (winningPlays.length > 0) {
    winningPlays.sort((a, b) => RANK_VALUES[a.rank] - RANK_VALUES[b.rank]);
    const winner = winningPlays[0];
    return { card: winner, reason: `Fourth hand: won trick as cheaply as possible with ${winner.id}` };
  }

  // Cannot win trick:
  if (inLedSuit.length > 0) {
    let playedCountInSuit = 0;
    for (const t of gameState.tricksHistory) {
      const p = t.cards.find((c) => c.seat === seat);
      if (p && p.card.suit === ledSuit) playedCountInSuit++;
    }
    const countCard = getCountSignalCard(inLedSuit, playedCountInSuit);
    return { card: countCard, reason: `Fourth hand: signaled count with ${countCard.id}` };
  }

  // Void: discard lowest off-suit card via suit-preference
  const nonTrumpCards = legalCards.filter((c) => isNT || c.suit !== trumpSuit);
  const discard = getSuitPreferenceDiscard(gameState, seat, nonTrumpCards.length > 0 ? nonTrumpCards : legalCards, trumpSuit, policy);
  return { card: discard, reason: `Fourth hand void: discarded off-suit loser ${discard.id}` };
}

export function getSuperBotCardPlay(
  gameState: GameState,
  seat: Seat,
  trumpSuit: TrumpSuit,
  policyOverride?: BotPolicyData
): Card {
  return getSuperBotCardPlayWithReason(gameState, seat, trumpSuit, policyOverride).card;
}

// -------------------------------------------------------------
// Straight (Running) Suit & Immediate Top Tricks Evaluation for NT
// -------------------------------------------------------------

export interface StraightSuitAnalysis {
  immediateTopTricks: number;   // Guaranteed consecutive top tricks off the lead (A-K-Q-J...)
  solidRunningTricks: number;   // Realistic running tricks from solid straight suits + side Aces
  straightSuitCount: number;    // Number of straight running suits (AKQ+ with 5+ cards or AKQJ+ with 4+ cards)
  longestStraightRun: number;   // Longest single straight suit's running tricks
  canFulfillFromLead: (targetTricks: number) => boolean;
}

/**
 * Evaluates whether a hand holds one or two "straight" (running) suits capable of
 * cashing immediately from Trick 1 lead to fulfill a No Trump contract.
 * Critical Whist 400 rule: Calling NT over an opponent's NT is extremely losing (~25% make rate)
 * UNLESS you hold 1-2 running suits you can lead immediately and fulfill the contract before
 * the strong NT opponent ever regains the lead.
 */
export function evaluateStraightRunningTricks(hand: Card[]): StraightSuitAnalysis {
  const TOP_ORDER: Rank[] = ['A', 'K', 'Q', 'J', '10', '9', '8', '7'];
  let immediateTopTricks = 0;
  let solidRunningTricks = 0;
  let straightSuitCount = 0;
  let longestStraightRun = 0;
  const suitRuns: number[] = [];

  for (const suit of SUITS) {
    const cards = hand
      .filter((c) => c.suit === suit)
      .sort((a, b) => RANK_VALUES[b.rank] - RANK_VALUES[a.rank]);
    if (cards.length === 0) continue;

    let consecutiveTop = 0;
    for (let i = 0; i < TOP_ORDER.length && i < cards.length; i++) {
      if (cards[i].rank === TOP_ORDER[i]) {
        consecutiveTop++;
      } else {
        break;
      }
    }

    immediateTopTricks += consecutiveTop;

    // A "straight" running suit:
    // - AKQJ+ (4+ consecutive honors) of length >= 4 -> full length runs!
    // - AKQ+ (3+ consecutive honors) of length >= 5 -> 5 cards = 4.5 (~4), 6+ cards = len - 1 (almost always runs!)
    // - AKJ10+ of length >= 5 -> near-solid (counts as length - 1)
    let suitRun = consecutiveTop;
    const ranks = new Set(cards.map((c) => c.rank));

    if (consecutiveTop >= 4 && cards.length >= 4) {
      suitRun = cards.length;
      straightSuitCount++;
    } else if (consecutiveTop >= 3 && cards.length >= 5) {
      suitRun = cards.length >= 6 ? cards.length : cards.length - 1;
      straightSuitCount++;
    } else if (consecutiveTop === 2 && ranks.has('J') && ranks.has('10') && cards.length >= 6) {
      suitRun = cards.length - 1;
      straightSuitCount++;
    }

    solidRunningTricks += suitRun;
    if (suitRun > longestStraightRun) longestStraightRun = suitRun;
    if (consecutiveTop >= 2) {
      suitRuns.push(suitRun);
    }
  }

  suitRuns.sort((a, b) => b - a);
  const topTwoSuitRun = (suitRuns[0] || 0) + (suitRuns[1] || 0);

  return {
    immediateTopTricks,
    solidRunningTricks,
    straightSuitCount,
    longestStraightRun,
    canFulfillFromLead: (targetTricks: number) => {
      // Must hold at least 1 genuine straight running suit AND be able to run the contract off the top!
      if (straightSuitCount < 1) return false;
      if (solidRunningTricks >= targetTricks) return true;
      if (topTwoSuitRun >= targetTricks) return true;
      return false;
    },
  };
}

/**
 * Evaluates suit controls per BIDDING_CONVENTIONS.md Section 1.1:
 * - Ace (any length >= 1)
 * - King with >= 1 other card (length >= 2; bare K does NOT count)
 * - Queen with >= 2 other cards (length >= 3)
 * - Jack with >= 3 other cards (length >= 4)
 * - Ten with >= 4 other cards (length >= 5, conditional long-suit control)
 */
export type SuitControlType = 'A' | 'K-x' | 'Q-x-x' | 'J-x-x-x' | '10-x-x-x-x' | 'none';

export interface SuitDetail {
  suit: Suit;
  length: number;
  hcp: number;
  isControlled: boolean;
  controlType: SuitControlType;
  isGoodControllingSuit: boolean;
  isExtremelyGood: boolean;
  hasAK: boolean;
  hasAKQ: boolean;
}

export interface SuitControlAnalysis {
  suitDetails: Record<Suit, SuitDetail>;
  controlledSuits: Suit[];
  uncontrolledSuits: Suit[];
  controlledCount: number;
  strongControlledCount: number; // Excluding conditional 10-x-x-x-x
  winningCardsCount: number;
  estimatedSoloTricks: number;
  longSuits: SuitDetail[]; // Sorted strongest/longest first
  hasTwoStrongSuits: boolean; // Turn 1 3-Suit criteria: 5+&5+, or 5+&4+ with one extremely good
  hasSingleMonsterSuit: boolean; // Turn 1 4-Suit criteria: single very strong long suit (e.g. A-K-(Q) len >= 6)
  hasAny5PlusSuit: boolean;
  voidCount: number;
}

export function evaluateSuitControls(hand: Card[]): SuitControlAnalysis {
  const suitDetails = {} as Record<Suit, SuitDetail>;
  const controlledSuits: Suit[] = [];
  const uncontrolledSuits: Suit[] = [];
  let strongControlledCount = 0;
  let winningCardsCount = 0;
  let estimatedSoloTricks = 0;
  let voidCount = 0;
  let hasAny5PlusSuit = false;

  for (const suit of SUITS) {
    const cards = hand.filter((c) => c.suit === suit);
    const len = cards.length;
    const ranks = new Set(cards.map((c) => c.rank));
    const hcp = calculateHCP(cards);

    if (len === 0) voidCount++;
    if (len >= 5) hasAny5PlusSuit = true;

    let controlType: SuitControlType = 'none';
    if (ranks.has('A') && len >= 1) {
      controlType = 'A';
    } else if (ranks.has('K') && len >= 2) {
      controlType = 'K-x';
    } else if (ranks.has('Q') && len >= 3) {
      controlType = 'Q-x-x';
    } else if (ranks.has('J') && len >= 4) {
      controlType = 'J-x-x-x';
    } else if (ranks.has('10') && len >= 5) {
      controlType = '10-x-x-x-x';
    }

    const isControlled = controlType !== 'none';
    if (isControlled) {
      controlledSuits.push(suit);
      if (controlType !== '10-x-x-x-x') strongControlledCount++;
    } else {
      uncontrolledSuits.push(suit);
    }

    const hasA = ranks.has('A');
    const hasK = ranks.has('K');
    const hasQ = ranks.has('Q');
    const hasJ = ranks.has('J');
    const hasAK = hasA && hasK;
    const hasAKQ = hasA && hasK && hasQ;

    // Count genuine winning cards in this suit
    if (hasA) winningCardsCount++;
    if (hasK && (hasA || len >= 2)) winningCardsCount++;
    if (hasQ && (hasAK || len >= 3)) winningCardsCount++;
    if (hasJ && (hasAKQ || len >= 4)) winningCardsCount++;

    // Estimate solo tricks from this suit
    if (hasAKQ) {
      estimatedSoloTricks += 3.0;
    } else if (hasAK) {
      estimatedSoloTricks += 2.0 + (hasJ && len >= 4 ? 0.5 : 0);
    } else if (hasA && hasQ) {
      estimatedSoloTricks += 1.55 + (hasJ ? 0.35 : 0);
    } else if (hasA) {
      estimatedSoloTricks += 1.0 + (hasJ && len >= 4 ? 0.25 : 0);
    } else if (hasK && hasQ && len >= 3) {
      estimatedSoloTricks += 1.35 + (hasJ ? 0.4 : 0);
    } else if (hasK && len >= 2) {
      estimatedSoloTricks += 0.75 + (hasJ && len >= 4 ? 0.2 : 0);
    } else if (hasQ && hasJ && len >= 3) {
      estimatedSoloTricks += 0.65;
    } else if (hasQ && len >= 3) {
      estimatedSoloTricks += 0.45;
    } else if (hasJ && len >= 4) {
      estimatedSoloTricks += 0.25;
    }

    // Length trick bonus for 5+ card suits with top control
    if (len >= 5 && isControlled) {
      estimatedSoloTricks += (len - 4) * 0.7;
    } else if (len >= 6) {
      estimatedSoloTricks += (len - 5) * 0.5;
    }

    const isGoodControllingSuit = isControlled && len >= 4 && (hcp >= 3 || len >= 5);
    const isExtremelyGood =
      (hasAK && len >= 5) ||
      (hasAKQ && len >= 4) ||
      (hcp >= 7 && len >= 5) ||
      (hcp >= 5 && len >= 6 && isControlled);

    suitDetails[suit] = {
      suit,
      length: len,
      hcp,
      isControlled,
      controlType,
      isGoodControllingSuit,
      isExtremelyGood,
      hasAK,
      hasAKQ,
    };
  }

  const longSuits = SUITS.map((s) => suitDetails[s]).sort((a, b) => {
    const scoreA = a.length * 3 + a.hcp + (a.isControlled ? 2 : 0);
    const scoreB = b.length * 3 + b.hcp + (b.isControlled ? 2 : 0);
    return scoreB - scoreA;
  });

  const s1 = longSuits[0];
  const s2 = longSuits[1];

  // Turn 1 3-Suit: strictly TWO good controlling suits: (5+ & 5+) OR (5+ & 4+ with one extremely good)
  const hasTwoStrongSuits =
    Boolean(s1 && s2 && s1.isGoodControllingSuit && s2.isGoodControllingSuit) &&
    ((s1.length >= 5 && s2.length >= 5) ||
      (s1.length >= 5 && s2.length >= 4 && (s1.isExtremelyGood || s2.isExtremelyGood)));

  // Turn 1 4-Suit: single very strong long suit (e.g., A-K-(Q) with length >= 6)
  const hasSingleMonsterSuit =
    !hasTwoStrongSuits &&
    Boolean(s1 && s1.length >= 6 && (s1.hasAK || s1.hasAKQ || (s1.hcp >= 7 && s1.length >= 6)));

  return {
    suitDetails,
    controlledSuits,
    uncontrolledSuits,
    controlledCount: controlledSuits.length,
    strongControlledCount,
    winningCardsCount,
    estimatedSoloTricks,
    longSuits,
    hasTwoStrongSuits,
    hasSingleMonsterSuit,
    hasAny5PlusSuit,
    voidCount,
  };
}

/**
 * Counts how many suits have a genuine NT stopper (Ace, K-x, Q-x-x).
 */
export function countNTStoppers(hand: Card[]): number {
  let stoppers = 0;
  for (const suit of SUITS) {
    const cards = hand.filter((c) => c.suit === suit);
    const ranks = new Set(cards.map((c) => c.rank));
    if (ranks.has('A')) {
      stoppers++;
    } else if (ranks.has('K') && cards.length >= 2) {
      stoppers++;
    } else if (ranks.has('Q') && cards.length >= 3) {
      stoppers++;
    }
  }
  return stoppers;
}

// Check if hand is balanced (no singletons or voids, suitable for No Trump)
export function isHandBalanced(hand: Card[]): boolean {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of hand) counts[c.suit]++;
  const values = Object.values(counts);
  const minCount = Math.min(...values);
  const maxCount = Math.max(...values);
  return minCount >= 2 && maxCount <= 5;
}

// Check if hand is suitable for No Trump (balanced or semi-balanced with stoppers)
export function isHandNTEligible(hand: Card[]): boolean {
  const counts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of hand) counts[c.suit]++;
  const values = Object.values(counts);
  const minCount = Math.min(...values);
  const maxCount = Math.max(...values);

  // 1. Standard balanced: 4-3-3-3, 4-4-3-2, 5-3-3-2 (minCount >= 2, maxCount <= 5)
  if (minCount >= 2 && maxCount <= 5) return true;

  // 2. Voids (0 cards in any suit) are unstopped and fatal in NT
  if (minCount === 0) return false;

  // 3. Semi-balanced with singleton (minCount === 1, maxCount <= 6):
  // Safe if the singleton is an unassailable stopper/winner (Ace or King)
  if (minCount === 1 && maxCount <= 6) {
    for (const suit of SUITS) {
      if (counts[suit] === 1) {
        const card = hand.find((c) => c.suit === suit);
        if (card && (card.rank === 'A' || card.rank === 'K')) {
          return true;
        }
      }
    }
    return false;
  }

  // 4. Semi-balanced 5-4-2-2 or 6-3-2-2
  if (minCount >= 2 && maxCount <= 6) return true;

  return false;
}

// -------------------------------------------------------------
// Partner Bidding Intention Decoding & Partnership Communication
// -------------------------------------------------------------

export type PartnerBiddingIntention =
  | 'none'                // Player hasn't bid yet
  | 'pass'                // Player passed (Turn 1: normal/medium; Turn 2: weak/ordinary)
  | 'open_suit'           // Turn 1/2 1 Suit: strong hand controlling all 4 suits
  | 'open_nt'             // Turn 1 1 NT (3 controls, 1 missing) or Turn 2 1 NT (4 controls)
  | 'strong_nt'           // 2 NT: straight running tricks from lead
  | 'weak_preempt_suit'   // Turn 1 2 Suit: very weak preemptive blocker (unless score >= 8)
  | 'two_suited_strong'   // Turn 1/2 3 Suit: two strong controlling suits (5+&5+ or 5+&4+)
  | 'single_monster_suit' // Turn 1/2 4 Suit: single very strong long suit (A-K-(Q))
  | 'competitive_suit'    // Turn 2 2 Suit (very good hand) or competitive Suit bid
  | 'competitive_nt';     // 3 NT+ (running tricks or competitive NT)

export interface PartnerBiddingAnalysis {
  hasBid: boolean;
  intention: PartnerBiddingIntention;
  bid: Bid | null;
  bidTurnIndex: number; // 0 = Turn 1, 1 = Turn 2, 2 = Turn 3, 3 = Turn 4, -1 = not yet bid
  isWinning: boolean;
  estimatedMinHCP: number;
  estimatedMaxHCP: number;
  estimatedAvgHCP: number;
  likelySuitContract: boolean;
  likelyNTContract: boolean;
  controlsPromised: number; // 4 for T1 1S / T2 1NT, 3 for T1 1NT, etc.
  missingOneSuitRisk: boolean; // True for Turn 1 1 NT
  isVeryWeakPreempt: boolean; // True for Turn 1 2 Suit (when team score < 8)
  isPossibleDeceptiveClincher: boolean; // True for Turn 1 2 Suit when team score >= 8
  hasTwoStrongSuits: boolean; // True for Turn 1/2 3 Suit
}

/**
 * Symmetric Auction Convention Decoder (works for BOTH partner and opponents).
 * Decodes Turn 1, Turn 2, Turn 3, and Turn 4 bids per BIDDING_CONVENTIONS.md.
 */
export function analyzeSeatAuctionConvention(
  gameState: GameState,
  targetSeat: Seat
): PartnerBiddingAnalysis {
  const bids = gameState.bids || [];
  const bidTurnIndex = bids.findIndex((b) => b.seat === targetSeat);
  const seatBid = bidTurnIndex >= 0 ? bids[bidTurnIndex] : null;
  const isWinning = gameState.highestBidder === targetSeat;
  const seatTeam = getTeam(targetSeat);
  const seatScore = gameState.matchScores?.[seatTeam] ?? 0;

  if (!seatBid) {
    return {
      hasBid: false,
      intention: 'none',
      bid: null,
      bidTurnIndex: -1,
      isWinning: false,
      estimatedMinHCP: 0,
      estimatedMaxHCP: 20,
      estimatedAvgHCP: 9.5,
      likelySuitContract: false,
      likelyNTContract: false,
      controlsPromised: 0,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  if (seatBid.type === 'pass') {
    // Turn 1 Pass = normal/medium hand (stronger than Turn 1 2 Suit); Turn 2 Pass = weak/ordinary
    const avgHcp = bidTurnIndex === 0 ? 5.8 : 5.0;
    return {
      hasBid: true,
      intention: 'pass',
      bid: seatBid,
      bidTurnIndex,
      isWinning: false,
      estimatedMinHCP: bidTurnIndex === 0 ? 3 : 0,
      estimatedMaxHCP: 9,
      estimatedAvgHCP: avgHcp,
      likelySuitContract: false,
      likelyNTContract: false,
      controlsPromised: 0,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  const level = seatBid.level || 1;
  const contractType = seatBid.contractType || 'Suit';

  // --- NT Bids ---
  if (contractType === 'NT') {
    if (level === 1) {
      if (bidTurnIndex === 0) {
        // Turn 1 1 NT: Controls 3 suits (1 suit missing)
        return {
          hasBid: true,
          intention: 'open_nt',
          bid: seatBid,
          bidTurnIndex,
          isWinning,
          estimatedMinHCP: 11,
          estimatedMaxHCP: 18,
          estimatedAvgHCP: 14.5,
          likelySuitContract: false,
          likelyNTContract: true,
          controlsPromised: 3,
          missingOneSuitRisk: true,
          isVeryWeakPreempt: false,
          isPossibleDeceptiveClincher: false,
          hasTwoStrongSuits: false,
        };
      }
      // Turn 2 1 NT (same as Turn 1 1 Suit: all 4 suits controlled) or later 1 NT
      return {
        hasBid: true,
        intention: 'open_nt',
        bid: seatBid,
        bidTurnIndex,
        isWinning,
        estimatedMinHCP: 12,
        estimatedMaxHCP: 18,
        estimatedAvgHCP: 15.0,
        likelySuitContract: false,
        likelyNTContract: true,
        controlsPromised: 4,
        missingOneSuitRisk: false,
        isVeryWeakPreempt: false,
        isPossibleDeceptiveClincher: false,
        hasTwoStrongSuits: false,
      };
    }

    // Any Turn 2 NT / 3 NT+: Running tricks from lead
    return {
      hasBid: true,
      intention: level === 2 ? 'strong_nt' : 'competitive_nt',
      bid: seatBid,
      bidTurnIndex,
      isWinning,
      estimatedMinHCP: 16,
      estimatedMaxHCP: 24,
      estimatedAvgHCP: 18.0,
      likelySuitContract: false,
      likelyNTContract: true,
      controlsPromised: 3,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  // --- Suit Bids ---
  if (level === 1) {
    // Turn 1 1 Suit (or Turn 2 1 Suit): Strong hand controlling ALL 4 suits
    return {
      hasBid: true,
      intention: 'open_suit',
      bid: seatBid,
      bidTurnIndex,
      isWinning,
      estimatedMinHCP: 10,
      estimatedMaxHCP: 17,
      estimatedAvgHCP: 12.8,
      likelySuitContract: true,
      likelyNTContract: false,
      controlsPromised: 4,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  if (level === 2) {
    if (bidTurnIndex === 0) {
      // Turn 1 2 Suit: Very weak preemptive blocker (UNLESS team score >= 8 deceptive clincher)
      if (seatScore >= 8 && seatScore < 10) {
        return {
          hasBid: true,
          intention: 'competitive_suit',
          bid: seatBid,
          bidTurnIndex,
          isWinning,
          estimatedMinHCP: 10,
          estimatedMaxHCP: 16,
          estimatedAvgHCP: 12.0,
          likelySuitContract: true,
          likelyNTContract: false,
          controlsPromised: 2,
          missingOneSuitRisk: false,
          isVeryWeakPreempt: false,
          isPossibleDeceptiveClincher: true,
          hasTwoStrongSuits: false,
        };
      }
      return {
        hasBid: true,
        intention: 'weak_preempt_suit',
        bid: seatBid,
        bidTurnIndex,
        isWinning,
        estimatedMinHCP: 0,
        estimatedMaxHCP: 7,
        estimatedAvgHCP: 4.0,
        likelySuitContract: true,
        likelyNTContract: false,
        controlsPromised: 0,
        missingOneSuitRisk: false,
        isVeryWeakPreempt: true,
        isPossibleDeceptiveClincher: false,
        hasTwoStrongSuits: false,
      };
    }

    // Turn 2 2 Suit: Very good hand (stronger than Turn 2 1 Suit)
    return {
      hasBid: true,
      intention: 'competitive_suit',
      bid: seatBid,
      bidTurnIndex,
      isWinning,
      estimatedMinHCP: 12,
      estimatedMaxHCP: 18,
      estimatedAvgHCP: 14.5,
      likelySuitContract: true,
      likelyNTContract: false,
      controlsPromised: 3,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  if (level === 3 && bidTurnIndex <= 1) {
    // Turn 1 / Turn 2 3 Suit: Strictly TWO strong controlling suits (5+&5+ or 5+&4+)
    return {
      hasBid: true,
      intention: 'two_suited_strong',
      bid: seatBid,
      bidTurnIndex,
      isWinning,
      estimatedMinHCP: 12,
      estimatedMaxHCP: 19,
      estimatedAvgHCP: 14.8,
      likelySuitContract: true,
      likelyNTContract: false,
      controlsPromised: 2,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: true,
    };
  }

  if (level === 4 && bidTurnIndex <= 1) {
    // Turn 1 / Turn 2 4 Suit: Single very strong long suit (A-K-(Q))
    return {
      hasBid: true,
      intention: 'single_monster_suit',
      bid: seatBid,
      bidTurnIndex,
      isWinning,
      estimatedMinHCP: 13,
      estimatedMaxHCP: 20,
      estimatedAvgHCP: 15.5,
      likelySuitContract: true,
      likelyNTContract: false,
      controlsPromised: 1,
      missingOneSuitRisk: false,
      isVeryWeakPreempt: false,
      isPossibleDeceptiveClincher: false,
      hasTwoStrongSuits: false,
    };
  }

  return {
    hasBid: true,
    intention: 'competitive_suit',
    bid: seatBid,
    bidTurnIndex,
    isWinning,
    estimatedMinHCP: 12,
    estimatedMaxHCP: 18,
    estimatedAvgHCP: 14.0,
    likelySuitContract: true,
    likelyNTContract: false,
    controlsPromised: 2,
    missingOneSuitRisk: false,
    isVeryWeakPreempt: false,
    isPossibleDeceptiveClincher: false,
    hasTwoStrongSuits: false,
  };
}

export function analyzePartnerBiddingIntention(
  gameState: GameState,
  mySeat: Seat
): PartnerBiddingAnalysis {
  return analyzeSeatAuctionConvention(gameState, getPartner(mySeat));
}

// -------------------------------------------------------------
// Tournament Super Bot Bidding Engine (Expected Value Optimization)
// -------------------------------------------------------------

/**
 * Estimates Match-Win Probability in [0, 1] under Tadfeea / Whist 400 (+10 win / -10 elimination) rules.
 * Accounts for both score differential AND proximity to +10 victory or -10 elimination.
 */
export function estimateMatchWinProb(myScore: number, oppScore: number): number {
  if (myScore >= 10 && oppScore >= 10) return myScore >= oppScore ? 1.0 : 0.0;
  if (myScore >= 10) return 1.0;
  if (oppScore >= 10) return 0.0;
  if (myScore <= -10 && oppScore <= -10) return myScore >= oppScore ? 1.0 : 0.0;
  if (myScore <= -10) return 0.0;
  if (oppScore <= -10) return 1.0;

  // Non-linear score value: points near +10 (clinching) and -10 (elimination cliff) carry extra weight
  const scoreValue = (s: number): number => {
    let v = s * 0.24;
    if (s >= 6) v += (s - 5) * 0.14;
    if (s <= -6) v -= (-5 - s) * 0.16;
    return v;
  };
  const z = scoreValue(myScore) - scoreValue(oppScore);
  return 1 / (1 + Math.exp(-z));
}

export interface BotBidDecision {
  bid: Bid;
  reason: string;
}

export function getSuperBotBidWithReason(
  gameState: GameState,
  seat: Seat,
  policyOverride?: BotPolicyData
): BotBidDecision {
  const hand = gameState.hands[seat] || [];
  const hcp = calculateHCP(hand);
  const strongest = getStrongestSuit(hand);
  const isDealer = gameState.dealer === seat;
  const isFinalTurn = gameState.auctionTurnsCount === 3;
  const highest = gameState.highestBid;
  const myTeam = getTeam(seat);
  const oppTeam = myTeam === 'TeamA' ? 'TeamB' : 'TeamA';
  const partner = getPartner(seat);
  const policy = policyOverride || getActiveBotPolicy();
  const myTurnIndex = gameState.auctionTurnsCount; // 0 = Turn 1, 1 = Turn 2, 2 = Turn 3, 3 = Turn 4 (Dealer)

  // 1. Symmetric Auction Convention Decoding (Partner + Highest Bidder / Opponents)
  const partnerAnalysis = analyzePartnerBiddingIntention(gameState, seat);
  const highestBidderAnalysis =
    gameState.highestBidder && gameState.highestBidder !== seat
      ? analyzeSeatAuctionConvention(gameState, gameState.highestBidder)
      : null;
  const oppHighestIsWeakPreempt = Boolean(
    highestBidderAnalysis &&
      getTeam(gameState.highestBidder!) !== myTeam &&
      highestBidderAnalysis.isVeryWeakPreempt
  );

  // 2. Distribution points (DOP) & Suit Control Analysis (BIDDING_CONVENTIONS.md)
  let dop = 0;
  const suitCounts: Record<Suit, number> = { S: 0, H: 0, D: 0, C: 0 };
  for (const c of hand) suitCounts[c.suit]++;
  for (const s of SUITS) {
    if (suitCounts[s] === 0) dop += policy.partnershipCoefficients.voidBonus;
    else if (suitCounts[s] === 1) dop += policy.partnershipCoefficients.singletonBonus;
    else if (suitCounts[s] === 2) dop += policy.partnershipCoefficients.doubletonBonus;
  }
  // Extra length bonus (6th card +1, 7th+ card +2)
  if (strongest.count >= 6) dop += (strongest.count - 5);

  const effectivePower = hcp + dop;
  const balanced = isHandBalanced(hand);
  const ntReady = isHandNTEligible(hand);
  const ntStoppers = countNTStoppers(hand);
  const controls = evaluateSuitControls(hand);
  const straightAnalysis = evaluateStraightRunningTricks(hand);

  // Critical Whist 400 Invariant: Did the opposite side already call No Trump?
  const opponentBidNT = (gameState.bids || []).some(
    (b) => b.type === 'bid' && b.contractType === 'NT' && getTeam(b.seat) !== myTeam
  );

  // Match Context & Vulnerability
  const currentScore = gameState.matchScores[myTeam];
  const oppScore = gameState.matchScores[oppTeam];
  const isCloseToElimination = currentScore <= -7;
  const isCloseToVictory = currentScore >= 7; // At +7, a 4-point win (+4) achieves +11 match victory!

  const combinedHCP = hcp + partnerAnalysis.estimatedAvgHCP;
  const combinedPower = effectivePower + partnerAnalysis.estimatedAvgHCP;

  // Rule of 20 check for opening: HCP + sum of 2 longest suits >= 20
  const sortedSuitCounts = Object.values(suitCounts).sort((a, b) => b - a);
  const ruleOf20 = hcp + (sortedSuitCounts[0] || 0) + (sortedSuitCounts[1] || 0) >= 20;

  // =========================================================================
  // CONVENTION #10 (ANY TURN): 2 NT / 3 NT Straight Running Tricks From Lead
  // Bid 2 NT (8 tricks) or 3 NT (9 tricks) if hand can cash all (or within 1-2)
  // straight from opening lead without losing the turn.
  // (On Turn 4 Dealer over opponent NT, prefer Dealer Match NT at same level first.)
  // =========================================================================
  const deferToDealerMatchNT = Boolean(
    isDealer && isFinalTurn && highest && highest.type === 'bid' && highest.contractType === 'NT'
  );
  if (straightAnalysis.straightSuitCount >= 1 && !deferToDealerMatchNT) {
    // Insight #1 (Board #11): Require genuine top honors (immediateTopTricks >= 7) for 3 NT
    // so speculative A-K-Q-x-x-x length doesn't jump over 1 Suit into a -6 set!
    const canRun3NT = opponentBidNT
      ? straightAnalysis.canFulfillFromLead(9) && straightAnalysis.immediateTopTricks >= 6
      : straightAnalysis.solidRunningTricks >= 9 && straightAnalysis.immediateTopTricks >= 7;
    const canRun2NT = opponentBidNT
      ? straightAnalysis.canFulfillFromLead(8) && straightAnalysis.immediateTopTricks >= 5
      : (straightAnalysis.solidRunningTricks >= 8 && straightAnalysis.immediateTopTricks >= 5) ||
        (straightAnalysis.solidRunningTricks >= 7 && straightAnalysis.immediateTopTricks >= 5 && controls.controlledCount >= 3 && hcp >= 16);

    if (canRun3NT && isBidHigher(3, 'NT', highest) && !(partnerAnalysis.isWinning && (partnerAnalysis.bid?.level ?? 0) >= 3 && partnerAnalysis.bid?.contractType === 'NT')) {
      return {
        bid: { seat, type: 'bid', level: 3, contractType: 'NT' },
        reason: `Any-turn 3 NT convention: ${straightAnalysis.solidRunningTricks} straight running tricks from lead`,
      };
    }
    if (canRun2NT && isBidHigher(2, 'NT', highest) && !(partnerAnalysis.isWinning && (partnerAnalysis.bid?.level ?? 0) >= 2 && partnerAnalysis.bid?.contractType === 'NT')) {
      return {
        bid: { seat, type: 'bid', level: 2, contractType: 'NT' },
        reason: `Any-turn 2 NT convention: ${straightAnalysis.solidRunningTricks} straight running tricks from lead`,
      };
    }
  }

  // =========================================================================
  // TURN 1 (FIRST HAND) OPENING CONVENTIONS (BIDDING_CONVENTIONS.md Section 2)
  // =========================================================================
  if (myTurnIndex === 0 && (!highest || highest.type === 'pass')) {
    const hasGoodSuitOrTricks =
      controls.estimatedSoloTricks >= 4.0 ||
      hcp >= 11 ||
      controls.longSuits.some((s) => s.length >= 5 && s.isControlled);

    // 1A. Turn 1 4 Suit: Single very strong long suit (e.g., 7+ A-K-Q with strong side winners for 10 tricks)
    if (controls.hasSingleMonsterSuit && controls.estimatedSoloTricks >= 6.2 && hcp >= 15 && !isCloseToElimination) {
      return {
        bid: { seat, type: 'bid', level: 4, contractType: 'Suit' },
        reason: `Turn 1 4 Suit convention: single very strong long suit (${controls.longSuits[0].suit}, ${controls.longSuits[0].length} cards, ~${controls.estimatedSoloTricks.toFixed(1)} solo tricks)`,
      };
    }

    // 1B. Turn 1 3 Suit: Strictly TWO strong controlling suits (5+&5+, or 5+&4+ with one extremely good)
    if (controls.hasTwoStrongSuits && hcp >= 13 && controls.estimatedSoloTricks >= 4.8 && !isCloseToElimination) {
      return {
        bid: { seat, type: 'bid', level: 3, contractType: 'Suit' },
        reason: `Turn 1 3 Suit convention: two strong controlling suits (${controls.longSuits[0].suit}${controls.longSuits[0].length} & ${controls.longSuits[1].suit}${controls.longSuits[1].length})`,
      };
    }

    // 1C. Turn 1 1 Suit (STRICT INVARIANT: NEVER called without controlling ALL 4 suits!)
    if (controls.controlledCount === 4 && (hcp >= 11 || controls.estimatedSoloTricks >= 4.2)) {
      return {
        bid: { seat, type: 'bid', level: 1, contractType: 'Suit' },
        reason: `Turn 1 1 Suit convention: controls all 4 suits (~${controls.estimatedSoloTricks.toFixed(1)} tricks, ${hcp} HCP) — inviting partner to NT`,
      };
    }

    // 1D. Turn 1 1 NT (STRICT INVARIANT: NEVER called without controlling 3 suits; 1 suit missing)
    // Never pass a 14+ HCP 3-control hand; for 12-13 HCP require ~4+ solo tricks so scattered hands don't crash.
    const voidAllowedForT1NT = controls.voidCount === 0 || (hcp >= 14 && controls.estimatedSoloTricks >= 5.0);
    const strongEnoughForT1NT =
      hcp >= 14 ||
      (hcp >= 13 && controls.estimatedSoloTricks >= 4.0) ||
      (hcp >= 12 && controls.estimatedSoloTricks >= 4.5);
    if (controls.controlledCount === 3 && controls.strongControlledCount >= 3 && voidAllowedForT1NT && strongEnoughForT1NT) {
      return {
        bid: { seat, type: 'bid', level: 1, contractType: 'NT' },
        reason: `Turn 1 1 NT convention: controls 3/4 suits (missing ${controls.uncontrolledSuits[0]}, ~${controls.estimatedSoloTricks.toFixed(1)} tricks, ${hcp} HCP)`,
      };
    }

    // 1D-2. Insight #2 (Board #1): Never pass a 16+ HCP powerhouse on Turn 1 just because controls are concentrated in 2 suits!
    if (hcp >= 16 && controls.estimatedSoloTricks >= 5.0 && !isCloseToElimination) {
      if (strongest.count >= 5) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
          reason: `Turn 1 powerhouse override: ${hcp} HCP concentrated in ${strongest.suit} (~${controls.estimatedSoloTricks.toFixed(1)} tricks)`,
        };
      }
      if (ntReady && controls.controlledCount >= 3) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'NT' },
          reason: `Turn 1 powerhouse 2 NT: ${hcp} HCP with ${controls.controlledCount}/4 controls`,
        };
      }
    }

    // 1E. Turn 1 2 Suit — Score-8 Deceptive Clincher (need +2 to win match with a makeable hand)
    if (
      currentScore >= 8 &&
      currentScore < 10 &&
      strongest.count >= 5 &&
      hcp >= 11 &&
      controls.estimatedSoloTricks >= 4.0
    ) {
      return {
        bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
        reason: `Turn 1 2 Suit tactical clincher at score ${currentScore}: disguising makeable hand to clinch +2 win`,
      };
    }

    // 1F. Turn 1 2 Suit — Very Weak Hand / Preemptive Blocker
    // Criteria: genuinely extreme bust (1-2 winning cards, <= 4 HCP, <= 1 control, no 5+ suit)
    // so we don't needlessly sacrifice -2 on playable 5-6 HCP hands.
    // Score protection: Pass instead when protecting a lead (>= 4) or close to elimination.
    const isVeryWeakPreemptHand =
      controls.winningCardsCount >= 1 &&
      controls.winningCardsCount <= 2 &&
      !controls.hasAny5PlusSuit &&
      hcp <= 4 &&
      controls.controlledCount <= 1;
    if (isVeryWeakPreemptHand && currentScore < 4 && !isCloseToElimination) {
      return {
        bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
        reason: `Turn 1 2 Suit convention: very weak preemptive blocker (${hcp} HCP, ${controls.winningCardsCount} winning cards, no 5+ suit)`,
      };
    }

    // 1G. Turn 1 Pass — Normal / medium hand (stronger than Turn 1 2 Suit), or high-score protective pass
    return {
      bid: { seat, type: 'pass' },
      reason: `Turn 1 Pass convention: medium/non-qualifying hand (${controls.controlledCount}/4 controls, ${hcp} HCP)`,
    };
  }

  // =========================================================================
  // TURN 2 (SECOND HAND) CONVENTIONS (BIDDING_CONVENTIONS.md Section 3)
  // Always follows Turn 2 conventions even if Turn 1 passed; respects Dealer partner.
  // =========================================================================
  if (myTurnIndex === 1) {
    const turn1Passed = !highest || highest.type === 'pass';

    if (turn1Passed) {
      // Restrained 4 Suit / 3 Suit (partner is Dealer, don't crowd unnecessarily)
      if (controls.hasSingleMonsterSuit && controls.estimatedSoloTricks >= 7.5 && !isCloseToElimination) {
        return {
          bid: { seat, type: 'bid', level: 4, contractType: 'Suit' },
          reason: `Turn 2 4 Suit convention: monster single long suit (${controls.longSuits[0].suit})`,
        };
      }
      if (controls.hasTwoStrongSuits && controls.estimatedSoloTricks >= 6.5 && !isCloseToElimination) {
        return {
          bid: { seat, type: 'bid', level: 3, contractType: 'Suit' },
          reason: `Turn 2 3 Suit convention: two strong controlling suits`,
        };
      }
      // Turn 2 2 Suit: Very good hand with 5+ card suit (stronger than Turn 2 1 Suit; no artificial 3-control gate!)
      if (
        (strongest.count >= 5 && (hcp >= 13 || effectivePower >= 15)) ||
        (strongest.count >= 6 && hcp >= 12)
      ) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
          reason: `Turn 2 2 Suit convention: very good hand (${hcp} HCP, ${controls.controlledCount}/4 controls, ${strongest.count}-card ${strongest.suit})`,
        };
      }
      // Turn 2 1 NT: Very strong hand controlling all 4 suits (or 14+ HCP NT-ready with 3+ controls)
      if (
        (controls.controlledCount === 4 && (hcp >= 12 || controls.estimatedSoloTricks >= 4.8)) ||
        (controls.controlledCount >= 3 && hcp >= 14 && (balanced || ntReady))
      ) {
        return {
          bid: { seat, type: 'bid', level: 1, contractType: 'NT' },
          reason: `Turn 2 1 NT convention: very strong hand controlling ${controls.controlledCount}/4 suits (${hcp} HCP)`,
        };
      }
      // Turn 2 1 Suit: Occasional, same as Turn 1 1 Suit (4-suit control; or sound playable 5-card with >= 11 HCP)
      const t2Agg = policy.partnershipCoefficients?.biddingAggression ?? 1.15;
      const t2Relief = t2Agg > 1.0 ? Math.min(1.0, (t2Agg - 1.0) * 3) : 0;
      if (
        (controls.controlledCount === 4 && (hcp >= 10 || controls.estimatedSoloTricks >= 4.0)) ||
        (strongest.count >= 5 && hcp >= 11.5 - t2Relief) ||
        hcp >= 13.5 - t2Relief
      ) {
        return {
          bid: { seat, type: 'bid', level: 1, contractType: 'Suit' },
          reason: `Turn 2 1 Suit convention: playable opening (${hcp} HCP, ${controls.controlledCount}/4 controls)`,
        };
      }
      // Turn 2 Pass: Weak or ordinary hand (never preempt with 2 Suit on Turn 2; let Dealer act on Turn 4)
      return {
        bid: { seat, type: 'pass' },
        reason: `Turn 2 Pass convention: weak/ordinary hand (${hcp} HCP, ${controls.controlledCount}/4 controls) — deferring to Dealer partner`,
      };
    }

    // Turn 1 made a bid — Turn 2 responds competitively using Turn 2 conventions + decoding Turn 1!
    const t1Level = highest.level || 1;
    const t1Type = highest.contractType || 'Suit';
    const t2Agg = policy.partnershipCoefficients?.biddingAggression ?? 1.15;
    const t2Relief = t2Agg > 1.0 ? Math.min(1.5, (t2Agg - 1.0) * 4) : 0;

    if (t1Type === 'Suit' && t1Level === 1) {
      // Over Turn 1 1 Suit: Turn 2 1 NT = 4-suit control; Turn 2 2 Suit = strong competitive hand
      if (controls.controlledCount === 4 && (hcp >= 12 - t2Relief * 0.5 || controls.estimatedSoloTricks >= 4.8)) {
        return {
          bid: { seat, type: 'bid', level: 1, contractType: 'NT' },
          reason: `Turn 2 1 NT over Turn 1 1 Suit: controls all 4 suits (${hcp} HCP)`,
        };
      }
      if (
        (strongest.count >= 5 && (hcp >= 12 - t2Relief || effectivePower >= 14 - t2Relief)) ||
        (strongest.count >= 6 && (hcp >= 10.5 - t2Relief || effectivePower >= 13))
      ) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
          reason: `Turn 2 2 Suit over Turn 1 1 Suit: competitive hand (${hcp} HCP, ${strongest.count}-card ${strongest.suit})`,
        };
      }
      return {
        bid: { seat, type: 'pass' },
        reason: `Turn 2 Pass over Turn 1 1 Suit: deferring to Dealer partner`,
      };
    }

    if (t1Type === 'NT' && t1Level === 1) {
      // Over Turn 1 1 NT (3 controls, 1 missing): respect Anti-NT-over-NT; compete 2 Suit with strong suit
      if (
        (strongest.count >= 5 && (hcp >= 12 - t2Relief || effectivePower >= 14 - t2Relief)) ||
        (strongest.count >= 6 && (hcp >= 10 - t2Relief || effectivePower >= 13))
      ) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
          reason: `Turn 2 2 Suit over Turn 1 1 NT: competitive hand (${hcp} HCP, ${strongest.count}-card ${strongest.suit})`,
        };
      }
      return {
        bid: { seat, type: 'pass' },
        reason: `Turn 2 Pass over Turn 1 1 NT: deferring to Dealer partner`,
      };
    }

    if (t1Type === 'Suit' && t1Level === 2 && oppHighestIsWeakPreempt) {
      // Turn 1 bid 2 Suit (very weak preempt!): Turn 2 can bid 3 Suit with powerhouse, else pass to let Dealer match 2 Suit!
      if (
        (controls.hasTwoStrongSuits && controls.estimatedSoloTricks >= 5.8) ||
        (strongest.count >= 6 && (hcp >= 12.5 - t2Relief || effectivePower >= 15.5 - t2Relief))
      ) {
        return {
          bid: { seat, type: 'bid', level: 3, contractType: 'Suit' },
          reason: `Turn 2 3 Suit over Turn 1 weak 2 Suit preempt: strong hand (${hcp} HCP)`,
        };
      }
      return {
        bid: { seat, type: 'pass' },
        reason: `Turn 2 Pass over Turn 1 weak 2 Suit: letting Dealer partner match 2 Suit cleanly`,
      };
    }
    // For higher Turn 1 bids (3 Suit, 4 Suit, 2 NT+), fall through to Match-Equity / Sacrifice evaluation below
  }

  // 3. Dealer Privilege Resolution on Turn 4 (Final Turn — Competitive & Match-Aware)
  let dealerHandledMatchFailure = false;
  if (isDealer && isFinalTurn && highest && highest.type === 'bid' && highest.level) {
    const privileges = getDealerPrivileges(highest);
    const dealerAgg = policy.partnershipCoefficients?.biddingAggression ?? 1.15;
    const dealerRelief = dealerAgg > 1.0 ? Math.min(1.5, (dealerAgg - 1.0) * 4) : 0;

    // If partner (Turn 2) already holds the winning bid:
    if (gameState.highestBidder === partner) {
      if (
        highest.contractType === 'Suit' &&
        highest.level === 2 &&
        !opponentBidNT &&
        ntReady &&
        ntStoppers >= 3 &&
        (hcp >= 14 - dealerRelief * 0.5 || (hcp >= 12 && isCloseToVictory))
      ) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'NT' },
          reason: `Turn 4 Dealer upgraded Turn 2 partner's strong 2 Suit to 2 NT (${hcp} HCP, ${ntStoppers} stoppers)`,
        };
      }
      return { bid: { seat, type: 'pass' }, reason: `Passed on Turn 4: partner holds the winning bid` };
    }

    // Opponent holds highest bid on Turn 4: Dealer evaluates Match Privileges
    const tSuit1 = policy.biddingMatrix['1_Suit'];
    const minSuitLen = tSuit1?.minSuitLength ?? 5;
    const minSuitHcp = tSuit1?.minHCP ?? 10;
    const partnerHasOpening =
      partnerAnalysis.intention === 'open_suit' ||
      partnerAnalysis.intention === 'open_nt' ||
      partnerAnalysis.intention === 'competitive_suit' ||
      partnerAnalysis.intention === 'two_suited_strong';
    const partnerPassed = partnerAnalysis.intention === 'pass';

    // A. Match Suit: Same-level steal privilege! Calibrated by level & live biddingAggression.
    if (privileges.canMatchSuit && privileges.matchedSuitLevel) {
      const matchLvl = privileges.matchedSuitLevel;
      let shouldMatchSuit = false;

      if (matchLvl === 1) {
        // 7 tricks needed — same-level steal over opponent's 1 Suit is high-value!
        const dealerCanSupport = strongest.count >= 4 && (hcp >= 7.5 || effectivePower >= 8.5);
        const dealerHasOwnSuit =
          strongest.count >= minSuitLen &&
          (hcp >= minSuitHcp - 1.5 - dealerRelief * 0.5 || effectivePower >= minSuitHcp - 0.5 - dealerRelief * 0.5);
        const strongBalancedSteal = strongest.count >= 4 && hcp >= 12 - dealerRelief;
        shouldMatchSuit =
          (partnerHasOpening && dealerCanSupport) ||
          dealerHasOwnSuit ||
          strongBalancedSteal ||
          combinedPower >= 18.5 - dealerRelief;
      } else if (matchLvl === 2) {
        // 8 tricks needed (if opponent's 2 Suit was a Turn 1 weak preempt, punish it aggressively!)
        const dealerCanSupport = partnerHasOpening && strongest.count >= 4 && (hcp >= 7.5 || effectivePower >= 8.5);
        const dealerHasOwnSuit = oppHighestIsWeakPreempt
          ? strongest.count >= 5 && (hcp >= 9.5 - dealerRelief * 0.5 || effectivePower >= 11 - dealerRelief * 0.5)
          : !partnerPassed
          ? strongest.count >= 5 && (hcp >= 10.5 - dealerRelief * 0.5 || effectivePower >= 12.5 - dealerRelief * 0.5)
          : strongest.count >= 5 && (hcp >= 12 - dealerRelief * 0.5 || effectivePower >= 14 - dealerRelief * 0.5);
        shouldMatchSuit =
          dealerCanSupport || dealerHasOwnSuit || (partnerHasOpening && combinedPower >= 21 - dealerRelief);
      } else if (matchLvl === 3) {
        // 9 tricks needed: Keep strict calibration (never match weak 9-HCP hand when partner passed)
        const strongPartnerFit =
          partnerHasOpening &&
          ((strongest.count >= 5 && hcp >= 11 - dealerRelief * 0.5 && combinedPower >= 24.5 - dealerRelief) ||
            (strongest.count >= 6 && effectivePower >= 12.5 - dealerRelief * 0.5 && combinedPower >= 23.5 - dealerRelief));
        const soloPowerhouse =
          !partnerHasOpening &&
          strongest.count >= 6 &&
          (hcp >= 14 || effectivePower >= 17) &&
          (!partnerPassed || effectivePower >= 18);
        shouldMatchSuit = strongPartnerFit || soloPowerhouse;
      } else {
        // Level 4+ (10+ tricks needed): Monster hand only
        shouldMatchSuit =
          strongest.count >= 6 &&
          ((partnerHasOpening && hcp >= 13 && combinedPower >= 28) || hcp >= 17);
      }

      if (shouldMatchSuit) {
        return {
          bid: {
            seat,
            type: 'bid',
            level: matchLvl,
            contractType: 'Suit',
            isDealerPrivilegeMatch: true,
          },
          reason: `Turn 4 Dealer privilege: matched ${matchLvl} Suit at same level (calibrated)`,
        };
      }
    }

    // B. Match NT: Opponent already called NT!
    // STRICT WHIST 400 RULE: Calling NT when opposite side called NT is only allowed with straight running suits!
    if (privileges.canMatchNT && privileges.matchedNTLevel) {
      const targetTricks = 6 + privileges.matchedNTLevel;
      if (straightAnalysis.canFulfillFromLead(targetTricks)) {
        return {
          bid: {
            seat,
            type: 'bid',
            level: privileges.matchedNTLevel,
            contractType: 'NT',
            isDealerPrivilegeMatch: true,
          },
          reason: `Turn 4 Dealer privilege: matched ${privileges.matchedNTLevel} NT with ${straightAnalysis.solidRunningTricks} straight running tricks from lead`,
        };
      }

      // Otherwise, if Dealer has a dominant long suit (6+ cards), outbid in Suit (minL + 1)
      const nextSuitLevel = privileges.matchedNTLevel + 1;
      if (nextSuitLevel <= 3) {
        const strongSuitOverNT =
          nextSuitLevel === 2
            ? strongest.count >= 6 && (hcp >= 10.5 - dealerRelief * 0.5 || effectivePower >= 13.5 - dealerRelief * 0.5) && (!partnerPassed || effectivePower >= 15)
            : strongest.count >= 6 && (hcp >= 13.5 - dealerRelief * 0.5 || (partnerHasOpening && effectivePower >= 13.5 && combinedPower >= 24.5));
        if (strongSuitOverNT) {
          return {
            bid: {
              seat,
              type: 'bid',
              level: nextSuitLevel,
              contractType: 'Suit',
            },
            reason: `Turn 4 Dealer outbid opponent's NT with dominant ${strongest.suit} suit at ${nextSuitLevel} Suit`,
          };
        }
      }
    }

    // C. Upgrade over opponent's 1 Suit / weak 2 Suit to NT with balanced stoppers
    if (!opponentBidNT && highest.contractType === 'Suit' && highest.level === 1 && (balanced || ntReady) && ntStoppers >= 2) {
      if ((partnerHasOpening && hcp >= 10) || (!partnerPassed && hcp >= 14.5 - dealerRelief * 0.5) || (partnerPassed && hcp >= 16.5 - dealerRelief * 0.5)) {
        return {
          bid: {
            seat,
            type: 'bid',
            level: 1,
            contractType: 'NT',
          },
          reason: `Turn 4 Dealer upgraded over opponent's 1 Suit to 1 NT (${hcp} HCP, ${ntStoppers} stoppers)`,
        };
      }
    }
    if (!opponentBidNT && oppHighestIsWeakPreempt && highest.contractType === 'Suit' && highest.level === 2 && (balanced || ntReady) && ntStoppers >= 3 && hcp >= 12.5) {
      return {
        bid: {
          seat,
          type: 'bid',
          level: 2,
          contractType: 'NT',
        },
        reason: `Turn 4 Dealer punished Turn 1 weak 2 Suit preempt with 2 NT (${hcp} HCP, ${ntStoppers} stoppers)`,
      };
    }

    // Do NOT blindly return pass here! Allow Turn 4 Dealer to evaluate Match-Aware Suit Sacrifices
    // (Section 6) when facing a big opponent NT or match-winning bid!
    dealerHandledMatchFailure = true;
  }

  // =========================================================================
  // TURN 3 SACRIFICE ESCALATION (BIDDING_CONVENTIONS.md Section 4.1)
  // When Turn 1 partner bid weak 2 Suit AND Turn 3 is ALSO very weak,
  // sacrifice-escalate to 3/4/5 Suit to block a threatening opponent bid!
  // =========================================================================
  if (
    myTurnIndex === 2 &&
    partnerAnalysis.isVeryWeakPreempt &&
    !partnerAnalysis.isWinning &&
    highest &&
    highest.type === 'bid' &&
    highest.level &&
    !isCloseToElimination
  ) {
    const isTurn3AlsoVeryWeak =
      hcp <= 5 &&
      controls.winningCardsCount <= 2 &&
      !controls.hasAny5PlusSuit &&
      controls.controlledCount <= 1;
    const isHighOpponentThreat =
      highest.contractType === 'NT' || oppScore >= 6 || highest.level >= 3;
    const sacrificeLevel = highest.level + 1;

    if (isTurn3AlsoVeryWeak && isHighOpponentThreat && sacrificeLevel >= 3 && sacrificeLevel <= 5) {
      return {
        bid: { seat, type: 'bid', level: sacrificeLevel, contractType: 'Suit' },
        reason: `Turn 3 sacrifice escalation to ${sacrificeLevel} Suit: both partners very weak, blocking threatening opponent ${highest.level} ${highest.contractType}`,
      };
    }
  }

  // 4. Partner is Currently Winning the Bid: Upgrades & Protection
  if (partnerAnalysis.isWinning) {
    const pBid = partnerAnalysis.bid;
    const pLevel = pBid?.level || 1;
    const pType = pBid?.contractType || 'Suit';

    // Upgrade 4A: Partner is winning 1 Suit (Turn 1 promised ALL 4 suits controlled!).
    if (pLevel === 1 && pType === 'Suit') {
      // 4A-1: Game-winning 2 NT when close to victory or holding strong opening values:
      if (ntReady && ntStoppers >= 2 && (hcp >= 14 || (hcp >= 12 && isCloseToVictory))) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'NT' },
          reason: `Raised partner's 1 Suit (4-suit control) to 2 NT to seal match victory (+4 pts)`,
        };
      }

      // 4A-2: High-Reward 1 NT Upgrade:
      // Partner controls all 4 suits; with 10+ HCP upgrade to 1 NT for doubled points!
      if (ntReady && ntStoppers >= 2 && hcp >= 10) {
        return {
          bid: { seat, type: 'bid', level: 1, contractType: 'NT' },
          reason: `Upgraded partner's 1 Suit (4-suit control) to 1 NT for doubled points (+2 pts)`,
        };
      }

      // 4A-3: Dominant Suit Overcall with 13+ HCP:
      if (!ntReady && strongest.count >= 6 && hcp >= 13) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'Suit' },
          reason: `Shifted to dominant ${strongest.suit} suit at level 2 with 13+ HCP`,
        };
      }
    }

    // Upgrade 4B: Partner is winning 1 NT (Turn 1 promised 3/4 suits controlled — 1 suit missing!).
    // Require >= 3 controls (or 12+ HCP with 2+ controls) to raise to 2 NT so we cover partner's missing suit!
    if (pType === 'NT' && pLevel === 1) {
      const hasStrongCoverage = !partnerAnalysis.missingOneSuitRisk
        ? controls.controlledCount >= 2
        : controls.controlledCount >= 3 || (controls.controlledCount >= 2 && hcp >= 12 && ntReady);
      if (hasStrongCoverage && hcp >= 15 && controls.controlledCount >= 3) {
        return {
          bid: { seat, type: 'bid', level: 3, contractType: 'NT' },
          reason: `Raised partner's 1 NT to 3 NT (+6 pts) with powerhouse ${hcp} HCP and ${controls.controlledCount}/4 controls`,
        };
      }
      if (hasStrongCoverage && hcp >= 10 && (ntReady || strongest.count >= 5)) {
        return {
          bid: { seat, type: 'bid', level: 2, contractType: 'NT' },
          reason: `Raised partner's 1 NT to 2 NT (+4 pts) with ${hcp} HCP and ${controls.controlledCount}/4 controls covering missing-suit risk`,
        };
      }
    }

    // Upgrade 4C: Partner is winning Turn 1 3 Suit (two strong controlling suits).
    // Deduce partner's likely 2 suits (the 2 suits where Turn 3 is shortest/weakest)
    // and check if Turn 3 controls the OTHER 2 suits for a 3 NT upgrade!
    if (pType === 'Suit' && pLevel === 3 && partnerAnalysis.hasTwoStrongSuits && !opponentBidNT) {
      const suitsByMyWeakness = [...SUITS].sort(
        (a, b) =>
          controls.suitDetails[a].length * 2 +
          controls.suitDetails[a].hcp -
          (controls.suitDetails[b].length * 2 + controls.suitDetails[b].hcp)
      );
      const myTwoCoveredSuits = suitsByMyWeakness.slice(2); // The 2 suits I hold best (complementary to partner)
      const bothComplementControlled = myTwoCoveredSuits.every((s) => controls.suitDetails[s].isControlled);
      if (bothComplementControlled && ntReady && (hcp >= 13 || (hcp >= 11 && isCloseToVictory))) {
        return {
          bid: { seat, type: 'bid', level: 3, contractType: 'NT' },
          reason: `Upgraded partner's two-suited 3 Suit to 3 NT: deduced partner holds ${suitsByMyWeakness[0]}/${suitsByMyWeakness[1]} while covering ${myTwoCoveredSuits.join('/')}`,
        };
      }
    }

    // In all other cases (including Turn 1 weak 2 Suit): Partner holds winning bid -> Pass!
    return { bid: { seat, type: 'pass' }, reason: `Passed to protect partner's winning contract at lowest level` };
  }

  // 4. Candidate Bids Generation (Governed by Partner Intention, NT-over-NT Rule & Policy Matrix)
  const candidateBids: Array<{ level: number; type: ContractType }> = [];
  const partnerOpened =
    partnerAnalysis.intention === 'open_suit' ||
    partnerAnalysis.intention === 'open_nt' ||
    partnerAnalysis.intention === 'competitive_suit';
  const partnerPassed = partnerAnalysis.intention === 'pass';

  // Helper: Is bidding NT at `targetLevel` allowed?
  // If an opponent already called NT, ONLY allow NT if we hold 1-2 straight running suits
  // that can immediately fulfill the contract from Trick 1 lead!
  const canBidNTAtLevel = (targetLevel: number): boolean => {
    if (opponentBidNT) {
      return straightAnalysis.canFulfillFromLead(6 + targetLevel);
    }
    return (balanced || ntReady) && (ntStoppers >= 2 || straightAnalysis.canFulfillFromLead(6 + targetLevel));
  };

  if (!highest || highest.type === 'pass') {
    // Late-position opening (Turn 3 after Pass,Pass or Turn 4 after Pass,Pass,Pass):
    // No Turn-1 control constraints apply — open aggressively on playable hands so good deals aren't passed out!
    const tSuit1 = policy.biddingMatrix['1_Suit'];
    const minSuit1Len = tSuit1?.minSuitLength ?? 5;
    const minSuit1Hcp = tSuit1?.minHCP ?? 10;
    const lateSeatBonus = myTurnIndex >= 2 ? 1.0 : 0;
    if (
      (strongest.count >= minSuit1Len &&
        (hcp >= minSuit1Hcp - lateSeatBonus || effectivePower >= minSuit1Hcp + 0.5 - lateSeatBonus || ruleOf20)) ||
      (strongest.count >= 4 && hcp >= minSuit1Hcp + 2 - lateSeatBonus)
    ) {
      candidateBids.push({ level: 1, type: 'Suit' });
    }
    // High-reward 1 NT: balanced or NT-ready hand with stoppers (or straight running suit!)
    const tNT1 = policy.biddingMatrix['1_NT'];
    const minNT1Hcp = tNT1?.minHCP ?? 14;
    if ((canBidNTAtLevel(1) && hcp >= minNT1Hcp - lateSeatBonus * 0.5) || straightAnalysis.canFulfillFromLead(7)) {
      candidateBids.push({ level: 1, type: 'NT' });
    }
    // 2 NT: balanced or NT-ready hand governed by learned threshold (or 8+ straight running tricks!)
    const tNT2 = policy.biddingMatrix['2_NT'];
    const minNT2Hcp = tNT2?.minHCP ?? 16;
    if ((canBidNTAtLevel(2) && hcp >= minNT2Hcp) || straightAnalysis.canFulfillFromLead(8)) {
      candidateBids.push({ level: 2, type: 'NT' });
    }
  } else if (!dealerHandledMatchFailure) {
    // Opponent is currently winning the auction.
    const minL = highest.level || 1;
    const nextL = minL + 1;
    const tNTCurrent = policy.biddingMatrix[`${minL}_NT`];
    const minNTCurrentHcp = tNTCurrent?.minHCP ?? (14 + (minL - 1) * 2);
    const tNTNext = policy.biddingMatrix[`${nextL}_NT`];
    const minNTNextHcp = tNTNext?.minHCP ?? (14 + minL * 2);

    // Level-scaled suit competition check (moderately calibrated by live biddingAggression)
    const biddingAgg = policy.partnershipCoefficients?.biddingAggression ?? 1.15;
    const aggHcpRelief = biddingAgg > 1.0 ? Math.min(1.5, (biddingAgg - 1.0) * 4) : 0;
    const canCompeteSuitAt = (lvl: number, hasPartnerOpen: boolean, hasPartnerPass: boolean): boolean => {
      if (lvl <= 2) {
        if (hasPartnerOpen) return strongest.count >= 4 && (effectivePower >= 9 - aggHcpRelief || combinedPower >= 20 - aggHcpRelief || combinedHCP >= 21 - aggHcpRelief);
        if (hasPartnerPass) return strongest.count >= 5 && (hcp >= 13 || effectivePower >= 15);
        return strongest.count >= 5 && (hcp >= 11 - aggHcpRelief || effectivePower >= 13 - aggHcpRelief);
      }
      if (lvl === 3) {
        if (hasPartnerOpen) {
          return (
            (strongest.count >= 5 && (hcp >= 13 - aggHcpRelief || (effectivePower >= 14 - aggHcpRelief && combinedPower >= 25.5 - aggHcpRelief))) ||
            (strongest.count >= 6 && effectivePower >= 12.5 - aggHcpRelief && combinedPower >= 24 - aggHcpRelief)
          );
        }
        if (hasPartnerPass) return strongest.count >= 6 && (hcp >= 16 - aggHcpRelief || effectivePower >= 18.5 - aggHcpRelief);
        return strongest.count >= 6 && (hcp >= 14.5 - aggHcpRelief || effectivePower >= 17 - aggHcpRelief);
      }
      // Level 4+
      if (hasPartnerOpen) return strongest.count >= 6 && hcp >= 15 - aggHcpRelief && combinedPower >= 29 - aggHcpRelief;
      return strongest.count >= 7 && hcp >= 16.5 - aggHcpRelief;
    };

    if (partnerOpened) {
      // Scenario A: Partner opened earlier, opponent overbid -> Compete with combined partnership strength!
      if (highest.contractType === 'Suit') {
        if (canBidNTAtLevel(minL) && (hcp >= minNTCurrentHcp || combinedHCP >= 22.5)) {
          candidateBids.push({ level: minL, type: 'NT' });
        }
        if (canCompeteSuitAt(nextL, true, false)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        if (canBidNTAtLevel(nextL) && (hcp >= minNTNextHcp || combinedHCP >= 25.5)) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      } else {
        // Highest is NT (Opponent called NT!)
        if (canCompeteSuitAt(nextL, true, false)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        // Only bid NT over opponent's NT if we hold straight running suit(s) that fulfill from lead!
        if (canBidNTAtLevel(nextL)) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      }
    } else if (partnerPassed) {
      // Scenario B: Partner passed (<10 HCP, avg ~5.5) -> Sound independent overcall required
      if (highest.contractType === 'Suit') {
        if (canBidNTAtLevel(minL) && hcp >= 16) {
          candidateBids.push({ level: minL, type: 'NT' });
        }
        if (canCompeteSuitAt(nextL, false, true)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        if (canBidNTAtLevel(nextL) && hcp >= 18) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      } else {
        // Highest is NT (Opponent called NT, partner passed!)
        if (canCompeteSuitAt(nextL, false, true)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        if (canBidNTAtLevel(nextL)) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      }
    } else {
      // Scenario C: Partner has not spoken yet (Turn 2/3 overcall)
      if (highest.contractType === 'Suit') {
        if (canBidNTAtLevel(minL) && hcp >= minNTCurrentHcp) {
          candidateBids.push({ level: minL, type: 'NT' });
        }
        if (canCompeteSuitAt(nextL, false, false)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        if (canBidNTAtLevel(nextL) && hcp >= minNTNextHcp) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      } else {
        // Highest is NT (Opponent called NT!)
        if (canCompeteSuitAt(nextL, false, false)) {
          candidateBids.push({ level: nextL, type: 'Suit' });
        }
        if (canBidNTAtLevel(nextL)) {
          candidateBids.push({ level: nextL, type: 'NT' });
        }
      }
    }
  }

  const validCandidates = candidateBids.filter(
    (b) => b.level <= 4 && isBidHigher(b.level, b.type, highest)
  );

  // 5. Unified Match-Win Equity Evaluator (Turns 3 & 4 — compares Match-Win Probability of Bidding vs. Passing!)
  const biddingAggression = policy.partnershipCoefficients?.biddingAggression ?? 1.15;
  const sacrificeWillingness = policy.partnershipCoefficients?.sacrificeWillingness ?? 1.0;
  const isTrailingMatch = currentScore <= oppScore - 3 && currentScore > -7;

  // Baseline Match-Win Probability if we PASS right now
  let passMatchEquity = estimateMatchWinProb(currentScore, oppScore);
  if (highest && highest.type === 'bid' && highest.level && highest.contractType && getTeam(highest.seat) !== myTeam) {
    const oppLvl = highest.level;
    const oppNT = highest.contractType === 'NT';
    const oppMakeProbBase = oppHighestIsWeakPreempt
      ? 0.42
      : oppLvl === 1
      ? 0.72
      : oppLvl === 2
      ? 0.66
      : 0.58;
    // Strong defensive controls lower opponent's chance of making their contract
    const defBrake = controls.controlledCount >= 3 ? 0.10 : hcp >= 12 ? 0.06 : 0;
    const oppMakeProb = Math.max(0.25, oppMakeProbBase - defBrake);
    const oppGain = oppNT ? oppLvl * 2 + 0.3 : oppLvl + 0.3;
    const oppPen = oppNT ? oppLvl * 2 : oppLvl;
    const defGain = oppNT ? 2 : 1;
    passMatchEquity =
      oppMakeProb * estimateMatchWinProb(currentScore, oppScore + oppGain) +
      (1 - oppMakeProb) * estimateMatchWinProb(currentScore + defGain, oppScore - oppPen);
  } else if (!highest || highest.type === 'pass') {
    // Passing on Turn 3 after Pass,Pass surrenders opening initiative to Dealer (slight equity drag)
    if (myTurnIndex === 2) passMatchEquity -= 0.015;
  }

  let bestBidOption: { level: number; type: ContractType } | null = null;
  let maxEquityGain = -999;

  for (const cand of validCandidates) {
    const matrixEntry = policy.biddingMatrix[`${cand.level}_${cand.type}`];
    const tricksNeeded = 6 + cand.level;

    // Safety checks against reckless overbidding when partner passed
    // (Exception: straight running suit NT that fulfills the contract straight from Trick 1 lead!)
    const canRunNTFromLead = cand.type === 'NT' && straightAnalysis.canFulfillFromLead(tricksNeeded);
    if (partnerPassed && cand.level >= 2 && effectivePower < 14 && !canRunNTFromLead) {
      continue;
    }

    let expectedTricks = 1.5 + (combinedHCP * 0.26);

    if (cand.type === 'Suit') {
      expectedTricks += Math.max(0, strongest.count - 4) * 0.5;
      if (dop > 0) {
        expectedTricks += Math.min(1.5, dop * 0.35);
      }
      if (partnerOpened) {
        const fitBonus = strongest.count >= 5
          ? policy.partnershipCoefficients.fitBonus9PlusTrumps
          : policy.partnershipCoefficients.fitBonus8Trumps;
        expectedTricks += fitBonus;
      }
      if (opponentBidNT) {
        expectedTricks -= 0.45;
      }
    } else {
      if (strongest.count >= 5) {
        expectedTricks += (strongest.count - 4) * 0.4;
      }
      if (!opponentBidNT && ntStoppers >= 3) {
        expectedTricks += 0.45;
      }
      if (canRunNTFromLead) {
        expectedTricks = Math.max(expectedTricks, straightAnalysis.solidRunningTricks + 0.5);
      }
    }

    // Calibrated aggression bonus for playable hands (never applied to weak partner-passed hands)
    if (!isCloseToElimination && !(partnerPassed && hcp <= 11)) {
      const aggDelta = Math.max(-0.25, Math.min(0.45, (biddingAggression - 1.0) * 0.7));
      const hasPlayableShape =
        (cand.type === 'Suit' && strongest.count >= 5 && controls.controlledCount >= 2) ||
        (cand.type === 'NT' && ntStoppers >= 3);
      if (hasPlayableShape) {
        expectedTricks += aggDelta;
      }
      if (isTrailingMatch && hasPlayableShape) {
        expectedTricks += 0.15;
      }
    }

    expectedTricks = Math.min(13, Math.max(2, expectedTricks));

    // Smooth piecewise-linear win probability curve
    const margin = expectedTricks - tricksNeeded;
    let winProb: number;
    if (margin >= 1.0) winProb = 0.94;
    else if (margin >= 0.5) winProb = 0.84 + (margin - 0.5) * 0.20;
    else if (margin >= 0.0) winProb = 0.70 + margin * 0.28;
    else if (margin >= -0.5) winProb = 0.44 + (margin + 0.5) * 0.52;
    else if (margin >= -1.0) winProb = 0.22 + (margin + 1.0) * 0.44;
    else if (margin >= -1.5) winProb = 0.08 + (margin + 1.5) * 0.28;
    else winProb = 0.04;

    const defTricksOverSix = Math.max(0, (13 - expectedTricks) - 6);
    let rewardIfMade: number;
    let penaltySelf: number;
    let defScoreGained: number;
    if (cand.type === 'Suit') {
      rewardIfMade = Math.max(cand.level, expectedTricks - 6);
      penaltySelf = cand.level;
      defScoreGained = defTricksOverSix;
    } else {
      rewardIfMade = cand.level * 2 + Math.max(0, expectedTricks - tricksNeeded);
      penaltySelf = cand.level * 2;
      const defDoubledTricks = Math.min(cand.level, defTricksOverSix);
      const defRegularTricks = Math.max(0, defTricksOverSix - cand.level);
      defScoreGained = defDoubledTricks * 2 + defRegularTricks;
    }

    const candMatchEquity =
      winProb * estimateMatchWinProb(currentScore + rewardIfMade, oppScore) +
      (1 - winProb) * estimateMatchWinProb(currentScore - penaltySelf, oppScore + defScoreGained);

    // Also compute raw expected points (preserves NT doubled-point preference over Suit on strong NT hands!)
    const rawPointEV = winProb * rewardIfMade - (1 - winProb) * (penaltySelf + defScoreGained);
    const empiricalBaseEV = matrixEntry ? matrixEntry.empiricalEV : rawPointEV;
    const empiricalWinRate = matrixEntry ? matrixEntry.empiricalWinRate : 0.78;
    const evRatio = empiricalWinRate > 0 ? winProb / empiricalWinRate : 1.0;
    const blendedPointEV = 0.5 * rawPointEV + 0.5 * (empiricalBaseEV * evRatio);

    // Combined Match-Equity + Point-EV score:
    // Match equity drives pass-vs-bid & match-clinching decisions; blendedPointEV preserves high-reward NT upgrades!
    const equityGain = candMatchEquity - passMatchEquity;
    const combinedScore = equityGain * 10 + blendedPointEV * 0.35;

    // Require positive match-win equity OR strong blended EV over passing
    const minEquityGain = partnerPassed && hcp <= 10
      ? 0.06
      : isCloseToElimination
      ? 0.03
      : Math.max(-0.005, 0.006 - Math.max(0, biddingAggression - 1.0) * 0.025);

    if ((equityGain > minEquityGain || (blendedPointEV > 0.35 && equityGain > -0.005)) && combinedScore > maxEquityGain) {
      maxEquityGain = combinedScore;
      bestBidOption = cand;
    }
  }

  if (bestBidOption) {
    return {
      bid: {
        seat,
        type: 'bid',
        level: bestBidOption.level,
        contractType: bestBidOption.type,
      },
      reason: `Bid ${bestBidOption.level} ${bestBidOption.type} (Match-Equity Score: +${maxEquityGain.toFixed(2)})`,
    };
  }

  // =========================================================================
  // 6. MATCH-AWARE SACRIFICE BIDDING ("Bid to Lose" in Suit Only)
  // When opponents hold a big contract (2 NT / 3 NT / high Suit) or a match-winning
  // bid (oppScore + oppGain >= 10), intentionally taking a bounded Suit loss (-L)
  // can be strictly better than letting opponents score +4/+6 or win the match!
  // =========================================================================
  if (
    sacrificeWillingness > 0 &&
    highest &&
    highest.type === 'bid' &&
    highest.level &&
    highest.contractType &&
    getTeam(highest.seat) !== myTeam
  ) {
    const oppLevel = highest.level;
    const oppIsNT = highest.contractType === 'NT';
    const oppExpectedGain = oppIsNT ? oppLevel * 2 : oppLevel;
    const oppMatchWinThreat = oppScore + oppExpectedGain >= 10;

    // Only consider sacrificing against big opponent contracts (2 NT+, 3 Suit+, or any match-winning bid)
    const isBigOpponentThreat =
      oppMatchWinThreat || (oppIsNT && oppLevel >= 2) || (!oppIsNT && oppLevel >= 3);

    const sacLevel = oppLevel + 1;
    const hasSacrificeShape =
      strongest.count >= 6 ||
      (strongest.count >= 5 && partnerOpened && (suitCounts.S === 0 || suitCounts.H === 0 || suitCounts.D === 0 || suitCounts.C === 0 || Object.values(suitCounts).some((c) => c === 1)));

    if (
      isBigOpponentThreat &&
      hasSacrificeShape &&
      sacLevel <= 4 &&
      isBidHigher(sacLevel, 'Suit', highest)
    ) {
      // Safety guard: NEVER sacrifice into -10 self-elimination unless passing already loses the match!
      const wouldSelfEliminate = currentScore - sacLevel <= -10;
      if (!wouldSelfEliminate || oppMatchWinThreat) {
        // Estimate our tricks in a Suit sacrifice (trump length + distribution prevents massive overtricks)
        let sacExpectedTricks = 1.5 + combinedHCP * 0.24 + Math.max(0, strongest.count - 4) * 0.65;
        if (dop > 0) sacExpectedTricks += Math.min(1.5, dop * 0.35);
        if (partnerOpened) sacExpectedTricks += 1.0;
        sacExpectedTricks = Math.min(11, Math.max(4, sacExpectedTricks));

        const sacTricksNeeded = 6 + sacLevel;
        const sacDefOverSix = Math.max(0, 13 - sacExpectedTricks - 6);
        const expectedSacPenalty = -(sacLevel + sacDefOverSix);
        const sacWinProb = sacExpectedTricks >= sacTricksNeeded ? 0.55 : sacExpectedTricks >= sacTricksNeeded - 1 ? 0.25 : 0.08;
        const expectedSacNet = sacWinProb * sacLevel + (1 - sacWinProb) * expectedSacPenalty;

        // Cost of passing: letting opponents score oppExpectedGain (or lose the match = -10)
        const passEV = oppMatchWinThreat ? -10.0 : -oppExpectedGain;
        const netSwingOverPass = expectedSacNet - passEV;
        const requiredSwing = oppMatchWinThreat
          ? 0.5 / Math.max(0.5, sacrificeWillingness)
          : 2.0 / Math.max(0.5, sacrificeWillingness);

        if (netSwingOverPass >= requiredSwing) {
          return {
            bid: { seat, type: 'bid', level: sacLevel, contractType: 'Suit' },
            reason: `Sacrifice bid ${sacLevel} Suit to block opp ${oppLevel} ${highest.contractType} (${oppMatchWinThreat ? 'match-winning threat' : `+${oppExpectedGain} pt threat`}): est. net swing +${netSwingOverPass.toFixed(1)} pts`,
          };
        }
      }
    }
  }

  return { bid: { seat, type: 'pass' }, reason: `Passed: expected value below threshold` };
}

export function getSuperBotBid(
  gameState: GameState,
  seat: Seat,
  policyOverride?: BotPolicyData
): Bid {
  return getSuperBotBidWithReason(gameState, seat, policyOverride).bid;
}

// -------------------------------------------------------------
// Tournament Trump Selection (Guarantees Longest Suit as Trump)
// -------------------------------------------------------------

export function getSuperBotDeclaredSuit(
  hand: Card[],
  gameState?: GameState,
  declarerSeat?: Seat
): Suit {
  // In trick games, trump length is paramount: declarer MUST declare their longest suit!
  let bestSuit: Suit = 'S';
  let maxCount = -1;
  let bestHCP = -1;

  for (const suit of SUITS) {
    const cards = hand.filter((c) => c.suit === suit);
    const hcp = calculateHCP(cards);
    if (cards.length > maxCount || (cards.length === maxCount && hcp > bestHCP)) {
      maxCount = cards.length;
      bestHCP = hcp;
      bestSuit = suit;
    }
  }

  return bestSuit;
}
