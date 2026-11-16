import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { pool, isDatabaseConfigured } from './config/db';
import {
  calculateCyclePrediction,
  formatIsoDateUTC,
  addDays,
} from './utils/cyclePrediction';
import {
  authenticateSession,
  AuthenticatedRequest,
  signSessionToken,
} from './middleware/authMiddleware';
import { hashPassword, verifyPassword } from './utils/password';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(helmet());
app.use(cors());
app.use(express.json());

// In-memory store for immediate zero-config testing when DATABASE_URL is a placeholder
interface CycleRecord {
  id: string;
  user_id: string;
  start_date: string;
  end_date: string | null;
  expected_next_start: string;
  created_at: string;
}

interface DailyLogRecord {
  id: string;
  user_id: string;
  cycle_id: string | null;
  log_date: string;
  flow_intensity: string | null;
  symptoms: string[];
  mood: string[];
  notes: string | null;
  created_at: string;
}

const DEMO_USER_ID = '11111111-2222-3333-4444-555555555555';
const todayIso = formatIsoDateUTC(new Date());
const defaultStartIso = addDays(todayIso, -11); // Day 12 (Follicular / approaching Ovulation)
const defaultPrediction = calculateCyclePrediction(defaultStartIso, 28, todayIso);

const memoryCycles = new Map<string, CycleRecord>([
  [
    DEMO_USER_ID,
    {
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      user_id: DEMO_USER_ID,
      start_date: defaultStartIso,
      end_date: addDays(defaultStartIso, 4),
      expected_next_start: defaultPrediction.expected_next_start,
      created_at: new Date().toISOString(),
    },
  ],
]);

// Keyed by `${user_id}_${log_date}` to enforce UNIQUE(user_id, log_date)
const memoryLogs = new Map<string, DailyLogRecord>();

interface MemoryUserRecord {
  id: string;
  email: string;
  password_hash: string;
  timezone: string;
}

const memoryUsers = new Map<string, MemoryUserRecord>();

/**
 * Health check endpoint
 */
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'Bloom Reproductive Health API',
    databaseConnected: isDatabaseConfigured,
    provider: isDatabaseConfigured ? 'Neon PostgreSQL' : 'In-Memory Store',
    timestamp: new Date().toISOString(),
  });
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 1a. User Sign Up Endpoint
 * POST /api/auth/signup
 * Creates a new user with a hashed password and issues a signed JWT session token.
 */
