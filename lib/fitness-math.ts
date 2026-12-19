/**
 * Pure deterministic fitness & nutrition math engine (zero AI).
 * Used by /api/member/pro/profile, workout progression, and nutrition planners.
 */

export type FitnessGoal =
  | 'bodybuilding'
  | 'muscle_gain'
  | 'powerlifting'
  | 'strength'
  | 'fat_loss';

export type FitnessExperience = 'beginner' | 'intermediate' | 'advanced';
export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
export type Gender = 'male' | 'female' | 'other';

export interface NutritionProfileInput {
  weight_kg: number;
  height_cm: number;
  age: number;
  gender: Gender;
  activity_level: ActivityLevel;
  goal: FitnessGoal;
}

export interface NutritionTargetsResult {
  bmr: number;
  tdee: number;
  target_calories: number;
  target_protein_g: number;
  target_carbs_g: number;
  target_fats_g: number;
  water_target_ml: number;
  explanation: string;
}

const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

/**
 * Mifflin-St Jeor BMR + TDEE + Goal adjustment with clinical calorie floors.
 * - Female floor: 1,200 kcal
 * - Male / other floor: 1,500 kcal
 * - Protein: 1.6-2.2 g/kg based on goal
 * - Fat: 20-30% of target calories
 * - Carbs: remainder of target calories
 */
export function calculateNutritionTargets(
  profile: NutritionProfileInput
): NutritionTargetsResult {
  const weight = Math.max(30, Math.min(300, Number(profile.weight_kg) || 70));
  const height = Math.max(100, Math.min(250, Number(profile.height_cm) || 170));
  const age = Math.max(13, Math.min(100, Number(profile.age) || 25));

  const genderOffset = profile.gender === 'female' ? -161 : 5;
  const rawBmr = 10 * weight + 6.25 * height - 5 * age + genderOffset;
  const bmr = Math.round(rawBmr);

  const multiplier = ACTIVITY_MULTIPLIERS[profile.activity_level] ?? 1.55;
  const tdee = Math.round(bmr * multiplier);

  let goalDelta = 0;
  let proteinPerKg = 1.8;
  let fatShare = 0.25;
  let goalLabel = 'Maintenance';

  if (profile.goal === 'fat_loss') {
    goalDelta = -450;
    proteinPerKg = 2.1;
    fatShare = 0.25;
    goalLabel = 'Fat Loss (-450 kcal deficit)';
  } else if (profile.goal === 'muscle_gain' || profile.goal === 'bodybuilding') {
    goalDelta = 300;
    proteinPerKg = 2.0;
    fatShare = 0.23;
    goalLabel = 'Hypertrophy (+300 kcal surplus)';
  } else if (profile.goal === 'powerlifting' || profile.goal === 'strength') {
    goalDelta = 150;
    proteinPerKg = 1.8;
    fatShare = 0.28;
    goalLabel = 'Strength (+150 kcal)';
  }

  const safetyFloor = profile.gender === 'female' ? 1200 : 1500;
  const targetCalories = Math.max(safetyFloor, Math.round((tdee + goalDelta) / 10) * 10);

  const targetProteinG = Math.round(weight * proteinPerKg);
  const targetFatsG = Math.max(35, Math.round((targetCalories * fatShare) / 9));
  const remainingCalories = Math.max(0, targetCalories - targetProteinG * 4 - targetFatsG * 9);
  const targetCarbsG = Math.max(50, Math.round(remainingCalories / 4));
  const waterTargetMl = Math.min(5000, Math.max(2200, Math.round((weight * 38) / 100) * 100));

  const explanation =
    `Mifflin-St Jeor BMR = ${bmr} kcal (${weight}kg, ${height}cm, ${age}y, ${profile.gender}). ` +
    `TDEE = ${tdee} kcal (${profile.activity_level} ×${multiplier}). ` +
    `${goalLabel} → ${targetCalories} kcal/day (floor ${safetyFloor} kcal). ` +
    `Macros: ${targetProteinG}g protein (${proteinPerKg}g/kg), ${targetFatsG}g fats (${Math.round(fatShare * 100)}%), ${targetCarbsG}g carbs.`;

  return {
    bmr,
    tdee,
    target_calories: targetCalories,
    target_protein_g: targetProteinG,
    target_carbs_g: targetCarbsG,
    target_fats_g: targetFatsG,
    water_target_ml: waterTargetMl,
    explanation,
  };
}

export type SplitTemplateKey =
  | 'full_body'
  | 'upper_lower'
  | 'ppl'
  | 'bro_split'
  | 'arnold_split'
  | 'custom';

export interface SplitSelection {
  key: SplitTemplateKey;
  label: string;
  days_per_week: number;
  day_labels: string[];
  trainer_note: string;
}

