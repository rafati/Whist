/**
 * Flight Recorder & RLHF Telemetry Service
 * 
 * Supports:
 * - PostgreSQL via DATABASE_URL (for production on Render.com)
 * - Automatic table creation on boot
 * - Asynchronous, non-blocking writes (ZERO impact on real-time bot play or game performance)
 * - Local JSONL fallback when running in development without DATABASE_URL
 */

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { Card, ContractType, PlayedCard, Seat, ThrowableObjectType, TrickResult, TrumpSuit } from '../types.ts';
import type { BotPolicyData } from '../data/botPolicy.ts';

export interface BotPolicyHistoryEntry {
  version: string;
  status: 'active' | 'candidate' | 'archived' | string;
  source: string;
  summaryText: string;
  changes: string[];
  metrics: Record<string, any> | null;
  createdAt: string;
  promotedAt: string | null;
}

export type DevFeedbackScope = 'trick' | 'bidding' | 'round' | 'game';
export type DevFeedbackCategory =
  | 'overbid'
  | 'underbid'
  | 'bad_lead'
  | 'bad_trump'
  | 'bad_discard'
  | 'missed_finesse'
  | 'great_play'
  | 'other';

export interface DevFeedbackNoteRecord {
  id: string;
  roomId: string;
  roundNumber: number;
  scope: DevFeedbackScope;
  trickIndex?: number | null;
  isCurrentTrick?: boolean;
  selectedCardId?: string | null;
  selectedBidIndex?: number | null;
  targetSeat?: Seat | null;
  category: DevFeedbackCategory;
  noteText: string;
  authorName?: string;
  policyVersion?: string;
  snapshot: {
    dealer?: Seat;
    declarer?: Seat | null;
    trumpSuit?: TrumpSuit | null;
    contractLevel?: number;
    contractType?: ContractType;
    initialHands?: Record<Seat, Card[]>;
    auctionHistory?: any[];
    tricksHistory?: any[];
    currentTrick?: PlayedCard[];
    matchScores?: { TeamA: number; TeamB: number };
    teamTricksWon?: { TeamA: number; TeamB: number };
  };
  status: 'pending' | 'analyzed';
  optimizerResponse?: string | null;
  analyzedAt?: string | null;
  timestamp: number;
}

export interface PlayerSeatInfo {
  isBot: boolean;
  name: string;
  engine?: string;
}

export interface MatchReplayRecord {
  id: string;
  roomId: string;
  roundNumber: number;
  dealer: Seat;
  declarer: Seat | null;
  trumpSuit: TrumpSuit | null;
  contractLevel?: number;
  contractType?: ContractType;
  winningTeam: 'TeamA' | 'TeamB' | null;
  tricksWonTeamA: number;
  tricksWonTeamB: number;
  matchScoreTeamA: number;
  matchScoreTeamB: number;
  players?: Record<Seat, PlayerSeatInfo>;
  initialHands: Record<Seat, Card[]>;
  auctionHistory?: any[];
  tricksHistory: any[];
  policyVersion?: string;
  timestamp: number;
}

export interface BotFeedbackRecord {
  id: string;
  roomId: string;
  matchId?: string;
  timestamp: number;
  fromSeat: Seat;
  toSeat: Seat;
  fromIsBot?: boolean;
  fromPlayerName?: string;
  isPartner: boolean;
  objectType: ThrowableObjectType;
  sentiment: 'bad_move' | 'good_move' | 'neutral'; // 'shoe' = bad_move, 'medal' = good_move, 'beer' = neutral
  botEngine: 'casual' | 'super' | string;
  policyVersion?: string;
  actionType: 'play_card' | 'bid' | 'declare_trump' | 'unknown';
  actionDetails: {
    lastReasoning?: {
      seat: Seat;
      action: string;
      cardId?: string;
      bidText?: string;
      reason: string;
      timestamp: number;
    };
    botHandRemaining?: Card[];
    currentTrick?: PlayedCard[];
    lastCompletedTrick?: TrickResult;
    contract?: {
      declarer: Seat | null;
      trumpSuit: TrumpSuit | null;
      level?: number;
      contractType?: ContractType;
    };
  };
}

let pool: pg.Pool | null = null;
let isInitialized = false;

export function getTelemetryPool(): pg.Pool | null {
  return pool;
}

