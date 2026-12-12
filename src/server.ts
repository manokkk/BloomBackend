import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { pool, isDatabaseConfigured } from './config/db';
import {
  assessCycle,
  calculateCyclePrediction,
  daysBetween,
  formatIsoDateUTC,
  addDays,
  UserCycleProfile,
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
  cycle_length?: number | null;
  period_length?: number | null;
  ovulation_date?: string | null;
  luteal_length?: number | null;
  is_outlier?: boolean;
  created_at: string;
}

interface DailyLogRecord {
  id: string;
  user_id: string;
  cycle_id: string | null;
  log_date: string;
  flow_intensity: string | null;
  is_spotting: boolean;
  pain_level: number | null;
  cervical_mucus: string | null;
  lh_test: string | null;
  bbt_celsius: number | null;
  sleep_hours: number | null;
  stress_level: number | null;
  lifestyle_flags: string[];
  sexual_activity: string | null;
  symptoms: string[];
  mood: string[];
  notes: string | null;
  created_at: string;
}

interface UserProfileRecord extends UserCycleProfile {
  id: string;
  email?: string;
  timezone?: string;
  has_pin?: boolean;
}

const DEFAULT_PROFILE: UserCycleProfile = {
  birth_year: null,
  tracking_goal: 'track_cycle',
  typical_cycle_length: 28,
  typical_period_length: 5,
  typical_luteal_length: 14,
  cycles_are_regular: true,
  contraception_type: 'none',
  health_conditions: [],
  onboarding_completed: false,
};

const DEMO_USER_ID = '11111111-2222-3333-4444-555555555555';
const todayIso = formatIsoDateUTC(new Date());
const defaultStartIso = addDays(todayIso, -11); // Day 12 (Follicular / approaching Ovulation)
const defaultPrediction = calculateCyclePrediction(defaultStartIso, 28, todayIso);

const memoryCycles = new Map<string, CycleRecord[]>([
  [
    DEMO_USER_ID,
    [
      {
        id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        user_id: DEMO_USER_ID,
        start_date: defaultStartIso,
        end_date: addDays(defaultStartIso, 4),
        expected_next_start: defaultPrediction.expected_next_start,
        period_length: 5,
        is_outlier: false,
        created_at: new Date().toISOString(),
      },
    ],
  ],
]);

// Keyed by `${user_id}_${log_date}` to enforce UNIQUE(user_id, log_date)
const memoryLogs = new Map<string, DailyLogRecord>();

interface MemoryUserRecord extends UserCycleProfile {
  id: string;
  email: string;
  password_hash: string;
  pin_hash?: string | null;
  timezone: string;
}

const memoryUsers = new Map<string, MemoryUserRecord>();
const memoryProfiles = new Map<string, UserProfileRecord>([
  [DEMO_USER_ID, { id: DEMO_USER_ID, ...DEFAULT_PROFILE }],
]);

function sanitizeOptionalNumber(
  value: unknown,
  min: number,
  max: number,
  integerOnly: boolean = false
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return integerOnly ? Math.round(num) : Number(num.toFixed(2));
}

function sanitizeOptionalString(value: unknown, allowed?: readonly string[]): string | null {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();
  if (!str) return null;
  if (allowed && !allowed.includes(str)) return null;
  return str;
}

