import React, { useState, useEffect } from 'react';
import { Card, GameState, PlayedCard, Seat } from '../types.ts';
import { SEATS, SUIT_SYMBOLS } from '../logic/gameLogic.ts';
import type { DevFeedbackCategory, DevFeedbackScope } from '../services/telemetryDb.ts';
import {
  MessageSquarePlus,
  Send,
  CheckCircle2,
  Crown,
  Layers,
  Gavel,
  Flag,
  Trophy,
  AlertCircle,
} from 'lucide-react';

interface DevFeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomId: string;
  gameState: GameState;
  authorName?: string;
  initialScope?: DevFeedbackScope;
}

const CATEGORIES: Array<{ id: DevFeedbackCategory; label: string }> = [
  { id: 'overbid', label: 'Overbid' },
  { id: 'underbid', label: 'Underbid' },
  { id: 'bad_lead', label: 'Bad Lead' },
  { id: 'bad_trump', label: 'Bad Trump Play' },
  { id: 'bad_discard', label: 'Bad Discard' },
  { id: 'missed_finesse', label: 'Missed Finesse' },
  { id: 'great_play', label: 'Great Play' },
  { id: 'other', label: 'Other' },
];

function isRedSuit(suit: Card['suit']): boolean {
  return suit === 'H' || suit === 'D';
}

