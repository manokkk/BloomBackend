export type CyclePhase = 'Menstrual' | 'Follicular' | 'Ovulation' | 'Luteal';

export type RegularityStatus =
  | 'regular'
  | 'slightly_irregular'
  | 'irregular'
  | 'insufficient_data';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export type OvulationSource = 'lh_test' | 'bbt' | 'cervical_mucus' | 'estimated';

export interface UserCycleProfile {
  birth_year?: number | null;
  tracking_goal?: string | null;
  typical_cycle_length?: number | null;
  typical_period_length?: number | null;
  typical_luteal_length?: number | null;
  cycles_are_regular?: boolean | null;
  contraception_type?: string | null;
  health_conditions?: string[] | null;
  onboarding_completed?: boolean | null;
}

export interface CycleHistoryItem {
  id?: string;
  start_date: string;
  end_date?: string | null;
  cycle_length?: number | null;
  period_length?: number | null;
  ovulation_date?: string | null;
  luteal_length?: number | null;
  is_outlier?: boolean | null;
}

export interface DailyLogSignal {
  log_date: string;
  flow_intensity?: string | null;
  is_spotting?: boolean | null;
  pain_level?: number | null;
  cervical_mucus?: string | null;
  lh_test?: string | null;
  bbt_celsius?: number | null;
  sleep_hours?: number | null;
  stress_level?: number | null;
  lifestyle_flags?: string[] | null;
  symptoms?: string[] | null;
}

export interface CycleInsight {
  type: 'info' | 'pattern' | 'attention';
  code: string;
  message: string;
}

export interface CyclePredictionResult {
  start_date: string;
  expected_next_start: string;
  expected_next_start_min: string;
  expected_next_start_max: string;
  ovulation_date: string;
  fertile_window_start: string;
  fertile_window_end: string;
  current_cycle_day: number;
  days_until_next_period: number;
  current_phase: CyclePhase;
  phase_description: string;
}

export interface CycleAssessmentResult {
  prediction: CyclePredictionResult;
  cycle_length_used: number;
  period_length_used: number;
  luteal_length_used: number;
  ovulation_confirmed: boolean;
  ovulation_source: OvulationSource;
  regularity_status: RegularityStatus;
  cycle_variability_days: number | null;
  confidence_level: ConfidenceLevel;
  prediction_window_days: number;
  completed_cycles_count: number;
  insights: CycleInsight[];
}

/**
 * Parses a YYYY-MM-DD date string strictly in UTC to avoid timezone drift.
 */