/**
 * Initializes the database connection and tables.
 * Safe to call multiple times.
 */
export async function initTelemetryDatabase(): Promise<boolean> {
  const dbUrl = process.env.DATABASE_URL;

  if (dbUrl) {
    try {
      if (!pool) {
        const isLocalhost = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
        pool = new pg.Pool({
          connectionString: dbUrl,
          ssl: isLocalhost ? false : { rejectUnauthorized: false },
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
        });
      }

      // Automatically migrate / create tables
      await pool.query(`
        CREATE TABLE IF NOT EXISTS match_replays (
          id VARCHAR(64) PRIMARY KEY,
          room_id VARCHAR(64) NOT NULL,
          round_number INT DEFAULT 1,
          dealer VARCHAR(16) NOT NULL,
          declarer VARCHAR(16),
          trump_suit VARCHAR(8),
          contract_level INT,
          contract_type VARCHAR(16),
          winning_team VARCHAR(16),
          tricks_won_team_a INT,
          tricks_won_team_b INT,
          match_score_team_a INT,
          match_score_team_b INT,
          initial_hands JSONB NOT NULL,
          auction_history JSONB NOT NULL,
          tricks_history JSONB NOT NULL,
          timestamp BIGINT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS bot_feedback (
          id VARCHAR(64) PRIMARY KEY,
          room_id VARCHAR(64) NOT NULL,
          match_id VARCHAR(64),
          timestamp BIGINT NOT NULL,
          from_seat VARCHAR(16) NOT NULL,
          to_seat VARCHAR(16) NOT NULL,
          is_partner BOOLEAN NOT NULL,
          object_type VARCHAR(16) NOT NULL,
          sentiment VARCHAR(16) NOT NULL,
          bot_engine VARCHAR(32) NOT NULL,
          action_type VARCHAR(16) NOT NULL,
          action_details JSONB NOT NULL,
          from_is_bot BOOLEAN DEFAULT FALSE,
          from_player_name VARCHAR(64),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_bot_feedback_sentiment ON bot_feedback(sentiment);
        CREATE INDEX IF NOT EXISTS idx_bot_feedback_to_seat ON bot_feedback(to_seat);
        CREATE INDEX IF NOT EXISTS idx_bot_feedback_partner ON bot_feedback(is_partner);
        CREATE INDEX IF NOT EXISTS idx_match_replays_room ON match_replays(room_id);

        -- Safe column migrations if tables already exist
        ALTER TABLE match_replays ADD COLUMN IF NOT EXISTS players JSONB;
        ALTER TABLE match_replays ADD COLUMN IF NOT EXISTS policy_version VARCHAR(32);
        ALTER TABLE bot_feedback ADD COLUMN IF NOT EXISTS from_is_bot BOOLEAN DEFAULT FALSE;
        ALTER TABLE bot_feedback ADD COLUMN IF NOT EXISTS from_player_name VARCHAR(64);
        ALTER TABLE bot_feedback ADD COLUMN IF NOT EXISTS policy_version VARCHAR(32);

        CREATE TABLE IF NOT EXISTS bot_policies (
          version VARCHAR(32) PRIMARY KEY,
          status VARCHAR(16) NOT NULL DEFAULT 'candidate',
          policy_json JSONB NOT NULL,
          metrics_json JSONB,
          summary_text TEXT,
          changes_json JSONB,
          source VARCHAR(32) DEFAULT 'seed',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          promoted_at TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_bot_policies_status ON bot_policies(status);
        CREATE INDEX IF NOT EXISTS idx_match_replays_timestamp ON match_replays(timestamp);
        CREATE INDEX IF NOT EXISTS idx_bot_feedback_timestamp ON bot_feedback(timestamp);

        CREATE TABLE IF NOT EXISTS dev_feedback_notes (
          id VARCHAR(64) PRIMARY KEY,
          room_id VARCHAR(64) NOT NULL,
          round_number INT DEFAULT 1,
          scope VARCHAR(16) NOT NULL,
          trick_index INT,
          is_current_trick BOOLEAN DEFAULT FALSE,
          selected_card_id VARCHAR(16),
          selected_bid_index INT,
          target_seat VARCHAR(16),
          category VARCHAR(32) NOT NULL,
          note_text TEXT NOT NULL,
          author_name VARCHAR(64),
          policy_version VARCHAR(32),
          snapshot_json JSONB NOT NULL,
          status VARCHAR(16) NOT NULL DEFAULT 'pending',
          optimizer_response TEXT,
          analyzed_at TIMESTAMP,
          timestamp BIGINT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_dev_feedback_status ON dev_feedback_notes(status);
        CREATE INDEX IF NOT EXISTS idx_dev_feedback_timestamp ON dev_feedback_notes(timestamp);
      `);

      isInitialized = true;
      console.log('✅ [TelemetryDB] Connected to PostgreSQL and tables verified.');
      return true;
    } catch (err) {
      console.warn('⚠️ [TelemetryDB] Could not connect to PostgreSQL. Falling back to local file storage.', err);
      pool = null;
    }
  }

  // Fallback to local files
  const dataDir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch {
      // Ignore if dir exists or read-only
    }
  }
  isInitialized = true;
  console.log('📁 [TelemetryDB] Local file storage mode enabled (./data).');
  return false;
}