const CUSTOM_FOCUS_LABELS: Record<string, string> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  arms: 'Arms',
  legs: 'Legs',
  upper: 'Upper',
  lower: 'Lower',
  full_body: 'Full Body A',
  push: 'Push',
  pull: 'Pull',
};

export function selectWorkoutSplit(
  daysPerWeek: number,
  goal: FitnessGoal,
  experience: FitnessExperience,
  preferredSplit?: string | null,
  customDayFocuses?: string[] | null
): SplitSelection {
  const days = Math.min(7, Math.max(1, Math.round(daysPerWeek || 4)));
  const pref = (preferredSplit ?? 'auto').trim().toLowerCase();
  const goalLabel = goal.replace('_', ' ');

  if (pref === 'full_body') {
    return {
      key: 'full_body',
      label: '3-Day Full Body',
      days_per_week: 3,
      day_labels: ['Full Body A', 'Full Body B', 'Full Body C'],
      trainer_note: `High-frequency 3-day Full Body hits every muscle 3×/week — ideal for ${goalLabel} with recovery days between sessions.`,
    };
  }

  if (pref === 'upper_lower') {
    return {
      key: 'upper_lower',
      label: '4-Day Upper / Lower',
      days_per_week: 4,
      day_labels: ['Upper A', 'Lower A', 'Upper B', 'Lower B'],
      trainer_note: `4-day Upper / Lower balances compound strength and hypertrophy volume with 2×/week muscle frequency for ${goalLabel}.`,
    };
  }

  if (pref === 'ppl') {
    if (days <= 4) {
      return {
        key: 'ppl',
        label: '3-Day Push / Pull / Legs',
        days_per_week: 3,
        day_labels: ['Push', 'Pull', 'Legs'],
        trainer_note: `3-day PPL groups synergistic movement patterns cleanly for focused ${goalLabel} sessions.`,
      };
    }
    return {
      key: 'ppl',
      label: '6-Day Push / Pull / Legs (2x)',
      days_per_week: 6,
      day_labels: ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B'],
      trainer_note: `6-day PPL × 2 maximizes weekly volume and 2× frequency for ${goalLabel}.`,
    };
  }

  if (pref === 'bro_split') {
    return {
      key: 'bro_split',
      label: '5-Day Bro Split',
      days_per_week: 5,
      day_labels: ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs'],
      trainer_note: `5-day Bro Split dedicates each session to one primary muscle group for deep hypertrophy focus.`,
    };
  }

  if (pref === 'arnold_split') {
    return {
      key: 'arnold_split',
      label: '6-Day Arnold Split',
      days_per_week: 6,
      day_labels: [
        'Chest & Back A',
        'Shoulders & Arms A',
        'Legs A',
        'Chest & Back B',
        'Shoulders & Arms B',
        'Legs B',
      ],
      trainer_note: `6-day Arnold Split pairs antagonist Chest & Back and Shoulders & Arms 2×/week for high-density hypertrophy.`,
    };
  }

  if (pref === 'custom') {
    const labels =
      Array.isArray(customDayFocuses) && customDayFocuses.length > 0
        ? customDayFocuses.slice(0, 7).map((f, i) => CUSTOM_FOCUS_LABELS[f.toLowerCase()] ?? `Day ${i + 1}`)
        : Array.from({ length: days }, (_, i) =>
            ['Push', 'Pull', 'Legs', 'Upper', 'Lower', 'Full Body A', 'Arms'][i % 7]
          );
    return {
      key: 'custom',
      label: `${labels.length}-Day Custom Split`,
      days_per_week: labels.length,
      day_labels: labels,
      trainer_note: `Custom ${labels.length}-day hybrid split tailored to your selected muscle priorities.`,
    };
  }

  // Auto (Recommended) based on daysPerWeek + goal + experience
  if (days <= 3) {
    return {
      key: 'full_body',
      label: '3-Day Full Body',
      days_per_week: 3,
      day_labels: ['Full Body A', 'Full Body B', 'Full Body C'],
      trainer_note: `Recommended: 3-day Full Body gives ${experience} lifters 3×/week stimulus for ${goalLabel} in 3 sessions.`,
    };
  }
  if (days === 4) {
    return {
      key: 'upper_lower',
      label: '4-Day Upper / Lower',
      days_per_week: 4,
      day_labels: ['Upper A', 'Lower A', 'Upper B', 'Lower B'],
      trainer_note: `Recommended: 4-day Upper / Lower hits every muscle 2×/week with optimal recovery for ${goalLabel}.`,
    };
  }
  if (days === 5) {
    if (goal === 'bodybuilding' && experience === 'advanced') {
      return {
        key: 'bro_split',
        label: '5-Day Bro Split',
        days_per_week: 5,
        day_labels: ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs'],
        trainer_note: `Recommended: 5-day Bro Split gives advanced bodybuilders dedicated single-muscle volume.`,
      };
    }
    return {
      key: 'custom',
      label: '5-Day PPL + Upper / Lower',
      days_per_week: 5,
      day_labels: ['Push', 'Pull', 'Legs', 'Upper', 'Lower'],
      trainer_note: `Recommended: 5-day PPL + Upper/Lower hits every muscle 2×/week across 5 sessions for ${goalLabel}.`,
    };
  }
  return {
    key: 'ppl',
    label: '6-Day Push / Pull / Legs (2x)',
    days_per_week: 6,
    day_labels: ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B'],
    trainer_note: `Recommended: 6-day PPL × 2 delivers peak weekly volume for ${goalLabel}.`,
  };
}