async function getUserProfile(userId: string): Promise<UserProfileRecord> {
  if (isDatabaseConfigured) {
    const result = await pool.query<UserProfileRecord>(
      `SELECT id, email, timezone, (pin_hash IS NOT NULL) AS has_pin,
              birth_year, tracking_goal, typical_cycle_length,
              typical_period_length, typical_luteal_length, cycles_are_regular,
              contraception_type, health_conditions, onboarding_completed
       FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    if (result.rows.length > 0) {
      return result.rows[0];
    }
  }
  const memProfile = memoryProfiles.get(userId) || { id: userId, ...DEFAULT_PROFILE };
  const memUser = Array.from(memoryUsers.values()).find((u) => u.id === userId);
  return { ...memProfile, has_pin: Boolean(memUser?.pin_hash) };
}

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
        ...DEFAULT_PROFILE,
      });
      memoryProfiles.set(userId, { id: userId, email, timezone, ...DEFAULT_PROFILE });
    }

    const token = signSessionToken({ id: userId, email });

    res.status(201).json({
      token,
      user: {
        id: userId,
        email,
        timezone,
        has_pin: false,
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
      pin_hash?: string | null;
      timezone: string;
    } | null = null;

    if (isDatabaseConfigured) {
      const result = await pool.query<{
        id: string;
        email: string;
        password_hash: string | null;
        pin_hash: string | null;
        timezone: string;
      }>(
        'SELECT id, email, password_hash, pin_hash, timezone FROM users WHERE email = $1 LIMIT 1',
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
        has_pin: Boolean(userRecord.pin_hash),
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Authentication error' });
  }
});

const PIN_REGEX = /^\d{4}$/;
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
const pinAttemptTracker = new Map<string, { count: number; resetAt: number }>();

/**
 * 1b-i. Set or Update 4-Digit Quick Unlock PIN (Hashed in DB)
 * PUT /api/auth/pin
 */
app.put(
  '/api/auth/pin',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      const pin = String(req.body.pin || '').trim();

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      if (!PIN_REGEX.test(pin)) {
        res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
        return;
      }

      const pinHash = hashPassword(pin);

      if (isDatabaseConfigured) {
        const result = await pool.query<{ id: string }>(
          'UPDATE users SET pin_hash = $2 WHERE id = $1 RETURNING id',
          [userId, pinHash]
        );
        if (result.rows.length === 0) {
          res.status(404).json({ error: 'User not found.' });
          return;
        }
      } else {
        const memUser = Array.from(memoryUsers.values()).find((u) => u.id === userId);
        if (memUser) {
          memUser.pin_hash = pinHash;
        }
      }

      pinAttemptTracker.delete(userId);
      res.status(200).json({
        has_pin: true,
        message: '4-digit PIN saved securely.',
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to save PIN' });
    }
  }
);

/**
 * 1b-ii. Verify 4-Digit Quick Unlock PIN (Requires active 7-day JWT session)
 * POST /api/auth/verify-pin
 */
app.post(
  '/api/auth/verify-pin',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      const pin = String(req.body.pin || '').trim();

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      if (!PIN_REGEX.test(pin)) {
        res.status(400).json({ valid: false, error: 'PIN must be exactly 4 digits.' });
        return;
      }

      const now = Date.now();
      const tracker = pinAttemptTracker.get(userId);
      if (tracker && tracker.resetAt > now && tracker.count >= PIN_MAX_ATTEMPTS) {
        res.status(429).json({
          valid: false,
          error:
            'Too many incorrect PIN attempts. Try again in 15 minutes or log in with your email and password.',
        });
        return;
      }

      let storedPinHash: string | null = null;
      if (isDatabaseConfigured) {
        const result = await pool.query<{ pin_hash: string | null }>(
          'SELECT pin_hash FROM users WHERE id = $1 LIMIT 1',
          [userId]
        );
        storedPinHash = result.rows[0]?.pin_hash || null;
      } else {
        const memUser = Array.from(memoryUsers.values()).find((u) => u.id === userId);
        storedPinHash = memUser?.pin_hash || null;
      }

      if (!storedPinHash) {
        res.status(400).json({
          valid: false,
          error: 'No 4-digit PIN is set for this account yet.',
        });
        return;
      }

      if (verifyPassword(pin, storedPinHash)) {
        pinAttemptTracker.delete(userId);
        res.status(200).json({ valid: true });
        return;
      }

      const nextCount = tracker && tracker.resetAt > now ? tracker.count + 1 : 1;
      pinAttemptTracker.set(userId, {
        count: nextCount,
        resetAt: tracker && tracker.resetAt > now ? tracker.resetAt : now + PIN_LOCKOUT_MS,
      });

      const remaining = Math.max(0, PIN_MAX_ATTEMPTS - nextCount);
      res.status(403).json({
        valid: false,
        remaining_attempts: remaining,
        error:
          remaining > 0
            ? `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Too many incorrect PIN attempts. Please log in with your email and password.',
      });
    } catch (err: any) {
      res.status(500).json({ valid: false, error: err.message || 'PIN verification error' });
    }
  }
);

