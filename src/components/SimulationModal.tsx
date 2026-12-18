import React, { useState, useEffect, useRef } from 'react';
import type { BotPolicyData } from '../data/botPolicy.ts';
import {
  Brain,
  Zap,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  Shield,
  TrendingUp,
  Database,
  Sliders,
  RefreshCw,
  History,
  Clock,
  ExternalLink,
  MessageSquareText,
} from 'lucide-react';

interface DevNoteItem {
  id: string;
  roomId: string;
  roundNumber: number;
  scope: string;
  trickIndex?: number | null;
  isCurrentTrick?: boolean;
  selectedCardId?: string | null;
  selectedBidIndex?: number | null;
  targetSeat?: string | null;
  category: string;
  noteText: string;
  authorName?: string;
  policyVersion?: string;
  status: 'pending' | 'analyzed' | string;
  optimizerResponse?: string | null;
  analyzedAt?: string | null;
  timestamp: number;
}

interface PolicyHistoryItem {
  version: string;
  status: string;
  source: string;
  summaryText: string;
  changes: string[];
  metrics: {
    duplicateWinRate?: number;
    netPointsDiff?: number;
    boardsEvaluated?: number;
    liveHandsAnalyzed?: number;
    casualWinRate?: number;
  } | null;
  createdAt: string;
  promotedAt: string | null;
}