function parseIsoDateUTC(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Formats a UTC Date object into YYYY-MM-DD.
 */
export function formatIsoDateUTC(date: Date): string {
  return date.toISOString().split('T')[0];
}

/**
 * Adds a specified number of days to a YYYY-MM-DD string.
 */
export function addDays(dateStr: string, days: number): string {
  const date = parseIsoDateUTC(dateStr);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIsoDateUTC(date);
}

/**
 * Returns whole days from startDateStr to endDateStr (end - start).
 */
export function daysBetween(startDateStr: string, endDateStr: string): number {
  const startMs = parseIsoDateUTC(startDateStr).getTime();
  const endMs = parseIsoDateUTC(endDateStr).getTime();
  return Math.round((endMs - startMs) / (1000 * 60 * 60 * 24));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Calculates expected next start date and reproductive phase metadata.
 * Scales phase boundaries dynamically using cycle length, period length, and optional ovulation date.
 */
export function calculateCyclePrediction(
  startDateStr: string,
  cycleLengthDays: number = 28,
  referenceDateStr: string = formatIsoDateUTC(new Date()),
  periodLengthDays: number = 5,
  overrideOvulationDateStr?: string | null,
  predictionWindowDays: number = 2
): CyclePredictionResult {
  const safeCycleLength = clamp(Math.round(cycleLengthDays), 18, 60);
  const safePeriodLength = clamp(Math.round(periodLengthDays), 2, 10);

  let ovulationDate = overrideOvulationDateStr || addDays(startDateStr, safeCycleLength - 14);
  let ovulationDay = daysBetween(startDateStr, ovulationDate) + 1;

  // Keep ovulation day within plausible cycle bounds
  if (ovulationDay < safePeriodLength + 2 || ovulationDay > safeCycleLength - 5) {
    ovulationDay = Math.max(safePeriodLength + 2, safeCycleLength - 14);
    ovulationDate = addDays(startDateStr, ovulationDay - 1);
  }

  const expectedNextStart = addDays(startDateStr, safeCycleLength);
  const expectedNextStartMin = addDays(expectedNextStart, -predictionWindowDays);
  const expectedNextStartMax = addDays(expectedNextStart, predictionWindowDays);
  const fertileWindowStart = addDays(ovulationDate, -5);
  const fertileWindowEnd = addDays(ovulationDate, 1);

  const rawDayDiff = daysBetween(startDateStr, referenceDateStr);
  const currentCycleDay = rawDayDiff >= 0 ? rawDayDiff + 1 : 1;
  const daysUntilNextPeriod = Math.max(0, daysBetween(referenceDateStr, expectedNextStart));

  let currentPhase: CyclePhase = 'Follicular';
  let phaseDescription = 'Rising estrogen levels support renewed energy and focus.';

  if (currentCycleDay <= safePeriodLength) {
    currentPhase = 'Menstrual';
    phaseDescription = 'Uterine lining shedding. Prioritize warmth, rest, and gentle hydration.';
  } else if (currentCycleDay < ovulationDay - 1) {
    currentPhase = 'Follicular';
    phaseDescription = 'Estrogen rises as follicles mature. High energy and cognitive clarity.';
  } else if (currentCycleDay <= ovulationDay + 1) {
    currentPhase = 'Ovulation';
    phaseDescription = 'Peak fertility window. Luteinizing hormone surge triggers egg release.';
  } else {
    currentPhase = 'Luteal';
    phaseDescription = 'Progesterone dominance. Focus on grounding nutrition and restorative sleep.';
  }

  return {
    start_date: startDateStr,
    expected_next_start: expectedNextStart,
    expected_next_start_min: expectedNextStartMin,
    expected_next_start_max: expectedNextStartMax,
    ovulation_date: ovulationDate,
    fertile_window_start: fertileWindowStart,
    fertile_window_end: fertileWindowEnd,
    current_cycle_day: currentCycleDay,
    days_until_next_period: daysUntilNextPeriod,
    current_phase: currentPhase,
    phase_description: phaseDescription,
  };
}

/**
 * Detects an ovulation anchor from daily logs within the active cycle.
 * Priority: LH peak/high > BBT 3-over-6 thermal shift > fertile cervical mucus.
 */
export function detectOvulationFromLogs(
  cycleStartStr: string,
  logs: DailyLogSignal[]
): { ovulationDate: string | null; source: OvulationSource; confirmed: boolean } {
  const cycleLogs = logs
    .filter((l) => l.log_date >= cycleStartStr)
    .sort((a, b) => a.log_date.localeCompare(b.log_date));

  if (cycleLogs.length === 0) {
    return { ovulationDate: null, source: 'estimated', confirmed: false };
  }

  // 1. LH test surge (strongest prospective/near-term anchor)
  const lhPeak = cycleLogs.find((l) => l.lh_test === 'peak');
  if (lhPeak) {
    return {
      ovulationDate: addDays(lhPeak.log_date, 1),
      source: 'lh_test',
      confirmed: true,
    };
  }

  const lhHigh = cycleLogs.find((l) => l.lh_test === 'high');
  if (lhHigh) {
    return {
      ovulationDate: addDays(lhHigh.log_date, 2),
      source: 'lh_test',
      confirmed: false,
    };
  }

  // 2. BBT 3-over-6 rule (excluding fever/illness noise)
  const validBbtLogs = cycleLogs.filter((l) => {
    if (l.bbt_celsius === null || l.bbt_celsius === undefined) return false;
    const flags = Array.isArray(l.lifestyle_flags) ? l.lifestyle_flags : [];
    return !flags.includes('fever') && !flags.includes('illness');
  });

  if (validBbtLogs.length >= 9) {
    for (let i = 6; i <= validBbtLogs.length - 3; i++) {
      const baselineTemps = validBbtLogs
        .slice(i - 6, i)
        .map((l) => Number(l.bbt_celsius));
      const baselineMax = Math.max(...baselineTemps);
      const nextThree = validBbtLogs
        .slice(i, i + 3)
        .map((l) => Number(l.bbt_celsius));

      if (nextThree.every((temp) => temp >= baselineMax + 0.2)) {
        return {
          ovulationDate: validBbtLogs[i - 1].log_date,
          source: 'bbt',
          confirmed: true,
        };
      }
    }
  }

  // 3. Fertile cervical mucus (egg-white or watery)
  const fertileMucusLogs = cycleLogs.filter((l) => {
    const day = daysBetween(cycleStartStr, l.log_date) + 1;
    return (
      day >= 7 &&
      day <= 28 &&
      (l.cervical_mucus === 'egg_white' || l.cervical_mucus === 'watery')
    );
  });

  if (fertileMucusLogs.length > 0) {
    const peakMucus = fertileMucusLogs[fertileMucusLogs.length - 1];
    return {
      ovulationDate: peakMucus.log_date,
      source: 'cervical_mucus',
      confirmed: false,
    };
  }

  return { ovulationDate: null, source: 'estimated', confirmed: false };
}

/**
 * Computes recency-weighted adaptive cycle statistics and multi-signal assessment.
 */
export function assessCycle(params: {
  activeCycle: CycleHistoryItem;
  historicalCycles?: CycleHistoryItem[];
  logs?: DailyLogSignal[];
  profile?: UserCycleProfile | null;
  referenceDateStr?: string;
}): CycleAssessmentResult {
  const {
    activeCycle,
    historicalCycles = [],
    logs = [],
    profile = null,
    referenceDateStr = formatIsoDateUTC(new Date()),
  } = params;

  const priorCycleLength = clamp(profile?.typical_cycle_length || 28, 18, 60);
  const priorPeriodLength = clamp(profile?.typical_period_length || 5, 2, 10);
  const priorLutealLength = clamp(profile?.typical_luteal_length || 14, 10, 17);

  // Sort all cycles ascending by start_date to compute completed cycle lengths
  const sortedCycles = [...historicalCycles]
    .filter((c) => Boolean(c.start_date))
    .sort((a, b) => a.start_date.localeCompare(b.start_date));

  const completedLengths: number[] = [];
  const periodLengths: number[] = [];
  const lutealLengths: number[] = [];

  for (let i = 0; i < sortedCycles.length; i++) {
    const current = sortedCycles[i];
    if (current.period_length && current.period_length >= 2 && current.period_length <= 12) {
      periodLengths.push(current.period_length);
    } else if (current.end_date) {
      const pLen = daysBetween(current.start_date, current.end_date) + 1;
      if (pLen >= 2 && pLen <= 12) periodLengths.push(pLen);
    }

    if (current.luteal_length && current.luteal_length >= 9 && current.luteal_length <= 18) {
      lutealLengths.push(current.luteal_length);
    }

    if (current.is_outlier) continue;

    let cLen = current.cycle_length || null;
    if (!cLen && i < sortedCycles.length - 1) {
      cLen = daysBetween(current.start_date, sortedCycles[i + 1].start_date);
    }

    if (cLen && cLen >= 15 && cLen <= 90) {
      completedLengths.push(cLen);
    }
  }

  // Use up to 6 most recent completed cycles with recency weights
  const recentLengths = completedLengths.slice(-6);
  let cycleLengthUsed = priorCycleLength;

  if (recentLengths.length > 0) {
    let weightedSum = 0;
    let weightTotal = 0;
    recentLengths.forEach((len, idx) => {
      const weight = idx + 1; // linear recency weight: newest cycle gets highest weight
      weightedSum += len * weight;
      weightTotal += weight;
    });
    const historicalWeightedAvg = weightedSum / weightTotal;

    if (recentLengths.length < 3) {
      // Blend user's onboarding prior with early history
      const historyWeight = recentLengths.length === 1 ? 0.5 : 0.7;
      cycleLengthUsed = Math.round(
        historicalWeightedAvg * historyWeight + priorCycleLength * (1 - historyWeight)
      );
    } else {
      cycleLengthUsed = Math.round(historicalWeightedAvg);
    }
  }

  const periodLengthUsed =
    periodLengths.length > 0
      ? Math.round(periodLengths.slice(-6).reduce((a, b) => a + b, 0) / Math.min(6, periodLengths.length))
      : priorPeriodLength;

  const lutealLengthUsed =
    lutealLengths.length > 0
      ? Math.round(lutealLengths.slice(-6).reduce((a, b) => a + b, 0) / Math.min(6, lutealLengths.length))
      : priorLutealLength;

  // Compute variability (standard deviation)
  let variabilityDays: number | null = null;
  let regularityStatus: RegularityStatus = 'insufficient_data';

  if (recentLengths.length >= 2) {
    const mean = recentLengths.reduce((a, b) => a + b, 0) / recentLengths.length;
    const variance =
      recentLengths.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) /
      recentLengths.length;
    variabilityDays = Number(Math.sqrt(variance).toFixed(1));

    const currentYear = new Date().getUTCFullYear();
    const isTeen = profile?.birth_year ? currentYear - profile.birth_year < 20 : false;
    const minNormal = 21;
    const maxNormal = isTeen ? 45 : 35;
    const allInNormalRange = recentLengths.every((l) => l >= minNormal && l <= maxNormal);

    if (variabilityDays <= 2.5 && allInNormalRange) {
      regularityStatus = 'regular';
    } else if (variabilityDays <= 5) {
      regularityStatus = 'slightly_irregular';
    } else {
      regularityStatus = 'irregular';
    }
  } else if (profile?.cycles_are_regular === false) {
    regularityStatus = 'irregular';
  }

  // Check active cycle logs for ovulation anchors
  const ovulationSignal = detectOvulationFromLogs(activeCycle.start_date, logs);
  let ovulationDateOverride = activeCycle.ovulation_date || ovulationSignal.ovulationDate;
  let ovulationSource: OvulationSource = activeCycle.ovulation_date
    ? 'lh_test'
    : ovulationSignal.source;
  const ovulationConfirmed = Boolean(activeCycle.ovulation_date) || ovulationSignal.confirmed;

  // Recalibrate expected cycle length if ovulation was detected in active cycle
  if (ovulationDateOverride) {
    const observedFollicular = daysBetween(activeCycle.start_date, ovulationDateOverride);
    if (observedFollicular >= 7 && observedFollicular <= 45) {
      cycleLengthUsed = clamp(observedFollicular + lutealLengthUsed, 18, 65);
    }
  }

  // Determine confidence level and prediction window width
  let confidenceLevel: ConfidenceLevel = 'medium';
  let predictionWindowDays = 3;

  if (ovulationConfirmed) {
    confidenceLevel = 'high';
    predictionWindowDays = 1;
  } else if (regularityStatus === 'regular' && recentLengths.length >= 3) {
    confidenceLevel = 'high';
    predictionWindowDays = 1;
  } else if (regularityStatus === 'slightly_irregular' || recentLengths.length >= 1) {
    confidenceLevel = 'medium';
    predictionWindowDays = 2;
  } else if (regularityStatus === 'irregular') {
    confidenceLevel = 'low';
    predictionWindowDays = Math.min(6, Math.max(4, Math.ceil(variabilityDays || 4)));
  } else {
    confidenceLevel = 'low';
    predictionWindowDays = 3;
  }

  const prediction = calculateCyclePrediction(
    activeCycle.start_date,
    cycleLengthUsed,
    referenceDateStr,
    periodLengthUsed,
    ovulationDateOverride,
    predictionWindowDays
  );

  // Build actionable, non-diagnostic insights
  const insights: CycleInsight[] = [];

  if (ovulationConfirmed && ovulationDateOverride) {
    insights.push({
      type: 'pattern',
      code: 'ovulation_recalibrated',
      message: `Ovulation detected via ${
        ovulationSource === 'lh_test' ? 'LH surge' : 'BBT shift'
      } (${ovulationDateOverride}). Next period prediction recalibrated using your ~${lutealLengthUsed}-day luteal phase.`,
    });
  }

  if (regularityStatus === 'irregular') {
    insights.push({
      type: 'attention',
      code: 'irregular_variability',
      message:
        'Your recent cycle lengths vary noticeably. Logging LH tests, cervical mucus, or BBT helps narrow your fertile and period windows.',
    });
  }

  const hormonalMethods = ['pill', 'iud_hormonal', 'implant', 'patch_ring'];
  if (profile?.contraception_type && hormonalMethods.includes(profile.contraception_type)) {
    insights.push({
      type: 'info',
      code: 'hormonal_contraception',
      message:
        'Hormonal contraception can suppress ovulation and alter bleeding patterns; predictions reflect withdrawal/scheduled patterns rather than natural ovulation.',
    });
  }

  const activeLogs = logs.filter((l) => l.log_date >= activeCycle.start_date);
  const heavyPainLogs = activeLogs.filter(
    (l) => (l.pain_level ?? 0) >= 7 || l.flow_intensity === 'heavy'
  );
  if (heavyPainLogs.length >= 2) {
    insights.push({
      type: 'attention',
      code: 'heavy_flow_or_pain',
      message:
        'Multiple days of heavy flow or high pain were logged this cycle. Consider sharing these logs with a healthcare provider if symptoms interfere with daily life.',
    });
  }

  const stressOrIllnessLogs = activeLogs.filter((l) => {
    const flags = Array.isArray(l.lifestyle_flags) ? l.lifestyle_flags : [];
    return (l.stress_level ?? 0) >= 4 || flags.includes('illness') || flags.includes('fever');
  });
  if (stressOrIllnessLogs.length >= 2) {
    insights.push({
      type: 'info',
      code: 'lifestyle_shift_possible',
      message:
        'High stress or illness logged recently can temporarily delay ovulation and shift your next period by a few days.',
    });
  }

  return {
    prediction,
    cycle_length_used: cycleLengthUsed,
    period_length_used: periodLengthUsed,
    luteal_length_used: lutealLengthUsed,
    ovulation_confirmed: ovulationConfirmed,
    ovulation_source: ovulationSource,
    regularity_status: regularityStatus,
    cycle_variability_days: variabilityDays,
    confidence_level: confidenceLevel,
    prediction_window_days: predictionWindowDays,
    completed_cycles_count: completedLengths.length,
    insights,
  };
}