/**
 * 1c. Onboarding & Baseline Cycle Profile Endpoints
 * GET /api/profile/:userId
 * PUT /api/profile/:userId
 */
app.get(
  '/api/profile/:userId',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { userId } = req.params;
      if (req.user?.id && req.user.id !== userId) {
        res.status(403).json({ error: 'Forbidden: Cannot access another user profile.' });
        return;
      }

      const profile = await getUserProfile(userId);
      res.status(200).json({ profile });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to retrieve user profile' });
    }
  }
);

app.put(
  '/api/profile/:userId',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { userId } = req.params;
      if (req.user?.id && req.user.id !== userId) {
        res.status(403).json({ error: 'Forbidden: Cannot update another user profile.' });
        return;
      }

      const currentYear = new Date().getUTCFullYear();
      const existing = await getUserProfile(userId);

      const updated: UserProfileRecord = {
        ...existing,
        birth_year:
          req.body.birth_year !== undefined
            ? sanitizeOptionalNumber(req.body.birth_year, 1940, currentYear - 8, true)
            : existing.birth_year,
        tracking_goal:
          sanitizeOptionalString(req.body.tracking_goal, [
            'track_cycle',
            'conceive',
            'perimenopause',
            'general_health',
          ]) ?? existing.tracking_goal,
        typical_cycle_length:
          sanitizeOptionalNumber(req.body.typical_cycle_length, 18, 60, true) ??
          existing.typical_cycle_length ??
          28,
        typical_period_length:
          sanitizeOptionalNumber(req.body.typical_period_length, 2, 12, true) ??
          existing.typical_period_length ??
          5,
        typical_luteal_length:
          sanitizeOptionalNumber(req.body.typical_luteal_length, 9, 18, true) ??
          existing.typical_luteal_length ??
          14,
        cycles_are_regular:
          typeof req.body.cycles_are_regular === 'boolean'
            ? req.body.cycles_are_regular
            : existing.cycles_are_regular ?? true,
        contraception_type:
          sanitizeOptionalString(req.body.contraception_type, [
            'none',
            'pill',
            'iud_hormonal',
            'iud_copper',
            'implant',
            'patch_ring',
            'other',
          ]) ?? existing.contraception_type,
        health_conditions: Array.isArray(req.body.health_conditions)
          ? req.body.health_conditions.map((c: unknown) => String(c).trim()).filter(Boolean)
          : existing.health_conditions ?? [],
        onboarding_completed:
          typeof req.body.onboarding_completed === 'boolean'
            ? req.body.onboarding_completed
            : existing.onboarding_completed ?? true,
      };

      if (isDatabaseConfigured) {
        const result = await pool.query<UserProfileRecord>(
          `UPDATE users
           SET birth_year = $2,
               tracking_goal = $3,
               typical_cycle_length = $4,
               typical_period_length = $5,
               typical_luteal_length = $6,
               cycles_are_regular = $7,
               contraception_type = $8,
               health_conditions = $9::jsonb,
               onboarding_completed = $10
           WHERE id = $1
           RETURNING id, email, timezone, birth_year, tracking_goal, typical_cycle_length,
                     typical_period_length, typical_luteal_length, cycles_are_regular,
                     contraception_type, health_conditions, onboarding_completed`,
          [
            userId,
            updated.birth_year ?? null,
            updated.tracking_goal ?? 'track_cycle',
            updated.typical_cycle_length ?? 28,
            updated.typical_period_length ?? 5,
            updated.typical_luteal_length ?? 14,
            updated.cycles_are_regular ?? true,
            updated.contraception_type ?? 'none',
            JSON.stringify(updated.health_conditions ?? []),
            updated.onboarding_completed ?? true,
          ]
        );
        res.status(200).json({ profile: result.rows[0] || updated });
        return;
      }

      memoryProfiles.set(userId, updated);
      res.status(200).json({ profile: updated });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update user profile' });
    }
  }
);