/**
 * Asynchronously saves a completed round replay.
 * Completely non-blocking and fire-and-forget.
 */
export async function saveMatchReplay(replay: MatchReplayRecord): Promise<void> {
  try {
    if (pool) {
      await pool.query(
        `INSERT INTO match_replays (
          id, room_id, round_number, dealer, declarer, trump_suit, contract_level, contract_type,
          winning_team, tricks_won_team_a, tricks_won_team_b, match_score_team_a, match_score_team_b,
          initial_hands, auction_history, tricks_history, players, policy_version, timestamp
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        ON CONFLICT (id) DO NOTHING`,
        [
          replay.id,
          replay.roomId,
          replay.roundNumber,
          replay.dealer,
          replay.declarer,
          replay.trumpSuit,
          replay.contractLevel,
          replay.contractType,
          replay.winningTeam,
          replay.tricksWonTeamA,
          replay.tricksWonTeamB,
          replay.matchScoreTeamA,
          replay.matchScoreTeamB,
          JSON.stringify(replay.initialHands),
          JSON.stringify(replay.auctionHistory),
          JSON.stringify(replay.tricksHistory),
          JSON.stringify(replay.players || {}),
          replay.policyVersion || null,
          replay.timestamp,
        ]
      );
    } else {
      const dataDir = path.resolve(process.cwd(), 'data');
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(
        path.join(dataDir, 'telemetry_replays.jsonl'),
        JSON.stringify(replay) + '\n',
        'utf8'
      );
    }
  } catch (err) {
    console.error('[TelemetryDB] Error saving match replay:', err);
  }
}

/**
 * Asynchronously saves human feedback (shoe, medal, etc.) given to a bot.
 * Completely non-blocking and fire-and-forget.
 */
export async function saveBotFeedback(feedback: BotFeedbackRecord): Promise<void> {
  try {
    if (pool) {
      await pool.query(
        `INSERT INTO bot_feedback (
          id, room_id, match_id, timestamp, from_seat, to_seat, from_is_bot, from_player_name, is_partner,
          object_type, sentiment, bot_engine, policy_version, action_type, action_details
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT (id) DO NOTHING`,
        [
          feedback.id,
          feedback.roomId,
          feedback.matchId || null,
          feedback.timestamp,
          feedback.fromSeat,
          feedback.toSeat,
          !!feedback.fromIsBot,
          feedback.fromPlayerName || feedback.fromSeat,
          feedback.isPartner,
          feedback.objectType,
          feedback.sentiment,
          feedback.botEngine,
          feedback.policyVersion || null,
          feedback.actionType,
          JSON.stringify(feedback.actionDetails),
        ]
      );
    } else {
      const dataDir = path.resolve(process.cwd(), 'data');
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(
        path.join(dataDir, 'telemetry_feedback.jsonl'),
        JSON.stringify(feedback) + '\n',
        'utf8'
      );
    }
  } catch (err) {
    console.error('[TelemetryDB] Error saving bot feedback:', err);
  }
}

/**
 * Queries overall summary statistics.
 */