/** Epley 1RM estimate: weight * (1 + reps / 30). */
export function calculateEpley1RM(weightKg: number, reps: number): number {
  const w = Math.max(0, Number(weightKg) || 0);
  const r = Math.max(0, Math.round(Number(reps) || 0));
  if (w === 0 || r === 0) return 0;
  if (r === 1) return Math.round(w * 10) / 10;
  return Math.round(w * (1 + r / 30) * 10) / 10;
}

export interface WorkingSetSample {
  weight_kg: number;
  reps: number;
  rir?: number | null;
  is_warmup?: boolean | null;
}

export interface ProgressionRecommendation {
  action: 'increase_weight' | 'add_reps' | 'hold' | 'deload';
  next_weight_kg: number;
  target_reps: number;
  reason: string;
}

export interface DoubleProgressionOptions {
  targetSets?: number;
  deloadRequested?: boolean;
}

/**
 * Deterministic double-progression recommender.
 * - Excludes warm-up sets.
 * - Anchors on the top working weight (never averages down below a successful working weight).
 * - Rule 1: If all required working sets at topWeight hit >= repMax (and RIR OK), increase by incrementKg and reset to repMin.
 * - Rule 2: Otherwise maintain topWeight and push reps toward repMax.
 * - Rule 3: Never lower working weight unless deloadRequested === true.
 */
export function recommendDoubleProgression(
  lastWorkingSets: WorkingSetSample[],
  repMin: number,
  repMax: number,
  incrementKg = 2.5,
  targetRir = 2,
  options?: DoubleProgressionOptions
): ProgressionRecommendation {
  const working = (lastWorkingSets ?? []).filter(
    (s) => !s.is_warmup && Number(s.reps) > 0 && Number(s.weight_kg) >= 0
  );

  if (working.length === 0) {
    return {
      action: 'hold',
      next_weight_kg: 0,
      target_reps: repMin,
      reason: 'No previous working sets recorded yet.',
    };
  }

  const topWeight = Math.max(...working.map((s) => Number(s.weight_kg)));
  const setsAtTop = working.filter((s) => Number(s.weight_kg) >= topWeight);
  const requiredSets = Math.max(1, options?.targetSets ?? working.length);
  const minRepsAtTop = Math.min(...setsAtTop.map((s) => Number(s.reps)));
  const rirOk = setsAtTop.every(
    (s) => s.rir === undefined || s.rir === null || s.rir >= targetRir - 1
  );

  if (options?.deloadRequested) {
    const deloadWeight = Math.max(
      0,
      Math.round((topWeight * 0.9) / Math.max(0.5, incrementKg)) * Math.max(0.5, incrementKg)
    );
    return {
      action: 'deload',
      next_weight_kg: deloadWeight,
      target_reps: repMin,
      reason: `Deload requested: reduce to ${deloadWeight} kg × ${repMin} reps to recover.`,
    };
  }

  if (setsAtTop.length >= requiredSets && minRepsAtTop >= repMax && rirOk) {
    const nextW = Math.round((topWeight + incrementKg) * 4) / 4;
    return {
      action: 'increase_weight',
      next_weight_kg: nextW,
      target_reps: repMin,
      reason: `Increase to ${nextW} kg and aim for ${repMin} reps.`,
    };
  }

  const nextReps = Math.min(repMax, Math.max(repMin, minRepsAtTop + 1));
  return {
    action: 'add_reps',
    next_weight_kg: topWeight,
    target_reps: nextReps,
    reason: `Keep ${topWeight} kg and aim for ${nextReps} reps across sets.`,
  };
}

/** 7-day exponential moving average for body weight (alpha = 0.25). */
export function updateWeightEMA(prevEma: number | null | undefined, newWeightKg: number): number {
  const w = Number(newWeightKg);
  if (!Number.isFinite(w) || w <= 0) return 0;
  if (prevEma === null || prevEma === undefined || !Number.isFinite(prevEma) || prevEma <= 0) {
    return Math.round(w * 100) / 100;
  }
  const alpha = 0.25;
  return Math.round((alpha * w + (1 - alpha) * prevEma) * 100) / 100;
}