/**
 * 2. Fetch Active Cycle, Multi-Signal Assessment & Prediction Data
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

      const profile = await getUserProfile(userId);
      let userCycles: CycleRecord[] = [];
      let recentLogs: DailyLogRecord[] = [];

      if (isDatabaseConfigured) {
        const cycleResult = await pool.query<CycleRecord>(
          'SELECT * FROM cycles WHERE user_id = $1 ORDER BY start_date DESC LIMIT 12',
          [userId]
        );

        if (cycleResult.rows.length === 0) {
          // Initialize an active cycle if the user has none yet
          const initialStart = addDays(formatIsoDateUTC(new Date()), -11);
          const typicalLen = profile.typical_cycle_length || 28;
          const typicalPeriod = profile.typical_period_length || 5;
          const initialPrediction = calculateCyclePrediction(
            initialStart,
            typicalLen,
            formatIsoDateUTC(new Date()),
            typicalPeriod
          );
          const insertedResult = await pool.query<CycleRecord>(
            `INSERT INTO cycles (user_id, start_date, end_date, expected_next_start, period_length)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [
              userId,
              initialStart,
              addDays(initialStart, typicalPeriod - 1),
              initialPrediction.expected_next_start,
              typicalPeriod,
            ]
          );
          userCycles = [insertedResult.rows[0]];
        } else {
          userCycles = cycleResult.rows;
        }

        const logsResult = await pool.query<DailyLogRecord>(
          'SELECT * FROM daily_logs WHERE user_id = $1 ORDER BY log_date DESC LIMIT 90',
          [userId]
        );
        recentLogs = logsResult.rows;
      } else {
        if (!memoryCycles.has(userId) || memoryCycles.get(userId)!.length === 0) {
          const initialStart = addDays(formatIsoDateUTC(new Date()), -11);
          const typicalLen = profile.typical_cycle_length || 28;
          const typicalPeriod = profile.typical_period_length || 5;
          const pred = calculateCyclePrediction(
            initialStart,
            typicalLen,
            formatIsoDateUTC(new Date()),
            typicalPeriod
          );
          memoryCycles.set(userId, [
            {
              id: crypto.randomUUID(),
              user_id: userId,
              start_date: initialStart,
              end_date: addDays(initialStart, typicalPeriod - 1),
              expected_next_start: pred.expected_next_start,
              period_length: typicalPeriod,
              is_outlier: false,
              created_at: new Date().toISOString(),
            },
          ]);
        }

        userCycles = [...memoryCycles.get(userId)!].sort((a, b) =>
          b.start_date.localeCompare(a.start_date)
        );
        recentLogs = Array.from(memoryLogs.values())
          .filter((log) => log.user_id === userId)
          .sort((a, b) => b.log_date.localeCompare(a.log_date))
          .slice(0, 90);
      }

      const activeCycle = userCycles[0];
      const assessment = assessCycle({
        activeCycle,
        historicalCycles: userCycles,
        logs: recentLogs,
        profile,
      });

      res.status(200).json({
        cycle: {
          ...activeCycle,
          expected_next_start: assessment.prediction.expected_next_start,
        },
        prediction: assessment.prediction,
        assessment,
        profile,
        logs: recentLogs.slice(0, 30),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to retrieve cycle data' });
    }
  }
);

/**
 * 2b. Fetch Cycle History & Summary Stats
 * GET /api/cycles/:userId/history
 */
