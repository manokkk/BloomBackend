-- Bloom: Period & Reproductive Health Tracker
-- PostgreSQL Schema for Neon DB

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT,
    pin_hash TEXT,
    timezone VARCHAR(50) DEFAULT 'Asia/Manila',
    birth_year INTEGER,
    tracking_goal VARCHAR(30) DEFAULT 'track_cycle',
    typical_cycle_length INTEGER DEFAULT 28,
    typical_period_length INTEGER DEFAULT 5,
    typical_luteal_length INTEGER DEFAULT 14,
    cycles_are_regular BOOLEAN DEFAULT true,
    contraception_type VARCHAR(40) DEFAULT 'none',
    health_conditions JSONB DEFAULT '[]'::jsonb,
    onboarding_completed BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS cycles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    start_date DATE NOT NULL,
    end_date DATE,
    expected_next_start DATE,
    cycle_length INTEGER,
    period_length INTEGER,
    ovulation_date DATE,
    luteal_length INTEGER,
    is_outlier BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS daily_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    cycle_id UUID REFERENCES cycles(id) ON DELETE CASCADE,
    log_date DATE NOT NULL,
    flow_intensity VARCHAR(20),
    is_spotting BOOLEAN DEFAULT false,
    pain_level SMALLINT,
    cervical_mucus VARCHAR(20),
    lh_test VARCHAR(20),
    bbt_celsius NUMERIC(4,2),
    sleep_hours NUMERIC(3,1),
    stress_level SMALLINT,
    lifestyle_flags JSONB DEFAULT '[]'::jsonb,
    sexual_activity VARCHAR(20),
    symptoms JSONB DEFAULT '[]'::jsonb,
    mood JSONB DEFAULT '[]'::jsonb,
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()),
    UNIQUE(user_id, log_date)
);

-- Idempotent migrations for existing databases
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_year INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tracking_goal VARCHAR(30) DEFAULT 'track_cycle';
ALTER TABLE users ADD COLUMN IF NOT EXISTS typical_cycle_length INTEGER DEFAULT 28;
ALTER TABLE users ADD COLUMN IF NOT EXISTS typical_period_length INTEGER DEFAULT 5;
ALTER TABLE users ADD COLUMN IF NOT EXISTS typical_luteal_length INTEGER DEFAULT 14;
ALTER TABLE users ADD COLUMN IF NOT EXISTS cycles_are_regular BOOLEAN DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS contraception_type VARCHAR(40) DEFAULT 'none';
ALTER TABLE users ADD COLUMN IF NOT EXISTS health_conditions JSONB DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN DEFAULT false;

ALTER TABLE cycles ADD COLUMN IF NOT EXISTS cycle_length INTEGER;
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS period_length INTEGER;
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS ovulation_date DATE;
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS luteal_length INTEGER;
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS is_outlier BOOLEAN DEFAULT false;

ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS is_spotting BOOLEAN DEFAULT false;
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS pain_level SMALLINT;
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS cervical_mucus VARCHAR(20);
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS lh_test VARCHAR(20);
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS bbt_celsius NUMERIC(4,2);
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS sleep_hours NUMERIC(3,1);
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS stress_level SMALLINT;
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS lifestyle_flags JSONB DEFAULT '[]'::jsonb;
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS sexual_activity VARCHAR(20);

-- Indexes for fast lookup
CREATE INDEX IF NOT EXISTS idx_cycles_user_start ON cycles(user_id, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_logs_user_date ON daily_logs(user_id, log_date DESC);
