import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';

type WorkoutGoal = 'bodybuilding' | 'muscle_gain' | 'powerlifting' | 'strength' | 'fat_loss';
type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced';

interface GeneratedExercise {
  name: string;
  sets: number;
  reps: string;
  suggested_load: string;
  rest_seconds: number;
}

interface GeneratedDay {
  day: string;
  focus: string;
  exercises: GeneratedExercise[];
}

interface GeneratedWorkoutPlan {
  split_name: string;
  summary: string;
  days: GeneratedDay[];
}

const VALID_GOALS = new Set<WorkoutGoal>([
  'bodybuilding',
  'muscle_gain',
  'powerlifting',
  'strength',
  'fat_loss',
]);
const VALID_EXPERIENCE = new Set<ExperienceLevel>(['beginner', 'intermediate', 'advanced']);

function buildDeterministicWorkout(
  goal: WorkoutGoal,
  experience: ExperienceLevel,
  daysPerWeek: number,
  weightKg: number
): GeneratedWorkoutPlan {
  const isStrength = goal === 'powerlifting' || goal === 'strength';
  const isFatLoss = goal === 'fat_loss';
  const sets = experience === 'beginner' ? 3 : isStrength ? 4 : 4;
  const mainReps = isStrength ? '3-5' : isFatLoss ? '12-15' : '8-12';
  const accReps = isStrength ? '6-8' : isFatLoss ? '12-15' : '10-12';
  const mainRest = isStrength ? 180 : isFatLoss ? 60 : 90;
  const accRest = isStrength ? 120 : isFatLoss ? 45 : 75;
  const benchStart = Math.max(20, Math.round((weightKg * (experience === 'beginner' ? 0.5 : 0.75)) / 2.5) * 2.5);
  const squatStart = Math.max(20, Math.round((weightKg * (experience === 'beginner' ? 0.7 : 1.0)) / 2.5) * 2.5);
  const deadStart = Math.max(30, Math.round((weightKg * (experience === 'beginner' ? 0.85 : 1.25)) / 2.5) * 2.5);

  const pushDay: GeneratedDay = {
    day: 'Day 1',
    focus: 'Push (Chest, Shoulders, Triceps)',
    exercises: [
      { name: 'Barbell Bench Press', sets, reps: mainReps, suggested_load: `${benchStart} kg · RPE 8`, rest_seconds: mainRest },
      { name: 'Incline Dumbbell Press', sets: 3, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Overhead Shoulder Press', sets: 3, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Lateral Raises', sets: 3, reps: '12-15', suggested_load: 'Controlled tempo', rest_seconds: 60 },
      { name: 'Tricep Rope Pushdown', sets: 3, reps: '12-15', suggested_load: 'RPE 8-9', rest_seconds: 60 },
    ],
  };

  const pullDay: GeneratedDay = {
    day: 'Day 2',
    focus: 'Pull (Back, Rear Delts, Biceps)',
    exercises: [
      { name: isStrength ? 'Barbell Deadlift' : 'Lat Pulldown / Pull-Ups', sets, reps: mainReps, suggested_load: isStrength ? `${deadStart} kg · RPE 8` : 'RPE 8', rest_seconds: mainRest },
      { name: 'Barbell / T-Bar Row', sets, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Seated Cable Row', sets: 3, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Face Pulls', sets: 3, reps: '15', suggested_load: 'Light-moderate', rest_seconds: 60 },
      { name: 'Dumbbell Bicep Curls', sets: 3, reps: '10-12', suggested_load: 'RPE 8-9', rest_seconds: 60 },
    ],
  };

  const legsDay: GeneratedDay = {
    day: 'Day 3',
    focus: 'Legs & Core',
    exercises: [
      { name: 'Barbell Back Squat', sets, reps: mainReps, suggested_load: `${squatStart} kg · RPE 8`, rest_seconds: mainRest },
      { name: 'Romanian Deadlift', sets: 3, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Leg Press', sets: 3, reps: '10-12', suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Standing Calf Raises', sets: 3, reps: '15', suggested_load: 'Full stretch', rest_seconds: 60 },
      { name: 'Hanging Leg Raises', sets: 3, reps: '12-15', suggested_load: 'Bodyweight', rest_seconds: 60 },
    ],
  };

  const upperDay: GeneratedDay = {
    day: 'Day 4',
    focus: 'Upper Body Strength & Hypertrophy',
    exercises: [
      { name: 'Flat Dumbbell Press', sets, reps: accReps, suggested_load: 'RPE 8', rest_seconds: mainRest },
      { name: 'Chest-Supported Row', sets, reps: accReps, suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Seated Dumbbell Shoulder Press', sets: 3, reps: '10-12', suggested_load: 'RPE 8', rest_seconds: accRest },
      { name: 'Cable Flyes', sets: 3, reps: '12-15', suggested_load: 'Squeeze 1s', rest_seconds: 60 },
      { name: 'Hammer Curls', sets: 3, reps: '10-12', suggested_load: 'RPE 8-9', rest_seconds: 60 },
    ],
  };

  const lowerCondDay: GeneratedDay = {
    day: daysPerWeek >= 5 ? 'Day 5' : 'Day 4',
    focus: isFatLoss ? 'Lower + Conditioning' : 'Lower Body Volume',
    exercises: [
      { name: 'Front Squat / Goblet Squat', sets: 3, reps: accReps, suggested_load: 'RPE 7-8', rest_seconds: mainRest },
      { name: 'Walking Lunges', sets: 3, reps: '12 each leg', suggested_load: 'Dumbbells', rest_seconds: accRest },
      { name: 'Hamstring Leg Curl', sets: 3, reps: '12-15', suggested_load: 'RPE 8', rest_seconds: 60 },
      { name: isFatLoss ? 'Incline Treadmill Walk / Sled' : 'Plank Hold', sets: 3, reps: isFatLoss ? '15 min' : '60 sec', suggested_load: 'Steady pace', rest_seconds: 60 },
    ],
  };

  let days: GeneratedDay[];
  let splitName: string;
  if (daysPerWeek <= 3) {
    splitName = '3-Day Push / Pull / Legs';
    days = [pushDay, pullDay, legsDay].slice(0, Math.max(1, daysPerWeek));
  } else if (daysPerWeek === 4) {
    splitName = '4-Day Upper / Lower + PPL Hybrid';
    days = [pushDay, pullDay, legsDay, upperDay];
  } else if (daysPerWeek === 5) {
    splitName = '5-Day PPL + Upper / Lower';
    days = [pushDay, pullDay, legsDay, upperDay, lowerCondDay];
  } else {
    splitName = '6-Day Push / Pull / Legs (2x)';
    days = [
      pushDay,
      pullDay,
      legsDay,
      { ...pushDay, day: 'Day 4', focus: 'Push B (Hypertrophy)' },
      { ...pullDay, day: 'Day 5', focus: 'Pull B (Thickness & Arms)' },
      { ...legsDay, day: 'Day 6', focus: 'Legs B (Posterior Chain)' },
    ].slice(0, daysPerWeek);
  }

  return {
    split_name: splitName,
    summary: `${daysPerWeek} days/week ${goal.replace('_', ' ')} program tailored for ${experience} (${weightKg} kg).`,
    days,
  };
}

async function generateWithGemini(
  goal: WorkoutGoal,
  experience: ExperienceLevel,
  daysPerWeek: number,
  weightKg: number,
  heightCm: number
): Promise<GeneratedWorkoutPlan | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const prompt = `Create a ${daysPerWeek}-day/week gym workout split in strict JSON (no markdown) for:
- Goal: ${goal}
- Experience: ${experience}
- Body weight: ${weightKg} kg, Height: ${heightCm} cm
JSON schema:
{"split_name":"string","summary":"string","days":[{"day":"Day 1","focus":"string","exercises":[{"name":"string","sets":3,"reps":"8-12","suggested_load":"RPE 8","rest_seconds":90}]}]}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
        }),
      }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    const parsed = JSON.parse(text) as Partial<GeneratedWorkoutPlan>;
    if (!parsed.split_name || !Array.isArray(parsed.days) || parsed.days.length === 0) {
      return null;
    }
    return {
      split_name: String(parsed.split_name),
      summary: String(parsed.summary ?? ''),
      days: parsed.days.slice(0, 7).map((d, idx) => ({
        day: String(d.day ?? `Day ${idx + 1}`),
        focus: String(d.focus ?? 'Training'),
        exercises: Array.isArray(d.exercises)
          ? d.exercises.slice(0, 10).map((ex) => ({
              name: String(ex.name ?? 'Exercise'),
              sets: Math.min(8, Math.max(1, Number(ex.sets) || 3)),
              reps: String(ex.reps ?? '8-12'),
              suggested_load: String(ex.suggested_load ?? 'RPE 8'),
              rest_seconds: Math.min(300, Math.max(30, Number(ex.rest_seconds) || 90)),
            }))
          : [],
      })),
    };
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const ctx = await resolveMemberContext(
    request,
    url.searchParams.get('tenant_id'),
    url.searchParams.get('member_id')
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const [{ data: plan }, { data: profile }] = await Promise.all([
    supabaseAdmin
      .from('member_workout_plans')
      .select('id, goal, split_name, plan_json, created_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
  ]);

  return NextResponse.json({ ok: true, plan: plan ?? null, profile: profile ?? null });
}

export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const ctx = await resolveMemberContext(
    request,
    body.tenant_id ?? body.tenantId,
    body.member_id ?? body.memberId
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const goalRaw = String(body.goal ?? 'muscle_gain').trim().toLowerCase() as WorkoutGoal;
  const goal: WorkoutGoal = VALID_GOALS.has(goalRaw) ? goalRaw : 'muscle_gain';

  const expRaw = String(body.experience ?? 'intermediate').trim().toLowerCase() as ExperienceLevel;
  const experience: ExperienceLevel = VALID_EXPERIENCE.has(expRaw) ? expRaw : 'intermediate';

  const daysPerWeek = Math.min(7, Math.max(1, Number.parseInt(String(body.days_per_week ?? '4'), 10) || 4));
  const weightKg = Number(body.weight_kg);
  const heightCm = Number(body.height_cm);

  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    return badRequest('weight_kg must be between 25 and 300.');
  }
  const safeHeight = Number.isFinite(heightCm) && heightCm >= 100 && heightCm <= 250 ? heightCm : 170;

  await supabaseAdmin.from('member_fitness_profiles').upsert(
    {
      member_id: ctx.memberId,
      tenant_id: ctx.tenantId,
      weight_kg: weightKg,
      height_cm: safeHeight,
      goal,
      experience,
      days_per_week: daysPerWeek,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'member_id' }
  );

  const aiPlan = await generateWithGemini(goal, experience, daysPerWeek, weightKg, safeHeight);
  const planData = aiPlan ?? buildDeterministicWorkout(goal, experience, daysPerWeek, weightKg);
  const source = aiPlan ? 'gemini' : 'template';

  await supabaseAdmin
    .from('member_workout_plans')
    .update({ is_active: false })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .eq('is_active', true);

  const { data: savedPlan, error: insErr } = await supabaseAdmin
    .from('member_workout_plans')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      goal,
      split_name: planData.split_name,
      plan_json: planData,
      is_active: true,
    })
    .select('id, goal, split_name, plan_json, created_at')
    .single();

  if (insErr) return databaseError(insErr, 'Could not save workout plan.');

  return NextResponse.json({ ok: true, plan: savedPlan, source });
}