app.get(
  '/api/cycles/:userId/history',
  authenticateSession,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { userId } = req.params;
      if (req.user?.id && req.user.id !== userId) {
        res.status(403).json({ error: 'Forbidden: Cannot access another user history.' });
        return;
      }

      const profile = await getUserProfile(userId);
      let userCycles: CycleRecord[] = [];

      if (isDatabaseConfigured) {
        const result = await pool.query<CycleRecord>(
          'SELECT * FROM cycles WHERE user_id = $1 ORDER BY start_date DESC LIMIT 24',
          [userId]
        );
        userCycles = result.rows;
      } else {
        userCycles = [...(memoryCycles.get(userId) || [])].sort((a, b) =>
          b.start_date.localeCompare(a.start_date)
        );
      }

      if (userCycles.length === 0) {
        res.status(200).json({ cycles: [], assessment: null });
        return;
      }

      const assessment = assessCycle({
        activeCycle: userCycles[0],
        historicalCycles: userCycles,
        profile,
      });

      res.status(200).json({ cycles: userCycles, assessment });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to retrieve cycle history' });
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
      const { user_id, start_date, end_date, is_outlier = false, ovulation_date = null } =
        req.body;
      const targetUserId = user_id || req.user?.id;

      if (!targetUserId || !start_date) {
        res.status(400).json({ error: 'user_id and start_date (YYYY-MM-DD) are required.' });
        return;
      }

      if (req.user?.id && req.user.id !== targetUserId) {
        res.status(403).json({ error: 'Forbidden: User ID mismatch.' });
        return;
      }

      const profile = await getUserProfile(targetUserId);
      const typicalPeriod = profile.typical_period_length || 5;
      const resolvedEndDate = end_date || addDays(start_date, typicalPeriod - 1);
      const periodLength = Math.max(1, daysBetween(start_date, resolvedEndDate) + 1);

      if (isDatabaseConfigured) {
        const priorResult = await pool.query<CycleRecord>(
          'SELECT * FROM cycles WHERE user_id = $1 AND start_date < $2 ORDER BY start_date DESC LIMIT 12',
          [targetUserId, start_date]
        );

        // Close out the immediately preceding cycle with its actual cycle_length
        if (priorResult.rows.length > 0) {
          const prev = priorResult.rows[0];
          const actualLen = daysBetween(prev.start_date, start_date);
          if (actualLen > 0 && actualLen <= 180) {
            const actualLuteal = prev.ovulation_date
              ? daysBetween(prev.ovulation_date, start_date)
              : null;
            await pool.query(
              `UPDATE cycles
               SET cycle_length = $2,
                   luteal_length = COALESCE($3, luteal_length)
               WHERE id = $1`,
              [prev.id, actualLen, actualLuteal]
            );
            prev.cycle_length = actualLen;
            if (actualLuteal) prev.luteal_length = actualLuteal;
          }
        }

        const newCycleDraft: CycleRecord = {
          id: '',
          user_id: targetUserId,
          start_date,
          end_date: resolvedEndDate,
          expected_next_start: start_date,
          period_length: periodLength,
          ovulation_date: ovulation_date || null,
          is_outlier: Boolean(is_outlier),
          created_at: new Date().toISOString(),
        };

        const assessment = assessCycle({
          activeCycle: newCycleDraft,
          historicalCycles: [newCycleDraft, ...priorResult.rows],
          profile,
        });

        const { rows } = await pool.query<CycleRecord>(
          `INSERT INTO cycles (
             user_id, start_date, end_date, expected_next_start,
             period_length, ovulation_date, is_outlier
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            targetUserId,
            start_date,
            resolvedEndDate,
            assessment.prediction.expected_next_start,
            periodLength,
            ovulation_date || null,
            Boolean(is_outlier),
          ]
        );

        res.status(201).json({
          cycle: rows[0],
          prediction: assessment.prediction,
          assessment,
        });
        return;
      }

      const existingCycles = memoryCycles.get(targetUserId) || [];
      const priorCycles = existingCycles
        .filter((c) => c.start_date < start_date)
        .sort((a, b) => b.start_date.localeCompare(a.start_date));

      if (priorCycles.length > 0) {
        const prev = priorCycles[0];
        const actualLen = daysBetween(prev.start_date, start_date);
        if (actualLen > 0 && actualLen <= 180) {
          prev.cycle_length = actualLen;
          if (prev.ovulation_date) {
            prev.luteal_length = daysBetween(prev.ovulation_date, start_date);
          }
        }
      }

      const newCycle: CycleRecord = {
        id: crypto.randomUUID(),
        user_id: targetUserId,
        start_date,
        end_date: resolvedEndDate,
        expected_next_start: start_date,
        period_length: periodLength,
        ovulation_date: ovulation_date || null,
        is_outlier: Boolean(is_outlier),
        created_at: new Date().toISOString(),
      };

      const updatedList = [newCycle, ...existingCycles];
      const assessment = assessCycle({
        activeCycle: newCycle,
        historicalCycles: updatedList,
        profile,
      });
      newCycle.expected_next_start = assessment.prediction.expected_next_start;

      memoryCycles.set(targetUserId, updatedList);

      res.status(201).json({
        cycle: newCycle,
        prediction: assessment.prediction,
        assessment,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to create cycle' });
    }
  }
);

/**
 * 3. Daily Symptom & Biometric Logging (Upsert on UNIQUE(user_id, log_date))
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
        is_spotting = false,
        pain_level,
        cervical_mucus,
        lh_test,
        bbt_celsius,
        sleep_hours,
        stress_level,
        lifestyle_flags = [],
        sexual_activity,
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

      const sanitizedPain = sanitizeOptionalNumber(pain_level, 0, 10, true);
      const sanitizedMucus = sanitizeOptionalString(cervical_mucus, [
        'dry',
        'sticky',
        'creamy',
        'watery',
        'egg_white',
      ]);
      const sanitizedLh = sanitizeOptionalString(lh_test, ['negative', 'high', 'peak']);
      const sanitizedBbt = sanitizeOptionalNumber(bbt_celsius, 34.0, 42.0, false);
      const sanitizedSleep = sanitizeOptionalNumber(sleep_hours, 0, 24, false);
      const sanitizedStress = sanitizeOptionalNumber(stress_level, 1, 5, true);
      const sanitizedSex = sanitizeOptionalString(sexual_activity, [
        'none',
        'protected',
        'unprotected',
      ]);
      const sanitizedFlags = Array.isArray(lifestyle_flags)
        ? lifestyle_flags.map((f: unknown) => String(f).trim()).filter(Boolean)
        : [];
      const sanitizedSymptoms = Array.isArray(symptoms) ? symptoms : [];
      const sanitizedMood = Array.isArray(mood) ? mood : [];

      if (isDatabaseConfigured) {
        const { rows } = await pool.query<DailyLogRecord>(
          `INSERT INTO daily_logs (
             user_id, cycle_id, log_date, flow_intensity, is_spotting, pain_level,
             cervical_mucus, lh_test, bbt_celsius, sleep_hours, stress_level,
             lifestyle_flags, sexual_activity, symptoms, mood, notes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb, $15::jsonb, $16)
           ON CONFLICT (user_id, log_date)
           DO UPDATE SET
             cycle_id = EXCLUDED.cycle_id,
             flow_intensity = EXCLUDED.flow_intensity,
             is_spotting = EXCLUDED.is_spotting,
             pain_level = EXCLUDED.pain_level,
             cervical_mucus = EXCLUDED.cervical_mucus,
             lh_test = EXCLUDED.lh_test,
             bbt_celsius = EXCLUDED.bbt_celsius,
             sleep_hours = EXCLUDED.sleep_hours,
             stress_level = EXCLUDED.stress_level,
             lifestyle_flags = EXCLUDED.lifestyle_flags,
             sexual_activity = EXCLUDED.sexual_activity,
             symptoms = EXCLUDED.symptoms,
             mood = EXCLUDED.mood,
             notes = EXCLUDED.notes
           RETURNING *`,
          [
            targetUserId,
            cycle_id || null,
            targetLogDate,
            flow_intensity || null,
            Boolean(is_spotting),
            sanitizedPain,
            sanitizedMucus,
            sanitizedLh,
            sanitizedBbt,
            sanitizedSleep,
            sanitizedStress,
            JSON.stringify(sanitizedFlags),
            sanitizedSex,
            JSON.stringify(sanitizedSymptoms),
            JSON.stringify(sanitizedMood),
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
      const userCycles = memoryCycles.get(targetUserId) || [];
      const latestCycleId =
        userCycles.length > 0
          ? [...userCycles].sort((a, b) => b.start_date.localeCompare(a.start_date))[0].id
          : null;

      const upsertedRecord: DailyLogRecord = {
        id: existing ? existing.id : crypto.randomUUID(),
        user_id: targetUserId,
        cycle_id: cycle_id || latestCycleId,
        log_date: targetLogDate,
        flow_intensity: flow_intensity || null,
        is_spotting: Boolean(is_spotting),
        pain_level: sanitizedPain,
        cervical_mucus: sanitizedMucus,
        lh_test: sanitizedLh,
        bbt_celsius: sanitizedBbt,
        sleep_hours: sanitizedSleep,
        stress_level: sanitizedStress,
        lifestyle_flags: sanitizedFlags,
        sexual_activity: sanitizedSex,
        symptoms: sanitizedSymptoms,
        mood: sanitizedMood,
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