export async function getTelemetryStats(): Promise<{
  totalReplays: number;
  totalFeedback: number;
  shoesBadMoves: number;
  medalsGoodMoves: number;
  partnerShoesCount: number;
  storageType: 'postgres' | 'local_file';
}> {
  if (pool) {
    try {
      const replaysRes = await pool.query('SELECT COUNT(*) AS count FROM match_replays');
      const feedbackRes = await pool.query(`
        SELECT 
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE sentiment = 'bad_move') AS shoes,
          COUNT(*) FILTER (WHERE sentiment = 'good_move') AS medals,
          COUNT(*) FILTER (WHERE sentiment = 'bad_move' AND is_partner = true) AS partner_shoes
        FROM bot_feedback
      `);
      return {
        totalReplays: parseInt(replaysRes.rows[0]?.count || '0', 10),
        totalFeedback: parseInt(feedbackRes.rows[0]?.total || '0', 10),
        shoesBadMoves: parseInt(feedbackRes.rows[0]?.shoes || '0', 10),
        medalsGoodMoves: parseInt(feedbackRes.rows[0]?.medals || '0', 10),
        partnerShoesCount: parseInt(feedbackRes.rows[0]?.partner_shoes || '0', 10),
        storageType: 'postgres',
      };
    } catch (err) {
      console.error('[TelemetryDB] Error getting stats from postgres:', err);
    }
  }

  // Local file aggregation
  const dataDir = path.resolve(process.cwd(), 'data');
  const replaysFile = path.join(dataDir, 'telemetry_replays.jsonl');
  const feedbackFile = path.join(dataDir, 'telemetry_feedback.jsonl');

  let totalReplays = 0;
  let totalFeedback = 0;
  let shoesBadMoves = 0;
  let medalsGoodMoves = 0;
  let partnerShoesCount = 0;

  if (fs.existsSync(replaysFile)) {
    const lines = fs.readFileSync(replaysFile, 'utf8').trim().split('\n').filter(Boolean);
    totalReplays = lines.length;
  }

  if (fs.existsSync(feedbackFile)) {
    const lines = fs.readFileSync(feedbackFile, 'utf8').trim().split('\n').filter(Boolean);
    totalFeedback = lines.length;
    for (const line of lines) {
      try {
        const item: BotFeedbackRecord = JSON.parse(line);
        if (item.sentiment === 'bad_move') shoesBadMoves++;
        if (item.sentiment === 'good_move') medalsGoodMoves++;
        if (item.sentiment === 'bad_move' && item.isPartner) partnerShoesCount++;
      } catch {
        // ignore invalid lines
      }
    }
  }

  return {
    totalReplays,
    totalFeedback,
    shoesBadMoves,
    medalsGoodMoves,
    partnerShoesCount,
    storageType: pool ? 'postgres' : 'local_file',
  };
}

/**
 * Returns recent bot feedback records with optional filtering.
 */
