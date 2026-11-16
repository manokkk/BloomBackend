export type CyclePhase = 'Menstrual' | 'Follicular' | 'Ovulation' | 'Luteal';

export interface CyclePredictionResult {
  start_date: string;
  expected_next_start: string;
  ovulation_date: string;
  fertile_window_start: string;
  fertile_window_end: string;
  current_cycle_day: number;
  days_until_next_period: number;
  current_phase: CyclePhase;
  phase_description: string;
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
 * Calculates expected next start date and reproductive phase metadata
 * based on a standard 28-day cycle (expandable for dynamic cycle length).
 */
export function calculateCyclePrediction(
  startDateStr: string,
  cycleLengthDays: number = 28,
  referenceDateStr: string = formatIsoDateUTC(new Date())
): CyclePredictionResult {
  const expectedNextStart = addDays(startDateStr, cycleLengthDays);
  // Luteal phase is typically ~14 days prior to next expected period
  const ovulationOffset = cycleLengthDays - 14;
  const ovulationDate = addDays(startDateStr, ovulationOffset);
  const fertileWindowStart = addDays(ovulationDate, -5);
  const fertileWindowEnd = addDays(ovulationDate, 1);

  const startMs = parseIsoDateUTC(startDateStr).getTime();
  const refMs = parseIsoDateUTC(referenceDateStr).getTime();
  const nextMs = parseIsoDateUTC(expectedNextStart).getTime();

  const rawDayDiff = Math.floor((refMs - startMs) / (1000 * 60 * 60 * 24));
  const currentCycleDay = rawDayDiff >= 0 ? (rawDayDiff % cycleLengthDays) + 1 : 1;
  const daysUntilNextPeriod = Math.max(
    0,
    Math.ceil((nextMs - refMs) / (1000 * 60 * 60 * 24))
  );

  let currentPhase: CyclePhase = 'Follicular';
  let phaseDescription = 'Rising estrogen levels support renewed energy and focus.';

  if (currentCycleDay >= 1 && currentCycleDay <= 5) {
    currentPhase = 'Menstrual';
    phaseDescription = 'Uterine lining shedding. Prioritize warmth, rest, and gentle hydration.';
  } else if (currentCycleDay >= 6 && currentCycleDay <= 12) {
    currentPhase = 'Follicular';
    phaseDescription = 'Estrogen rises as follicles mature. High energy and cognitive clarity.';
  } else if (currentCycleDay >= 13 && currentCycleDay <= 16) {
    currentPhase = 'Ovulation';
    phaseDescription = 'Peak fertility window. Luteinizing hormone surge triggers egg release.';
  } else {
    currentPhase = 'Luteal';
    phaseDescription = 'Progesterone dominance. Focus on grounding nutrition and restorative sleep.';
  }

  return {
    start_date: startDateStr,
    expected_next_start: expectedNextStart,
    ovulation_date: ovulationDate,
    fertile_window_start: fertileWindowStart,
    fertile_window_end: fertileWindowEnd,
    current_cycle_day: currentCycleDay,
    days_until_next_period: daysUntilNextPeriod,
    current_phase: currentPhase,
    phase_description: phaseDescription,
  };
}