interface OptimizerRunInfo {
  id: number;
  runNumber: number;
  status: 'queued' | 'in_progress' | 'completed' | string;
  conclusion: 'success' | 'failure' | 'cancelled' | string | null;
  event: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

interface SimulationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SimulationModal: React.FC<SimulationModalProps> = ({ isOpen, onClose }) => {
  const [policy, setPolicy] = useState<BotPolicyData | null>(null);
  const [policyHistory, setPolicyHistory] = useState<PolicyHistoryItem[]>([]);
  const [devNotes, setDevNotes] = useState<DevNoteItem[]>([]);
  const [storageType, setStorageType] = useState<'postgres' | 'local_file'>('local_file');
  const [activeTab, setActiveTab] = useState<'history' | 'notes' | 'brain'>('history');
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isTriggeringOptimizer, setIsTriggeringOptimizer] = useState<boolean>(false);
  const [optimizerDryRun, setOptimizerDryRun] = useState<boolean>(false);
  const [optimizerStatus, setOptimizerStatus] = useState<{
    type: 'success' | 'error';
    message: string;
    actionsUrl?: string;
  } | null>(null);
  const [latestRun, setLatestRun] = useState<OptimizerRunInfo | null>(null);
  const [actionsUrl, setActionsUrl] = useState<string>('https://github.com/rafati/Whist/actions/workflows/bot-optimizer.yml');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const prevRunStatusRef = useRef<string | null>(null);
  const apiBase = (import.meta.env.VITE_API_URL as string) || '';

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4500);
  };

  const fetchPolicy = async () => {
    try {
      const res = await fetch(`${apiBase}/api/bot-brain`);
      if (res.ok) {
        const data = await res.json();
        setPolicy(data);
      }
    } catch (err) {
      console.warn('Failed to fetch bot policy:', err);
    }
  };

  const fetchPolicyHistory = async () => {
    try {
      const res = await fetch(`${apiBase}/api/bot-brain/history?limit=20`);
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.history)) {
          setPolicyHistory(data.history);
          if (data.storageType === 'postgres' || data.storageType === 'local_file') {
            setStorageType(data.storageType);
          }
        }
      }
    } catch (err) {
      console.warn('Failed to fetch bot policy history:', err);
    }
  };

  const fetchDevNotes = async () => {
    try {
      const res = await fetch(`${apiBase}/api/telemetry/dev-feedback?limit=50`);
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.notes)) {
          setDevNotes(data.notes);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch dev feedback notes:', err);
    }
  };

  const fetchOptimizerStatus = async (): Promise<OptimizerRunInfo | null> => {
    try {
      const res = await fetch(`${apiBase}/api/bot-brain/optimizer-status`);
      if (res.ok) {
        const data = await res.json();
        if (data.actionsUrl) setActionsUrl(data.actionsUrl);
        if (data.success) {
          const run: OptimizerRunInfo | null = data.run || null;
          const prevStatus = prevRunStatusRef.current;
          prevRunStatusRef.current = run?.status || null;
          setLatestRun(run);

          // Automatically refresh policy + history the moment an active run finishes
          if (
            (prevStatus === 'queued' || prevStatus === 'in_progress') &&
            run?.status === 'completed'
          ) {
            await Promise.all([fetchPolicy(), fetchPolicyHistory(), fetchDevNotes()]);
            showToast(
              run.conclusion === 'success'
                ? `Optimizer run #${run.runNumber} completed! Policy list refreshed.`
                : `Optimizer run #${run.runNumber} ended with status: ${run.conclusion || 'unknown'}.`
            );
          }
          return run;
        }
      }
    } catch (err) {
      console.warn('Failed to fetch optimizer status:', err);
    }
    return null;
  };

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([fetchPolicy(), fetchPolicyHistory(), fetchDevNotes(), fetchOptimizerStatus()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  // Load policy, history & latest GitHub Actions status when modal opens
  useEffect(() => {
    if (isOpen) {
      handleRefreshAll();
    }
  }, [isOpen]);

  // Auto-poll every 5 seconds while a GitHub Actions optimizer run is queued or running
  useEffect(() => {
    if (!isOpen) return;
    const isActiveRun = latestRun?.status === 'queued' || latestRun?.status === 'in_progress';
    if (!isActiveRun) return;

    const timer = setInterval(() => {
      fetchOptimizerStatus();
    }, 5000);
    return () => clearInterval(timer);
  }, [isOpen, latestRun?.status]);

  const handleTriggerCloudOptimizer = async () => {
    setIsTriggeringOptimizer(true);
    setOptimizerStatus(null);
    try {
      const res = await fetch(`${apiBase}/api/bot-brain/trigger-optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: optimizerDryRun, boards: 60 }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setOptimizerStatus({
          type: 'error',
          message: data.error || 'Failed to trigger GitHub Actions optimizer.',
          actionsUrl: data.actionsUrl,
        });
        return;
      }
      setOptimizerStatus({
        type: 'success',
        message: data.message,
        actionsUrl: data.actionsUrl,
      });
      showToast(data.message);

      // Give GitHub ~2.5s to register the queued run, then start live polling
      setTimeout(() => {
        fetchOptimizerStatus();
      }, 2500);
    } catch (err: any) {
      setOptimizerStatus({
        type: 'error',
        message: err?.message || 'Network error while triggering optimizer.',
      });
    } finally {
      setIsTriggeringOptimizer(false);
    }
  };

  const handleResetPolicy = async () => {
    if (!window.confirm('Are you sure you want to reset the local bot brain to factory baseline weights?')) {
      return;
    }
    setIsResetting(true);
    try {
      const res = await fetch(`${apiBase}/api/bot-brain/reset`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setPolicy(data);
        showToast('Bot Brain reset to tournament baseline parameters.');
      }
    } catch (err) {
      console.error('Failed to reset policy:', err);
    } finally {
      setIsResetting(false);
    }
  };

  if (!isOpen) return null;

  const isRunActive = latestRun?.status === 'queued' || latestRun?.status === 'in_progress';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-slate-950 border border-emerald-600/50 rounded-2xl sm:rounded-3xl max-w-2xl w-full shadow-2xl p-4 sm:p-6 text-slate-100 max-h-[92dvh] flex flex-col animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/20 border border-cyan-500/40 flex items-center justify-center shadow-inner">
              <Brain className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                <span>SuperBot Brain & Policy Manager</span>
              </h2>
              <p className="text-[11px] text-slate-400">
                Automated duplicate-deal optimization via GitHub Actions & Neon PostgreSQL
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            ✕
          </button>
        </div>

        {/* Active Policy Summary Pill */}
        {policy && (
          <div className="mt-3 bg-gradient-to-r from-slate-900 via-cyan-950/40 to-slate-900 border border-cyan-800/40 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2.5">
              <Database className="w-4 h-4 text-cyan-400 shrink-0" />
              <div>
                <span className="text-slate-300 font-medium">Active Policy: </span>
                <strong className="text-white font-mono">v{policy.version}</strong>
                <span className="text-slate-400 ml-1.5 text-[11px]">
                  ({storageType === 'postgres' ? 'Neon PostgreSQL + Git' : 'src/data/learnedPolicy.json'})
                </span>
                <span className="text-slate-400 block text-[11px]">
                  Accumulated: <strong className="text-cyan-300">{policy.totalSimulatedHands.toLocaleString()}</strong> hands •{' '}
                  <strong className="text-emerald-300">{policy.totalMatchesTrained}</strong> matches trained
                </span>
              </div>
            </div>
            <span className="text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-600/40 px-2 py-0.5 rounded-full font-mono">
              Live at Game Tables
            </span>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="flex items-center gap-2 pt-3 border-b border-slate-800 shrink-0 text-xs">
          <button
            onClick={() => setActiveTab('history')}
            className={`pb-2 px-3 font-semibold transition-colors border-b-2 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'history'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Policy History ({policyHistory.length})</span>
          </button>

          <button
            onClick={() => setActiveTab('notes')}
            className={`pb-2 px-3 font-semibold transition-colors border-b-2 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'notes'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquareText className="w-3.5 h-3.5" />
            <span>
              Dev Notes ({devNotes.filter((n) => n.status === 'pending').length} pending)
            </span>
          </button>

          <button
            onClick={() => setActiveTab('brain')}
            className={`pb-2 px-3 font-semibold transition-colors border-b-2 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'brain'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Learned Policy & Bidding</span>
          </button>
        </div>

        {/* Toast Alert Banner */}
        {toastMessage && (
          <div className="mt-3 bg-cyan-950/90 border border-cyan-500 text-cyan-200 text-xs px-3.5 py-2 rounded-xl flex items-center gap-2 animate-in slide-in-from-top-2 duration-200 shrink-0">
            <Sparkles className="w-4 h-4 text-cyan-300 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Modal Body */}
        <div className="space-y-4 py-3 overflow-y-auto pr-1 flex-1">
          {activeTab === 'history' && (
            <div className="space-y-3">
              {/* Cloud Optimizer Controls & Live Status */}
              <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-xs font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                      <History className="w-4 h-4" />
                      <span>Automated Policy Change Log</span>
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Runs daily at 03:00 UTC or on demand. Only promotes policies that beat the Champion on duplicate deals.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-300 bg-slate-800/80 border border-slate-700 px-2 py-1 rounded-lg cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={optimizerDryRun}
                        onChange={(e) => setOptimizerDryRun(e.target.checked)}
                        className="accent-cyan-500 cursor-pointer"
                      />
                      <span>Dry Run</span>
                    </label>
                    <button
                      onClick={handleTriggerCloudOptimizer}
                      disabled={isTriggeringOptimizer || isRunActive}
                      className="py-1 px-3 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
                    >
                      <Zap className={`w-3.5 h-3.5 ${isTriggeringOptimizer || isRunActive ? 'animate-pulse' : ''}`} />
                      <span>
                        {isTriggeringOptimizer
                          ? 'Starting...'
                          : isRunActive
                          ? 'Job Running...'
                          : 'Run Optimizer Now'}
                      </span>
                    </button>
                    <button
                      onClick={handleRefreshAll}
                      disabled={isRefreshing}
                      className="py-1 px-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>

                {/* Live GitHub Actions Job Status Pill */}
                {latestRun && (
                  <div
                    className={`mb-3 rounded-xl px-3 py-2.5 border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                      isRunActive
                        ? 'bg-cyan-950/50 border-cyan-600/60 text-cyan-200'
                        : latestRun.conclusion === 'success'
                        ? 'bg-emerald-950/35 border-emerald-700/50 text-emerald-200'
                        : 'bg-rose-950/40 border-rose-700/50 text-rose-200'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {isRunActive ? (
                        <div className="w-3.5 h-3.5 border-2 border-cyan-300/40 border-t-cyan-300 rounded-full animate-spin shrink-0" />
                      ) : latestRun.conclusion === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                      <div>
                        <span className="font-semibold">
                          Latest Job #{latestRun.runNumber}:{' '}
                          {latestRun.status === 'queued'
                            ? 'Queued on GitHub Actions...'
                            : latestRun.status === 'in_progress'
                            ? 'Running duplicate-deal benchmark...'
                            : latestRun.conclusion === 'success'
                            ? 'Completed'
                            : `Finished (${latestRun.conclusion || latestRun.status})`}
                        </span>
                        <span className="text-slate-400 ml-2 inline-flex items-center gap-1 font-mono text-[10px]">
                          <Clock className="w-3 h-3" />
                          {new Date(latestRun.updatedAt || latestRun.createdAt).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          {' • '}
                          {latestRun.event === 'workflow_dispatch' ? 'Manual' : 'Scheduled'}
                        </span>
                      </div>
                    </div>
                    <a
                      href={latestRun.htmlUrl || actionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 underline font-semibold text-cyan-300 hover:text-cyan-200 shrink-0"
                    >
                      <span>View Log</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}

                {optimizerStatus && (
                  <div
                    className={`mb-3 rounded-xl px-3 py-2.5 border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                      optimizerStatus.type === 'success'
                        ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-200'
                        : 'bg-amber-950/50 border-amber-700/60 text-amber-200'
                    }`}
                  >
                    <span>{optimizerStatus.message}</span>
                    {optimizerStatus.actionsUrl && (
                      <a
                        href={optimizerStatus.actionsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline font-semibold text-cyan-300 hover:text-cyan-200 shrink-0"
                      >
                        Open GitHub Actions ↗
                      </a>
                    )}
                  </div>
                )}

                {policyHistory.length === 0 ? (
                  <div className="text-xs text-slate-400 py-6 text-center bg-slate-950/60 border border-slate-800 rounded-xl">
                    No policy history entries recorded yet.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {policyHistory.map((item) => {
                      const isActive = item.status === 'active';
                      const dateStr = item.promotedAt || item.createdAt;
                      const formattedDate = dateStr
                        ? new Date(dateStr).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '—';

                      return (
                        <div
                          key={item.version}
                          className={`rounded-xl p-3.5 border text-xs ${
                            isActive
                              ? 'bg-emerald-950/20 border-emerald-700/50'
                              : 'bg-slate-950 border-slate-800'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                            <div className="flex items-center gap-2">
                              <strong className="text-white font-mono text-xs">v{item.version}</strong>
                              <span
                                className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase tracking-wide ${
                                  isActive
                                    ? 'bg-emerald-900/70 text-emerald-300 border border-emerald-600/50'
                                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                                }`}
                              >
                                {isActive ? 'Live' : item.status}
                              </span>
                              <span className="text-[10px] bg-slate-800/90 text-cyan-300 px-2 py-0.5 rounded-full">
                                {item.source === 'auto_optimizer'
                                  ? 'Auto Optimizer'
                                  : item.source === 'seed'
                                  ? 'Baseline Seed'
                                  : item.source}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-400 font-mono">{formattedDate}</span>
                          </div>

                          <p className="text-slate-200 text-[11px] font-medium leading-relaxed mb-2">
                            {item.summaryText}
                          </p>

                          {item.metrics && (
                            <div className="flex flex-wrap items-center gap-1.5 mb-2 text-[10px] font-mono">
                              {typeof item.metrics.duplicateWinRate === 'number' && (
                                <span className="bg-cyan-950/80 border border-cyan-800/60 text-cyan-300 px-2 py-0.5 rounded">
                                  Dup Win: {item.metrics.duplicateWinRate.toFixed(1)}%
                                </span>
                              )}
                              {typeof item.metrics.netPointsDiff === 'number' && (
                                <span className="bg-emerald-950/80 border border-emerald-800/60 text-emerald-300 px-2 py-0.5 rounded">
                                  Net Pts: {item.metrics.netPointsDiff >= 0 ? '+' : ''}
                                  {item.metrics.netPointsDiff}
                                </span>
                              )}
                              {typeof item.metrics.boardsEvaluated === 'number' && (
                                <span className="bg-slate-900 border border-slate-700 text-slate-300 px-2 py-0.5 rounded">
                                  Boards: {item.metrics.boardsEvaluated}
                                </span>
                              )}
                              {typeof item.metrics.liveHandsAnalyzed === 'number' && (
                                <span className="bg-slate-900 border border-slate-700 text-slate-300 px-2 py-0.5 rounded">
                                  Live Hands: {item.metrics.liveHandsAnalyzed}
                                </span>
                              )}
                            </div>
                          )}

                          {item.changes && item.changes.length > 0 && (
                            <ul className="space-y-1 text-[11px] text-slate-300 list-disc list-inside bg-slate-900/60 rounded-lg p-2.5 border border-slate-800/80">
                              {item.changes.map((line, idx) => (
                                <li key={idx} className="leading-relaxed">
                                  {line}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'notes' && (
            <div className="space-y-3">
              <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="text-xs font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                      <MessageSquareText className="w-4 h-4" />
                      <span>Human Dev Feedback Notes</span>
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Pending notes are prioritized in the next optimizer run and analyzed by Gemini AI (when GEMINI_API_KEY is set).
                    </p>
                  </div>
                  <button
                    onClick={handleRefreshAll}
                    disabled={isRefreshing}
                    className="py-1 px-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {devNotes.length === 0 ? (
                  <div className="text-xs text-slate-400 py-6 text-center bg-slate-950/60 border border-slate-800 rounded-xl">
                    No written dev feedback notes yet. Use the <strong>📝 Dev Note</strong> button during play or on the Round Summary / Game Over screens.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {devNotes.map((note) => {
                      const isPending = note.status === 'pending';
                      const targetDesc =
                        note.scope === 'trick'
                          ? `${note.isCurrentTrick ? 'Live Trick' : note.trickIndex != null ? `Trick #${note.trickIndex + 1}` : 'Trick'}${
                              note.selectedCardId ? ` • ${note.selectedCardId}` : ''
                            }`
                          : note.scope === 'bidding'
                          ? `Bidding${note.selectedBidIndex != null ? ` • Bid #${note.selectedBidIndex + 1}` : ''}`
                          : note.scope === 'game'
                          ? 'Whole Game'
                          : 'Whole Round';

                      return (
                        <div
                          key={note.id}
                          className={`rounded-xl p-3.5 border text-xs ${
                            isPending
                              ? 'bg-amber-950/15 border-amber-700/50'
                              : 'bg-slate-950 border-slate-800'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase ${
                                  isPending
                                    ? 'bg-amber-900/70 text-amber-200 border border-amber-600/50'
                                    : 'bg-emerald-900/60 text-emerald-300 border border-emerald-700/50'
                                }`}
                              >
                                {isPending ? 'Pending Next Run' : 'Analyzed'}
                              </span>
                              <span className="text-[10px] bg-slate-800 text-cyan-300 px-2 py-0.5 rounded-full font-mono">
                                R{note.roundNumber} • {targetDesc}
                              </span>
                              <span className="text-[10px] bg-slate-800/90 text-amber-300 px-2 py-0.5 rounded-full">
                                {note.category.replace('_', ' ')}
                              </span>
                              {note.targetSeat && (
                                <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full">
                                  Seat: {note.targetSeat}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-slate-400 font-mono">
                              {new Date(note.timestamp).toLocaleString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>

                          <p dir="auto" className="text-slate-100 text-xs leading-relaxed mb-2">
                            “{note.noteText}”
                          </p>

                          {note.optimizerResponse && (
                            <div className="bg-cyan-950/35 border border-cyan-800/50 rounded-lg p-2.5 text-[11px] text-cyan-100 leading-relaxed">
                              <strong className="text-cyan-300 block mb-0.5">
                                Optimizer / AI Response:
                              </strong>
                              <span>{note.optimizerResponse}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'brain' && policy && (
            <div className="space-y-4">
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <Sliders className="w-4 h-4 text-cyan-400" />
                      <span>Calibrated Bidding Thresholds Matrix</span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Trained on {policy.totalSimulatedHands.toLocaleString()} hands. Active thresholds used by SuperBot at live tables.
                    </p>
                  </div>
                  <button
                    onClick={handleResetPolicy}
                    disabled={isResetting}
                    className="text-[11px] text-rose-400 hover:text-rose-300 border border-rose-900/50 hover:border-rose-700 bg-rose-950/40 px-2.5 py-1 rounded-lg transition-colors cursor-pointer flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset to Baseline</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  {Object.entries(policy.biddingMatrix).map(([key, val]) => (
                    <div key={key} className="bg-slate-950 border border-slate-800/80 rounded-xl p-3 flex flex-col justify-between">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-bold text-amber-300 font-mono text-sm">
                          Bid {val.level} {val.contractType}
                        </span>
                        <span className="text-[10px] bg-emerald-950 border border-emerald-700/50 text-emerald-300 px-1.5 py-0.5 rounded font-mono">
                          {Math.round(val.empiricalWinRate * 100)}% Win Rate
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 space-y-0.5">
                        <div>Required HCP: <strong className="text-white">{val.minHCP} pts</strong></div>
                        <div>Required Suit Length: <strong className="text-white">{val.minSuitLength}+ cards</strong></div>
                        <div>Sample Size: <strong className="text-slate-300 font-mono">{val.sampleSize} deals</strong></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Partnership Fit Parameters */}
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 text-xs">
                <h4 className="font-bold text-white mb-2 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-cyan-400" />
                  <span>Partnership Fit & Distribution Points (DOP)</span>
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">8-Trump Fit Bonus</span>
                    <strong className="text-cyan-300 font-mono text-sm">+{policy.partnershipCoefficients?.fitBonus8Trumps ?? 1.5} EV</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">9+ Trump Fit Bonus</span>
                    <strong className="text-cyan-300 font-mono text-sm">+{policy.partnershipCoefficients?.fitBonus9PlusTrumps ?? 2.8} EV</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Void Point Value</span>
                    <strong className="text-emerald-300 font-mono text-sm">+{policy.partnershipCoefficients?.voidBonus ?? 3.0} pts</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Singleton Point Value</span>
                    <strong className="text-emerald-300 font-mono text-sm">+{policy.partnershipCoefficients?.singletonBonus ?? 2.0} pts</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Doubleton Point Value</span>
                    <strong className="text-emerald-300 font-mono text-sm">+{policy.partnershipCoefficients?.doubletonBonus ?? 1.0} pts</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Partner Raise Min HCP</span>
                    <strong className="text-amber-300 font-mono text-sm">{policy.partnershipCoefficients?.supportRaiseMinHCP ?? 7.5} HCP</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Bidding Aggression</span>
                    <strong className="text-cyan-300 font-mono text-sm">{policy.partnershipCoefficients?.biddingAggression ?? 1.15}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Sacrifice Willingness</span>
                    <strong className="text-amber-300 font-mono text-sm">{policy.partnershipCoefficients?.sacrificeWillingness ?? 1.0}x</strong>
                  </div>
                </div>
              </div>

              {/* Tactical & Defensive Card-Play Techniques (Live-Tunable) */}
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 text-xs">
                <h4 className="font-bold text-white mb-2 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-400" />
                  <span>Live Card-Play Techniques (Tactical Parameters)</span>
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Honor Discard Protection</span>
                    <strong className="text-amber-300 font-mono text-sm">{policy.tacticalParameters?.honorDiscardProtection ?? 2.0}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Trump Extraction Power</span>
                    <strong className="text-emerald-300 font-mono text-sm">{policy.tacticalParameters?.declarerTrumpDrawPower ?? 1.8}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Unsupported Lead Penalty</span>
                    <strong className="text-amber-300 font-mono text-sm">{policy.tacticalParameters?.unsupportedLeadPenalty ?? 1.6}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Partner Void Ruffing</span>
                    <strong className="text-cyan-300 font-mono text-sm">{policy.tacticalParameters?.partnerVoidLeadPriority ?? 2.2}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">Finesse Aggression</span>
                    <strong className="text-cyan-300 font-mono text-sm">{policy.tacticalParameters?.finesseAggression ?? 1.4}x</strong>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-slate-400 block mb-0.5">3rd High / 2nd Low</span>
                    <strong className="text-emerald-300 font-mono text-sm">
                      {policy.tacticalParameters?.thirdHandHighMultiplier ?? 1.3}x / {policy.tacticalParameters?.secondHandLowMultiplier ?? 1.2}x
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400 shrink-0">
          <div className="flex items-center gap-2 text-emerald-400 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>Active Neon policy auto-reloads at all live game tables</span>
          </div>
          <button
            onClick={onClose}
            className="py-1.5 px-4 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
