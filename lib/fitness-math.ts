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
  | '3d_full_body'
  | '4d_upper_lower'
  | '5d_hybrid'
  | '6d_ppl_2x'
  | 'bro_split'
  | 'custom';

export interface SplitSelection {
  key: SplitTemplateKey;
  label: string;
  days_per_week: number;
  day_labels: string[];
}

export function selectWorkoutSplit(
  daysPerWeek: number,
  goal: FitnessGoal,
  experience: FitnessExperience,
  preferredSplit?: string | null
): SplitSelection {
  const days = Math.min(7, Math.max(1, Math.round(daysPerWeek || 4)));

  if (preferredSplit === 'bro_split') {
    return {
      key: 'bro_split',
      label: '5-Day Bro Split',
      days_per_week: 5,
      day_labels: ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs'],
    };
  }
  if (preferredSplit === 'custom') {
    return {
      key: 'custom',
      label: `${days}-Day Custom Split`,
      days_per_week: days,
      day_labels: Array.from({ length: days }, (_, i) => `Day ${i + 1}`),
    };
  }

  if (days <= 3) {
    return {
      key: '3d_full_body',
      label: '3-Day Full Body',
      days_per_week: 3,
      day_labels: ['Full Body A', 'Full Body B', 'Full Body C'],
    };
  }
  if (days === 4) {
    return {
      key: '4d_upper_lower',
      label: '4-Day Upper / Lower',
      days_per_week: 4,
      day_labels: ['Upper A', 'Lower A', 'Upper B', 'Lower B'],
    };
  }
  if (days === 5) {
    return {
      key: '5d_hybrid',
      label: goal === 'bodybuilding' && experience === 'advanced' ? '5-Day Bro Split' : '5-Day Upper/Lower + PPL Hybrid',
      days_per_week: 5,
      day_labels:
        goal === 'bodybuilding' && experience === 'advanced'
          ? ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs']
          : ['Push', 'Pull', 'Legs', 'Upper', 'Lower'],
    };
  }
  return {
    key: '6d_ppl_2x',
    label: '6-Day Push / Pull / Legs (2x)',
    days_per_week: 6,
    day_labels: ['Push A', 'Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B'],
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
}

export interface ProgressionRecommendation {
  action: 'increase_weight' | 'add_reps' | 'hold' | 'deload';
  next_weight_kg: number;
  target_reps: number;
  reason: string;
}

/**
 * Deterministic double-progression recommender.
 */
export function recommendDoubleProgression(
  lastWorkingSets: WorkingSetSample[],
  repMin: number,
  repMax: number,
  incrementKg = 2.5,
  targetRir = 2
): ProgressionRecommendation {
  if (!lastWorkingSets || lastWorkingSets.length === 0) {
    return {
      action: 'hold',
      next_weight_kg: 0,
      target_reps: repMin,
      reason: 'No previous working sets recorded yet.',
    };
  }

  const avgWeight =
    lastWorkingSets.reduce((s, x) => s + Number(x.weight_kg || 0), 0) / lastWorkingSets.length;
  const roundedWeight = Math.round(avgWeight * 2) / 2;
  const minRepsHit = Math.min(...lastWorkingSets.map((s) => Number(s.reps || 0)));
  const avgReps = Math.round(
    lastWorkingSets.reduce((s, x) => s + Number(x.reps || 0), 0) / lastWorkingSets.length
  );
  const rirOk = lastWorkingSets.every((s) => s.rir === undefined || s.rir === null || s.rir >= targetRir - 1);

  if (minRepsHit >= repMax && rirOk) {
    const nextW = Math.round((roundedWeight + incrementKg) * 2) / 2;
    return {
      action: 'increase_weight',
      next_weight_kg: nextW,
      target_reps: repMin,
      reason: `All sets hit ${repMax}+ reps. Progress +${incrementKg} kg to ${nextW} kg × ${repMin}.`,
    };
  }

  if (minRepsHit >= repMin) {
    const nextReps = Math.min(repMax, avgReps + 1);
    return {
      action: 'add_reps',
      next_weight_kg: roundedWeight,
      target_reps: nextReps,
      reason: `Keep ${roundedWeight} kg and aim for ${nextReps} reps across sets.`,
    };
  }

  if (minRepsHit < Math.max(1, repMin - 2)) {
    const deloadW = Math.max(0, Math.round((roundedWeight - incrementKg) * 2) / 2);
    return {
      action: 'deload',
      next_weight_kg: deloadW,
      target_reps: repMin,
      reason: `Missed target floor (${minRepsHit} < ${repMin}). Reset to ${deloadW} kg × ${repMin}.`,
    };
  }

  return {
    action: 'hold',
    next_weight_kg: roundedWeight,
    target_reps: repMin,
    reason: `Hold ${roundedWeight} kg until all sets reach ${repMin} reps cleanly.`,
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