app.post('/api/auth/signup', async (req: Request, res: Response) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const timezone = String(req.body.timezone || 'Asia/Manila');

    if (!EMAIL_REGEX.test(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }

    const passwordHash = hashPassword(password);
    let userId = '';

    if (isDatabaseConfigured) {
      const existingResult = await pool.query<{ id: string }>(
        'SELECT id FROM users WHERE email = $1 LIMIT 1',
        [email]
      );

      if (existingResult.rows.length > 0) {
        res.status(409).json({
          error: 'An account with this email already exists. Please log in.',
        });
        return;
      }

      const insertResult = await pool.query<{ id: string }>(
        'INSERT INTO users (email, password_hash, timezone) VALUES ($1, $2, $3) RETURNING id',
        [email, passwordHash, timezone]
      );
      if (insertResult.rows.length === 0) {
        res.status(500).json({ error: 'Failed to create user' });
        return;
      }
      userId = insertResult.rows[0].id;
    } else {
      if (memoryUsers.has(email)) {
        res.status(409).json({
          error: 'An account with this email already exists. Please log in.',
        });
        return;
      }
      userId = crypto.randomUUID();
      memoryUsers.set(email, {
        id: userId,
        email,
        password_hash: passwordHash,
        timezone,
      });
    }

    const token = signSessionToken({ id: userId, email });

    res.status(201).json({
      token,
      user: {
        id: userId,
        email,
        timezone,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Sign up error' });
  }
});

/**
 * 1b. User Login Endpoint
 * POST /api/auth/login
 * Verifies email and password, then issues a signed JWT session token.
 */
app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!EMAIL_REGEX.test(email) || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    let userRecord: {
      id: string;
      email: string;
      password_hash: string | null;
      timezone: string;
    } | null = null;

    if (isDatabaseConfigured) {
      const result = await pool.query<{
        id: string;
        email: string;
        password_hash: string | null;
        timezone: string;
      }>(
        'SELECT id, email, password_hash, timezone FROM users WHERE email = $1 LIMIT 1',
        [email]
      );
      userRecord = result.rows[0] || null;
    } else {
      userRecord = memoryUsers.get(email) || null;
    }

    if (
      !userRecord ||
      !userRecord.password_hash ||
      !verifyPassword(password, userRecord.password_hash)
    ) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signSessionToken({ id: userRecord.id, email: userRecord.email });

    res.status(200).json({
      token,
      user: {
        id: userRecord.id,
        email: userRecord.email,
        timezone: userRecord.timezone,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Authentication error' });
  }
});

/**
 * 2. Fetch Active Cycle & Prediction Data
 * GET /api/cycle/:userId
 */
app.get(
  '/api/cycle/:userId',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { userId } = req.params;

      if (req.user?.id && req.user.id !== userId) {
        res.status(403).json({ error: 'Forbidden: Cannot access another user cycle.' });
        return;
      }

      let activeCycle: CycleRecord | null = null;
      let recentLogs: DailyLogRecord[] = [];

      if (isDatabaseConfigured) {
        const cycleResult = await pool.query<CycleRecord>(
          'SELECT * FROM cycles WHERE user_id = $1 ORDER BY start_date DESC LIMIT 1',
          [userId]
        );

        if (cycleResult.rows.length === 0) {
          // Initialize an active cycle if the user has none yet
          const initialStart = addDays(formatIsoDateUTC(new Date()), -11);
          const initialPrediction = calculateCyclePrediction(initialStart, 28);
          const insertedResult = await pool.query<CycleRecord>(
            `INSERT INTO cycles (user_id, start_date, end_date, expected_next_start)
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [
              userId,
              initialStart,
              addDays(initialStart, 4),
              initialPrediction.expected_next_start,
            ]
          );
          activeCycle = insertedResult.rows[0];
        } else {
          activeCycle = cycleResult.rows[0];
        }

        const logsResult = await pool.query<DailyLogRecord>(
          'SELECT * FROM daily_logs WHERE user_id = $1 ORDER BY log_date DESC LIMIT 30',
          [userId]
        );

        recentLogs = logsResult.rows;
      } else {
        // Fallback to local memory store
        if (!memoryCycles.has(userId)) {
          const initialStart = addDays(formatIsoDateUTC(new Date()), -11);
          const pred = calculateCyclePrediction(initialStart, 28);
          memoryCycles.set(userId, {
            id: crypto.randomUUID(),
            user_id: userId,
            start_date: initialStart,
            end_date: addDays(initialStart, 4),
            expected_next_start: pred.expected_next_start,
            created_at: new Date().toISOString(),
          });
        }
        activeCycle = memoryCycles.get(userId)!;
        recentLogs = Array.from(memoryLogs.values())
          .filter((log) => log.user_id === userId)
          .sort((a, b) => b.log_date.localeCompare(a.log_date));
      }

      const prediction = calculateCyclePrediction(activeCycle!.start_date, 28);

      // Ensure expected_next_start is always computed if missing in DB
      const expectedNextStart =
        activeCycle!.expected_next_start || prediction.expected_next_start;

      res.status(200).json({
        cycle: {
          ...activeCycle,
          expected_next_start: expectedNextStart,
        },
        prediction,
        logs: recentLogs,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to retrieve cycle data' });
    }
  }
);

/**
 * Update or Log New Cycle Start Date
 * POST /api/cycle
 */
app.post(
  '/api/cycle',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { user_id, start_date, end_date } = req.body;
      const targetUserId = user_id || req.user?.id;

      if (!targetUserId || !start_date) {
        res.status(400).json({ error: 'user_id and start_date (YYYY-MM-DD) are required.' });
        return;
      }

      if (req.user?.id && req.user.id !== targetUserId) {
        res.status(403).json({ error: 'Forbidden: User ID mismatch.' });
        return;
      }

      const prediction = calculateCyclePrediction(start_date, 28);

      if (isDatabaseConfigured) {
        const { rows } = await pool.query<CycleRecord>(
          `INSERT INTO cycles (user_id, start_date, end_date, expected_next_start)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [
            targetUserId,
            start_date,
            end_date || addDays(start_date, 4),
            prediction.expected_next_start,
          ]
        );

        res.status(201).json({ cycle: rows[0], prediction });
        return;
      }

      const newCycle: CycleRecord = {
        id: crypto.randomUUID(),
        user_id: targetUserId,
        start_date,
        end_date: end_date || addDays(start_date, 4),
        expected_next_start: prediction.expected_next_start,
        created_at: new Date().toISOString(),
      };
      memoryCycles.set(targetUserId, newCycle);

      res.status(201).json({ cycle: newCycle, prediction });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to create cycle' });
    }
  }
);

/**
 * 3. Daily Symptom Logging (Upsert on UNIQUE(user_id, log_date))
 * POST /api/logs
 */
app.post(
  '/api/logs',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const {
        user_id,
        cycle_id,
        log_date,
        flow_intensity,
        symptoms = [],
        mood = [],
        notes = '',
      } = req.body;

      const targetUserId = user_id || req.user?.id;
      const targetLogDate = log_date || formatIsoDateUTC(new Date());

      if (!targetUserId) {
        res.status(400).json({ error: 'user_id is required.' });
        return;
      }

      if (req.user?.id && req.user.id !== targetUserId) {
        res.status(403).json({ error: 'Forbidden: Cannot write logs for another user.' });
        return;
      }

      if (isDatabaseConfigured) {
        const { rows } = await pool.query<DailyLogRecord>(
          `INSERT INTO daily_logs (user_id, cycle_id, log_date, flow_intensity, symptoms, mood, notes)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
           ON CONFLICT (user_id, log_date)
           DO UPDATE SET
             cycle_id = EXCLUDED.cycle_id,
             flow_intensity = EXCLUDED.flow_intensity,
             symptoms = EXCLUDED.symptoms,
             mood = EXCLUDED.mood,
             notes = EXCLUDED.notes
           RETURNING *`,
          [
            targetUserId,
            cycle_id || null,
            targetLogDate,
            flow_intensity || null,
            JSON.stringify(Array.isArray(symptoms) ? symptoms : []),
            JSON.stringify(Array.isArray(mood) ? mood : []),
            notes || null,
          ]
        );

        res.status(200).json({
          message: 'Daily symptom log saved (upserted) successfully.',
          log: rows[0],
        });
        return;
      }

      // In-memory Upsert enforcing UNIQUE(user_id, log_date)
      const uniqueKey = `${targetUserId}_${targetLogDate}`;
      const existing = memoryLogs.get(uniqueKey);

      const upsertedRecord: DailyLogRecord = {
        id: existing ? existing.id : crypto.randomUUID(),
        user_id: targetUserId,
        cycle_id: cycle_id || memoryCycles.get(targetUserId)?.id || null,
        log_date: targetLogDate,
        flow_intensity: flow_intensity || null,
        symptoms: Array.isArray(symptoms) ? symptoms : [],
        mood: Array.isArray(mood) ? mood : [],
        notes: notes || null,
        created_at: existing ? existing.created_at : new Date().toISOString(),
      };

      memoryLogs.set(uniqueKey, upsertedRecord);

      res.status(200).json({
        message: 'Daily symptom log saved (upserted) successfully.',
        log: upsertedRecord,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to upsert daily log' });
    }
  }
);

app.listen(PORT, () => {
  console.log(`[BloomBackend] Server running on http://localhost:${PORT}`);
  console.log(
    `[BloomBackend] Storage Mode: ${
      isDatabaseConfigured ? 'Neon PostgreSQL' : 'Local Privacy Memory Store (Demo Ready)'
    }`
  );
});

export default app;