export async function getBotFeedbackList(options?: {
  sentiment?: 'bad_move' | 'good_move';
  partnerOnly?: boolean;
  limit?: number;
}): Promise<BotFeedbackRecord[]> {
  const limit = options?.limit ?? 50;
  if (pool) {
    try {
      const conditions: string[] = [];
      const values: any[] = [];
      let idx = 1;

      if (options?.sentiment) {
        conditions.push(`sentiment = $${idx++}`);
        values.push(options.sentiment);
      }
      if (options?.partnerOnly) {
        conditions.push(`is_partner = true`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      values.push(limit);
      const query = `
        SELECT 
          id, room_id AS "roomId", match_id AS "matchId", timestamp,
          from_seat AS "fromSeat", to_seat AS "toSeat",
          from_is_bot AS "fromIsBot", from_player_name AS "fromPlayerName",
          is_partner AS "isPartner",
          object_type AS "objectType", sentiment, bot_engine AS "botEngine",
          action_type AS "actionType", action_details AS "actionDetails"
        FROM bot_feedback
        ${whereClause}
        ORDER BY timestamp DESC
        LIMIT $${idx}
      `;
      const res = await pool.query(query, values);
      return res.rows;
    } catch (err) {
      console.error('[TelemetryDB] Error querying bot feedback:', err);
      return [];
    }
  }

  // Local file fallback
  const dataDir = path.resolve(process.cwd(), 'data');
  const feedbackFile = path.join(dataDir, 'telemetry_feedback.jsonl');
  if (!fs.existsSync(feedbackFile)) return [];

  const results: BotFeedbackRecord[] = [];
  const lines = fs.readFileSync(feedbackFile, 'utf8').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && results.length < limit; i--) {
    try {
      const item: BotFeedbackRecord = JSON.parse(lines[i]);
      if (options?.sentiment && item.sentiment !== options.sentiment) continue;
      if (options?.partnerOnly && !item.isPartner) continue;
      results.push(item);
    } catch {
      // ignore
    }
  }
  return results;
}

/**
 * Returns recent match replays.
 */
export async function getMatchReplaysList(limit = 50): Promise<MatchReplayRecord[]> {
  if (pool) {
    try {
      const query = `
        SELECT 
          id, room_id AS "roomId", round_number AS "roundNumber", dealer, declarer,
          trump_suit AS "trumpSuit", contract_level AS "contractLevel", contract_type AS "contractType",
          winning_team AS "winningTeam", tricks_won_team_a AS "tricksWonTeamA", tricks_won_team_b AS "tricksWonTeamB",
          match_score_team_a AS "matchScoreTeamA", match_score_team_b AS "matchScoreTeamB",
          players,
          initial_hands AS "initialHands", auction_history AS "auctionHistory", tricks_history AS "tricksHistory",
          timestamp
        FROM match_replays
        ORDER BY timestamp DESC
        LIMIT $1
      `;
      const res = await pool.query(query, [limit]);
      return res.rows;
    } catch (err) {
      console.error('[TelemetryDB] Error querying match replays:', err);
      return [];
    }
  }

  const dataDir = path.resolve(process.cwd(), 'data');
  const replaysFile = path.join(dataDir, 'telemetry_replays.jsonl');
  if (!fs.existsSync(replaysFile)) return [];

  const results: MatchReplayRecord[] = [];
  const lines = fs.readFileSync(replaysFile, 'utf8').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && results.length < limit; i--) {
    try {
      results.push(JSON.parse(lines[i]));
    } catch {
      // ignore
    }
  }
  return results;
}

/**
 * Loads the currently active bot policy from PostgreSQL (if configured).
 */