export const DevFeedbackModal: React.FC<DevFeedbackModalProps> = ({
  isOpen,
  onClose,
  roomId,
  gameState,
  authorName = 'Dev',
  initialScope,
}) => {
  const hasCurrentTrick = (gameState.currentTrick?.length || 0) > 0;
  const completedTricks = gameState.tricksHistory || [];
  const bids = gameState.bids || [];

  const getDefaultScope = (): DevFeedbackScope => {
    if (initialScope) return initialScope;
    if (gameState.phase === 'bidding') return 'bidding';
    if (hasCurrentTrick || completedTricks.length > 0) return 'trick';
    if (gameState.phase === 'game_over') return 'game';
    return 'round';
  };

  const [scope, setScope] = useState<DevFeedbackScope>(getDefaultScope);
  const [isCurrentTrickSelected, setIsCurrentTrickSelected] = useState<boolean>(hasCurrentTrick);
  const [selectedTrickIndex, setSelectedTrickIndex] = useState<number | null>(
    hasCurrentTrick ? null : completedTricks.length > 0 ? completedTricks.length - 1 : null
  );
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedBidIndex, setSelectedBidIndex] = useState<number | null>(
    bids.length > 0 ? bids.length - 1 : null
  );
  const [targetSeat, setTargetSeat] = useState<Seat | ''>('');
  const [category, setCategory] = useState<DevFeedbackCategory>('other');
  const [noteText, setNoteText] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitState, setSubmitState] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const apiBase = (import.meta.env.VITE_API_URL as string) || '';

  useEffect(() => {
    if (isOpen) {
      const nextScope = getDefaultScope();
      setScope(nextScope);
      setIsCurrentTrickSelected(hasCurrentTrick);
      setSelectedTrickIndex(
        hasCurrentTrick ? null : completedTricks.length > 0 ? completedTricks.length - 1 : null
      );
      setSelectedCardId(null);
      setSelectedBidIndex(bids.length > 0 ? bids.length - 1 : null);
      setTargetSeat('');
      setSubmitState(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSelectTrickCard = (
    trickIdx: number | null,
    isCurrent: boolean,
    played: PlayedCard
  ) => {
    setIsCurrentTrickSelected(isCurrent);
    setSelectedTrickIndex(trickIdx);
    setSelectedCardId(played.card.id);
    setTargetSeat(played.seat);
  };

  const handleSelectWholeTrick = (trickIdx: number | null, isCurrent: boolean) => {
    setIsCurrentTrickSelected(isCurrent);
    setSelectedTrickIndex(trickIdx);
    setSelectedCardId(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = noteText.trim();
    if (!trimmed) {
      setSubmitState({ type: 'error', message: 'Please write a short feedback note before submitting.' });
      return;
    }

    setIsSubmitting(true);
    setSubmitState(null);
    try {
      const res = await fetch(`${apiBase}/api/telemetry/dev-feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId,
          roundNumber: gameState.roundNumber,
          scope,
          trickIndex: scope === 'trick' ? selectedTrickIndex : null,
          isCurrentTrick: scope === 'trick' ? isCurrentTrickSelected : false,
          selectedCardId: scope === 'trick' ? selectedCardId : null,
          selectedBidIndex: scope === 'bidding' ? selectedBidIndex : null,
          targetSeat: targetSeat || null,
          category,
          noteText: trimmed,
          authorName,
          snapshot: {
            dealer: gameState.dealer,
            declarer: gameState.declarer,
            trumpSuit: gameState.trumpSuit,
            contractLevel: gameState.winningBid?.level,
            contractType: gameState.winningBid?.contractType,
            auctionHistory: gameState.bids || [],
            tricksHistory: gameState.tricksHistory || [],
            currentTrick: gameState.currentTrick || [],
            matchScores: gameState.matchScores,
            teamTricksWon: gameState.teamTricksWon,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSubmitState({ type: 'error', message: data.error || 'Failed to save feedback note.' });
        return;
      }
      setNoteText('');
      setSubmitState({
        type: 'success',
        message: 'Saved! This note & hand snapshot will be reviewed on the next optimizer run.',
      });
    } catch (err: any) {
      setSubmitState({ type: 'error', message: err?.message || 'Network error saving note.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const contractBadge = gameState.winningBid
    ? `${gameState.winningBid.level} ${gameState.winningBid.contractType}${
        gameState.trumpSuit && gameState.trumpSuit !== 'NT'
          ? ` (${SUIT_SYMBOLS[gameState.trumpSuit]})`
          : gameState.trumpSuit === 'NT'
          ? ' (NT)'
          : ''
      }`
    : 'Bidding';

  return (
    <div className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-slate-950 border border-cyan-500/50 rounded-2xl sm:rounded-3xl max-w-2xl w-full shadow-2xl p-4 sm:p-5 text-slate-100 max-h-[92dvh] flex flex-col animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center">
              <MessageSquarePlus className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                <span>Dev Bot Feedback Note</span>
                <span className="text-[10px] font-mono bg-slate-800 border border-slate-700 text-amber-300 px-2 py-0.5 rounded-full">
                  R{gameState.roundNumber} • {contractBadge}
                </span>
              </h2>
              <p className="text-[11px] text-slate-400">
                Select the exact move, bid, round, or game — considered by the next cloud optimizer run.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close dev feedback modal"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto py-3 pr-1 space-y-3.5">
          {/* Scope Selector */}
          <div>
            <label className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block mb-1.5">
              1. What does this feedback apply to?
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-xs">
              {(
                [
                  { id: 'trick', label: 'Trick / Move', icon: Layers },
                  { id: 'bidding', label: 'Bidding', icon: Gavel },
                  { id: 'round', label: 'Whole Round', icon: Flag },
                  { id: 'game', label: 'Whole Game', icon: Trophy },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setScope(id)}
                  className={`py-2 px-2.5 rounded-xl border font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    scope === id
                      ? 'bg-cyan-600/25 border-cyan-400 text-cyan-200 shadow-sm'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Visual Trick / Move Picker */}
          {scope === 'trick' && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-cyan-300">
                  Click a trick row or a specific played card:
                </span>
                <span className="text-slate-400 font-mono text-[10px]">
                  {isCurrentTrickSelected
                    ? `Current Trick${selectedCardId ? ` • ${selectedCardId}` : ''}`
                    : selectedTrickIndex !== null
                    ? `Trick #${selectedTrickIndex + 1}${selectedCardId ? ` • ${selectedCardId}` : ''}`
                    : 'None selected'}
                </span>
              </div>

              {!hasCurrentTrick && completedTricks.length === 0 ? (
                <div className="text-xs text-slate-400 py-4 text-center bg-slate-950/60 rounded-xl border border-slate-800">
                  No tricks have been played in this round yet. Switch to <strong>Bidding</strong> or{' '}
                  <strong>Whole Round</strong>.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {/* Current Trick in Progress */}
                  {hasCurrentTrick && (
                    <div
                      onClick={() => handleSelectWholeTrick(null, true)}
                      className={`rounded-xl p-2 border cursor-pointer transition-colors ${
                        isCurrentTrickSelected
                          ? 'bg-cyan-950/40 border-cyan-500/70'
                          : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1.5 text-[10px]">
                        <span className="font-bold text-amber-300 uppercase tracking-wider">
                          Current Trick (Live • #{completedTricks.length + 1})
                        </span>
                        <span className="text-slate-400">Click card to target seat</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {gameState.currentTrick.map((p) => {
                          const selected = isCurrentTrickSelected && selectedCardId === p.card.id;
                          return (
                            <button
                              key={`${p.seat}-${p.card.id}`}
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleSelectTrickCard(null, true, p);
                              }}
                              className={`px-2 py-1 rounded-lg border text-xs font-mono font-bold flex items-center gap-1.5 cursor-pointer transition-all ${
                                selected
                                  ? 'bg-cyan-500/25 border-cyan-300 ring-1 ring-cyan-300 text-white'
                                  : 'bg-slate-900 border-slate-700 hover:border-slate-500 text-slate-200'
                              }`}
                            >
                              <span className="text-[10px] text-slate-400">{p.seat[0]}</span>
                              <span className={isRedSuit(p.card.suit) ? 'text-rose-400' : 'text-white'}>
                                {p.card.rank}
                                {SUIT_SYMBOLS[p.card.suit]}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Completed Tricks (#1 .. #13, newest first for quick access) */}
                  {[...completedTricks].reverse().map((trick, revIdx) => {
                    const origIdx = completedTricks.length - 1 - revIdx;
                    const isSelectedRow = !isCurrentTrickSelected && selectedTrickIndex === origIdx;
                    return (
                      <div
                        key={origIdx}
                        onClick={() => handleSelectWholeTrick(origIdx, false)}
                        className={`rounded-xl p-2 border cursor-pointer transition-colors ${
                          isSelectedRow
                            ? 'bg-cyan-950/35 border-cyan-500/70'
                            : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1.5 text-[10px]">
                          <span className="font-bold text-slate-300 font-mono">
                            Trick #{origIdx + 1}
                          </span>
                          <span className="text-emerald-400 flex items-center gap-1">
                            <Crown className="w-3 h-3 text-amber-400" />
                            Won by {trick.winner}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {trick.cards.map((p) => {
                            const selected = isSelectedRow && selectedCardId === p.card.id;
                            const isWinnerCard = p.seat === trick.winner;
                            return (
                              <button
                                key={`${origIdx}-${p.seat}-${p.card.id}`}
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleSelectTrickCard(origIdx, false, p);
                                }}
                                className={`px-2 py-1 rounded-lg border text-xs font-mono font-bold flex items-center gap-1.5 cursor-pointer transition-all ${
                                  selected
                                    ? 'bg-cyan-500/25 border-cyan-300 ring-1 ring-cyan-300 text-white'
                                    : isWinnerCard
                                    ? 'bg-emerald-950/50 border-emerald-700/60 hover:border-emerald-500 text-slate-100'
                                    : 'bg-slate-900 border-slate-700 hover:border-slate-500 text-slate-200'
                                }`}
                              >
                                <span className="text-[10px] text-slate-400">{p.seat[0]}</span>
                                <span className={isRedSuit(p.card.suit) ? 'text-rose-400' : 'text-white'}>
                                  {p.card.rank}
                                  {SUIT_SYMBOLS[p.card.suit]}
                                </span>
                                {isWinnerCard && <Crown className="w-2.5 h-2.5 text-amber-400" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Visual Bidding Picker */}
          {scope === 'bidding' && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-cyan-300">
                  Auction History (Dealer: {gameState.dealer}) — click a specific bid:
                </span>
                <span className="text-slate-400 font-mono text-[10px]">
                  {selectedBidIndex !== null ? `Bid #${selectedBidIndex + 1}` : 'Whole Auction'}
                </span>
              </div>
              {bids.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center">No bids recorded yet.</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {bids.map((b, idx) => {
                    const selected = selectedBidIndex === idx;
                    const label =
                      b.type === 'pass'
                        ? 'Pass'
                        : `${b.level} ${b.contractType}${b.isDealerPrivilegeMatch ? ' (Match)' : ''}`;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setSelectedBidIndex(idx);
                          setTargetSeat(b.seat);
                        }}
                        className={`px-2.5 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 cursor-pointer transition-all ${
                          selected
                            ? 'bg-cyan-500/25 border-cyan-300 ring-1 ring-cyan-300 text-white'
                            : 'bg-slate-950 border-slate-800 hover:border-slate-600 text-slate-200'
                        }`}
                      >
                        <span className="text-[10px] font-mono text-slate-400">#{idx + 1}</span>
                        <span className="font-semibold text-amber-300">{b.seat}:</span>
                        <span className="font-mono font-bold">{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Category + Target Seat */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block mb-1.5">
                2. Feedback Category
              </label>
              <div className="flex flex-wrap gap-1.5">
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(c.id)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors ${
                      category === c.id
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block mb-1.5">
                Target Bot Seat
              </label>
              <select
                value={targetSeat}
                onChange={(e) => setTargetSeat((e.target.value as Seat) || '')}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-400 cursor-pointer"
              >
                <option value="">Any / Whole Table</option>
                {SEATS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Written Note */}
          <div>
            <label className="text-[10px] uppercase tracking-wider font-bold text-slate-400 block mb-1.5">
              3. Your Written Feedback (English or Arabic)
            </label>
            <textarea
              rows={3}
              dir="auto"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="e.g. North overbid 2 Suit with only 12 HCP and no fit, or East should have led spades instead of drawing partner's trump..."
              className="w-full bg-slate-900 border border-slate-700 focus:border-cyan-400 rounded-xl p-3 text-xs text-white placeholder-slate-500 focus:outline-none resize-none leading-relaxed"
            />
          </div>

          {submitState && (
            <div
              className={`rounded-xl px-3 py-2 border text-xs flex items-center gap-2 ${
                submitState.type === 'success'
                  ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-200'
                  : 'bg-rose-950/60 border-rose-600/60 text-rose-200'
              }`}
            >
              {submitState.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span>{submitState.message}</span>
            </div>
          )}

          {/* Footer Submit Row */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="py-2 px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="py-2 px-4 bg-gradient-to-r from-cyan-600 to-emerald-600 hover:from-cyan-500 hover:to-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all shadow-md"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Saving...' : 'Save Feedback for Optimizer'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