export async function getActiveBotPolicyFromDb(): Promise<BotPolicyData | null> {
  if (!pool) return null;
  try {
    const res = await pool.query(
      `SELECT policy_json FROM bot_policies WHERE status = 'active' ORDER BY promoted_at DESC NULLS LAST, created_at DESC LIMIT 1`
    );
    if (res.rows.length === 0) return null;
    const raw = res.rows[0].policy_json;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (err) {
    console.error('[TelemetryDB] Error loading active bot policy:', err);
    return null;
  }
}

/**
 * Inserts or updates a bot policy record in PostgreSQL.
 */
export async function saveBotPolicyToDb(
  policy: BotPolicyData,
  options?: {
    status?: 'active' | 'candidate' | 'archived';
    metrics?: Record<string, any> | null;
    summaryText?: string;
    changes?: string[];
    source?: string;
  }
): Promise<boolean> {
  if (!pool) return false;
  const status = options?.status || 'candidate';
  const promotedAt = status === 'active' ? new Date().toISOString() : null;
  try {
    await pool.query(
      `INSERT INTO bot_policies (
        version, status, policy_json, metrics_json, summary_text, changes_json, source, promoted_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (version) DO UPDATE SET
        status = EXCLUDED.status,
        policy_json = EXCLUDED.policy_json,
        metrics_json = COALESCE(EXCLUDED.metrics_json, bot_policies.metrics_json),
        summary_text = COALESCE(EXCLUDED.summary_text, bot_policies.summary_text),
        changes_json = COALESCE(EXCLUDED.changes_json, bot_policies.changes_json),
        source = COALESCE(EXCLUDED.source, bot_policies.source),
        promoted_at = COALESCE(EXCLUDED.promoted_at, bot_policies.promoted_at)`,
      [
        policy.version,
        status,
        JSON.stringify(policy),
        options?.metrics ? JSON.stringify(options.metrics) : null,
        options?.summaryText || policy.lastChangeSummary?.summary || null,
        JSON.stringify(options?.changes || policy.lastChangeSummary?.changes || []),
        options?.source || 'auto_optimizer',
        promotedAt,
      ]
    );
    return true;
  } catch (err) {
    console.error('[TelemetryDB] Error saving bot policy to DB:', err);
    return false;
  }
}

/**
 * Atomically promotes a saved policy version to 'active' and archives the previous active policy.
 */
export async function promoteBotPolicyInDb(version: string): Promise<boolean> {
  if (!pool) return false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE bot_policies SET status = 'archived' WHERE status = 'active' AND version <> $1`,
      [version]
    );
    const res = await client.query(
      `UPDATE bot_policies SET status = 'active', promoted_at = CURRENT_TIMESTAMP WHERE version = $1`,
      [version]
    );
    await client.query('COMMIT');
    return (res.rowCount || 0) > 0;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[TelemetryDB] Error promoting bot policy in DB:', err);
    return false;
  } finally {
    client.release();
  }
}

/**
 * Lists recent bot policy versions with their human-readable summaries and benchmark metrics.
 */
export async function listBotPolicyHistoryFromDb(limit = 20): Promise<BotPolicyHistoryEntry[]> {
  if (!pool) return [];
  try {
    const res = await pool.query(
      `SELECT
        version,
        status,
        source,
        summary_text AS "summaryText",
        changes_json AS "changes",
        metrics_json AS "metrics",
        created_at AS "createdAt",
        promoted_at AS "promotedAt"
      FROM bot_policies
      ORDER BY COALESCE(promoted_at, created_at) DESC, created_at DESC
      LIMIT $1`,
      [limit]
    );
    return res.rows.map((r: any) => ({
      version: r.version,
      status: r.status,
      source: r.source || 'seed',
      summaryText: r.summaryText || 'Baseline SuperBot policy.',
      changes: Array.isArray(r.changes)
        ? r.changes
        : typeof r.changes === 'string'
        ? JSON.parse(r.changes)
        : [],
      metrics: typeof r.metrics === 'string' ? JSON.parse(r.metrics) : r.metrics || null,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt || ''),
      promotedAt: r.promotedAt
        ? r.promotedAt instanceof Date
          ? r.promotedAt.toISOString()
          : String(r.promotedAt)
        : null,
    }));
  } catch (err) {
    console.error('[TelemetryDB] Error listing bot policy history:', err);
    return [];
  }
}

/**
 * Prunes older telemetry rows to keep Neon PostgreSQL comfortably inside the 0.5 GB free tier.
 */
export async function pruneOldTelemetry(
  maxRows = 5000,
  maxAgeDays = 45
): Promise<{ deletedReplays: number; deletedFeedback: number }> {
  if (!pool) return { deletedReplays: 0, deletedFeedback: 0 };
  const cutoffTs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  try {
    const repRes = await pool.query(
      `DELETE FROM match_replays
       WHERE timestamp < $1
          OR id IN (
            SELECT id FROM match_replays
            ORDER BY timestamp DESC
            OFFSET $2
          )`,
      [cutoffTs, maxRows]
    );
    const fbRes = await pool.query(
      `DELETE FROM bot_feedback
       WHERE timestamp < $1
          OR id IN (
            SELECT id FROM bot_feedback
            ORDER BY timestamp DESC
            OFFSET $2
          )`,
      [cutoffTs, maxRows]
    );
    return {
      deletedReplays: repRes.rowCount || 0,
      deletedFeedback: fbRes.rowCount || 0,
    };
  } catch (err) {
    console.error('[TelemetryDB] Error pruning old telemetry:', err);
    return { deletedReplays: 0, deletedFeedback: 0 };
  }
}

/**
 * Saves a dev-mode written feedback note linked to a specific trick, bid, round, or game.
 */
export async function saveDevFeedbackNote(note: DevFeedbackNoteRecord): Promise<boolean> {
  try {
    if (pool) {
      await pool.query(
        `INSERT INTO dev_feedback_notes (
          id, room_id, round_number, scope, trick_index, is_current_trick,
          selected_card_id, selected_bid_index, target_seat, category, note_text,
          author_name, policy_version, snapshot_json, status, optimizer_response, timestamp
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        ON CONFLICT (id) DO NOTHING`,
        [
          note.id,
          note.roomId,
          note.roundNumber || 1,
          note.scope,
          note.trickIndex ?? null,
          Boolean(note.isCurrentTrick),
          note.selectedCardId || null,
          note.selectedBidIndex ?? null,
          note.targetSeat || null,
          note.category,
          note.noteText,
          note.authorName || 'Dev',
          note.policyVersion || null,
          JSON.stringify(note.snapshot || {}),
          note.status || 'pending',
          note.optimizerResponse || null,
          note.timestamp,
        ]
      );
      return true;
    }

    const dataDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(
      path.join(dataDir, 'telemetry_dev_notes.jsonl'),
      JSON.stringify(note) + '\n',
      'utf8'
    );
    return true;
  } catch (err) {
    console.error('[TelemetryDB] Error saving dev feedback note:', err);
    return false;
  }
}

/**
 * Lists dev-mode written feedback notes (newest first).
 */
export async function listDevFeedbackNotes(options?: {
  status?: 'pending' | 'analyzed';
  limit?: number;
}): Promise<DevFeedbackNoteRecord[]> {
  const limit = options?.limit ?? 50;
  if (pool) {
    try {
      const conditions: string[] = [];
      const values: any[] = [];
      let idx = 1;
      if (options?.status) {
        conditions.push(`status = $${idx++}`);
        values.push(options.status);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      values.push(limit);
      const res = await pool.query(
        `SELECT
          id,
          room_id AS "roomId",
          round_number AS "roundNumber",
          scope,
          trick_index AS "trickIndex",
          is_current_trick AS "isCurrentTrick",
          selected_card_id AS "selectedCardId",
          selected_bid_index AS "selectedBidIndex",
          target_seat AS "targetSeat",
          category,
          note_text AS "noteText",
          author_name AS "authorName",
          policy_version AS "policyVersion",
          snapshot_json AS "snapshot",
          status,
          optimizer_response AS "optimizerResponse",
          analyzed_at AS "analyzedAt",
          timestamp
        FROM dev_feedback_notes
        ${whereClause}
        ORDER BY timestamp DESC
        LIMIT $${idx}`,
        values
      );
      return res.rows.map((r: any) => ({
        ...r,
        timestamp: Number(r.timestamp),
        snapshot: typeof r.snapshot === 'string' ? JSON.parse(r.snapshot) : r.snapshot || {},
        analyzedAt: r.analyzedAt
          ? r.analyzedAt instanceof Date
            ? r.analyzedAt.toISOString()
            : String(r.analyzedAt)
          : null,
      }));
    } catch (err) {
      console.error('[TelemetryDB] Error listing dev feedback notes:', err);
      return [];
    }
  }

  // Local JSONL fallback
  const filePath = path.resolve(process.cwd(), 'data', 'telemetry_dev_notes.jsonl');
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean);
  const byId = new Map<string, DevFeedbackNoteRecord>();
  for (const line of lines) {
    try {
      const parsed: DevFeedbackNoteRecord = JSON.parse(line);
      byId.set(parsed.id, parsed);
    } catch {
      // ignore invalid lines
    }
  }
  const all = Array.from(byId.values()).sort((a, b) => b.timestamp - a.timestamp);
  return all
    .filter((n) => (!options?.status ? true : n.status === options.status))
    .slice(0, limit);
}

/**
 * Marks dev feedback notes as analyzed and stores the optimizer / Gemini response text.
 */
export async function markDevFeedbackNotesAnalyzed(
  updates: Array<{ id: string; optimizerResponse: string }>
): Promise<number> {
  if (updates.length === 0) return 0;
  let updated = 0;

  if (pool) {
    try {
      for (const u of updates) {
        const res = await pool.query(
          `UPDATE dev_feedback_notes
           SET status = 'analyzed',
               optimizer_response = $2,
               analyzed_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [u.id, u.optimizerResponse]
        );
        updated += res.rowCount || 0;
      }
      return updated;
    } catch (err) {
      console.error('[TelemetryDB] Error marking dev feedback notes analyzed:', err);
      return updated;
    }
  }

  // Local JSONL fallback
  const filePath = path.resolve(process.cwd(), 'data', 'telemetry_dev_notes.jsonl');
  if (!fs.existsSync(filePath)) return 0;
  const existing = await listDevFeedbackNotes({ limit: 500 });
  const updateMap = new Map(updates.map((u) => [u.id, u.optimizerResponse]));
  const nowIso = new Date().toISOString();
  const rewritten = existing.map((item) => {
    if (updateMap.has(item.id)) {
      updated++;
      return {
        ...item,
        status: 'analyzed' as const,
        optimizerResponse: updateMap.get(item.id)!,
        analyzedAt: nowIso,
      };
    }
    return item;
  });
  fs.writeFileSync(filePath, rewritten.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return updated;
}
