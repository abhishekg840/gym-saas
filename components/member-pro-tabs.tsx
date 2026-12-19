'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  Droplets,
  Dumbbell,
  Flame,
  Plus,
  RefreshCw,
  Scale,
  Timer,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import { openCashfreeCheckout, type CashfreeMode } from '@/lib/cashfree';

interface ProStatus {
  active: boolean;
  state?: 'active' | 'pending' | 'failed' | 'expired' | 'none';
  status: 'active' | 'pending' | 'failed' | 'expired' | 'none';
  expires_at: string | null;
  days_remaining: number | null;
  price_inr: number;
}

interface PlanExerciseAlternative {
  slug: string;
  name: string;
  default_increment_kg: number;
}

interface GeneratedExercise {
  slug?: string;
  name: string;
  primary_muscle?: string;
  sets: number;
  rep_min?: number;
  rep_max?: number;
  reps: string;
  target_rir?: number;
  suggested_load: string;
  rest_seconds: number;
  alternatives?: PlanExerciseAlternative[];
}

interface CatalogExerciseOption {
  slug: string;
  name: string;
  primary_muscle: string;
}

interface GeneratedDay {
  day: string;
  focus: string;
  exercises: GeneratedExercise[];
}

interface WorkoutPlanRow {
  id: string;
  goal: string | null;
  split_name: string | null;
  plan_json: {
    split_name: string;
    summary: string;
    days: GeneratedDay[];
  };
}

interface ExerciseHistoryEntry {
  last_weight_kg: number;
  last_reps: number;
  best_weight_kg: number;
  best_e1rm?: number;
  last_logged_at: string;
  recommendation?: {
    action: 'increase_weight' | 'add_reps' | 'hold' | 'deload';
    next_weight_kg: number;
    target_reps: number;
    reason: string;
  };
}

interface SetRowState {
  setNumber: number;
  kg: string;
  reps: string;
  isWarmup?: boolean;
  rir?: string;
  completed: boolean;
  saving?: boolean;
  isPr?: boolean;
}

interface DietMeal {
  slot: string;
  title: string;
  items: string[];
  calories: number;
  protein_g: number;
}

interface DietPlanRow {
  id: string;
  diet_type: 'veg' | 'eggetarian' | 'non_veg';
  target_calories: number;
  target_protein_g: number;
  target_carbs_g: number;
  target_fats_g: number;
  meals_json: DietMeal[];
}

interface NutritionLogRow {
  id: string;
  meal_slot: string;
  food_name: string;
  quantity_label: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fats_g: number;
}

interface IndianFoodItem {
  id: string;
  name: string;
  quantity_label: string;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fats_g: number;
  category: 'veg' | 'egg' | 'non_veg';
}

interface MemberProPanelProps {
  mode: 'workout' | 'diet';
  tenantId: string | null;
  memberId: string | null;
  onFlash: (msg: string) => void;
}

const CARD = 'rounded-2xl border border-white/[0.07] bg-[#121417]';
const INPUT =
  'w-full rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2 text-sm text-[#F5F7FA] placeholder:text-[#8A94A6] outline-none focus:border-[#10B981]';

function playTimerBeep() {
  if (typeof navigator !== 'undefined' && navigator.vibrate) {
    navigator.vibrate([180, 80, 180]);
  }
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.12;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // Ignore autoplay-blocked audio
  }
}

export default function MemberProPanel({
  mode,
  tenantId,
  memberId,
  onFlash,
}: MemberProPanelProps) {
  const [pro, setPro] = useState<ProStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);

  // Workout state
  const [goal, setGoal] = useState('muscle_gain');
  const [experience, setExperience] = useState('intermediate');
  const [weightKg, setWeightKg] = useState('70');
  const [heightCm, setHeightCm] = useState('172');
  const [daysPerWeek, setDaysPerWeek] = useState('4');
  const [workoutPlan, setWorkoutPlan] = useState<WorkoutPlanRow | null>(null);
  const [activeDayIdx, setActiveDayIdx] = useState(0);
  const [showProfileForm, setShowProfileForm] = useState(false);
  const [generatingWorkout, setGeneratingWorkout] = useState(false);
  const [historyMap, setHistoryMap] = useState<Record<string, ExerciseHistoryEntry>>({});
  const [setTables, setSetTables] = useState<Record<string, SetRowState[]>>({});
  const [exerciseCatalog, setExerciseCatalog] = useState<CatalogExerciseOption[]>([]);
  const [swapOpenFor, setSwapOpenFor] = useState<number | null>(null);
  const [addCatalogSlug, setAddCatalogSlug] = useState('');
  const [planBusy, setPlanBusy] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [customExercises, setCustomExercises] = useState<GeneratedExercise[]>([]);
  const [newExerciseName, setNewExerciseName] = useState('');

  // Sticky rest timer state
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Diet & Macros state
  const [dietType, setDietType] = useState<'veg' | 'eggetarian' | 'non_veg'>('veg');
  const [budgetTier, setBudgetTier] = useState<'low' | 'mid' | 'high'>('mid');
  const [logDate, setLogDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dietPlan, setDietPlan] = useState<DietPlanRow | null>(null);
  const [nutritionTargets, setNutritionTargets] = useState<{
    bmr: number;
    tdee: number;
    target_calories: number;
    target_protein_g: number;
    target_carbs_g: number;
    target_fats_g: number;
    water_target_ml: number;
    explanation: string;
  } | null>(null);
  const [showCalcExplain, setShowCalcExplain] = useState(false);
  const [generatingDiet, setGeneratingDiet] = useState(false);
  const [nutritionLogs, setNutritionLogs] = useState<NutritionLogRow[]>([]);
  const [totals, setTotals] = useState({ calories: 0, protein_g: 0, carbs_g: 0, fats_g: 0 });
  const [catalog, setCatalog] = useState<IndianFoodItem[]>([]);
  const [mealSlot, setMealSlot] = useState<'breakfast' | 'lunch' | 'snack' | 'dinner'>('snack');
  const [customFoodModalOpen, setCustomFoodModalOpen] = useState(false);
  const [customFoodName, setCustomFoodName] = useState('');
  const [customFoodServing, setCustomFoodServing] = useState('1 bowl (150g)');
  const [customFoodGrams, setCustomFoodGrams] = useState('150');
  const [customFoodCal, setCustomFoodCal] = useState('');
  const [customFoodPro, setCustomFoodPro] = useState('');
  const [customFoodCarbs, setCustomFoodCarbs] = useState('');
  const [customFoodFats, setCustomFoodFats] = useState('');
  const [loggingFood, setLoggingFood] = useState(false);
  const [waterMl, setWaterMl] = useState(0);
  const [waterTargetMl, setWaterTargetMl] = useState(3000);
  const [waterBusy, setWaterBusy] = useState(false);
  const [weightInput, setWeightInput] = useState('');
  const [latestWeight, setLatestWeight] = useState<{ weight_kg: number; ema_7d: number | null } | null>(null);
  const [weightBusy, setWeightBusy] = useState(false);

  const scopeQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (tenantId) p.set('tenant_id', tenantId);
    if (memberId) p.set('member_id', memberId);
    const qs = p.toString();
    return qs ? `?${qs}` : '';
  }, [tenantId, memberId]);

  const loadProData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const statusRes = await fetch(`/api/member/pro/status${scopeQuery}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      const statusJson = (await statusRes.json().catch(() => null)) as
        | (ProStatus & { ok?: boolean; error?: string })
        | null;
      if (!statusRes.ok || !statusJson?.ok) {
        setLoadError(statusJson?.error ?? 'Could not verify Pro status.');
        return;
      }
      setPro(statusJson);

      if (statusJson.active) {
        if (mode === 'workout') {
          const [planRes, logsRes] = await Promise.all([
            fetch(`/api/member/pro/workout/generate${scopeQuery}`, {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            }),
            fetch(`/api/member/pro/workout/logs${scopeQuery}`, {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            }),
          ]);
          const planJson = (await planRes.json().catch(() => null)) as {
            ok?: boolean;
            plan?: WorkoutPlanRow | null;
            catalog?: CatalogExerciseOption[];
            profile?: {
              weight_kg?: number | null;
              height_cm?: number | null;
              goal?: string | null;
              experience?: string | null;
              days_per_week?: number | null;
            } | null;
            error?: string;
          } | null;
          if (!planRes.ok || !planJson?.ok) {
            setLoadError(planJson?.error ?? 'Could not load workout routine.');
            return;
          }
          setWorkoutPlan(planJson.plan ?? null);
          if (Array.isArray(planJson.catalog)) setExerciseCatalog(planJson.catalog);
          if (!planJson.plan) setShowProfileForm(true);
          if (planJson.profile) {
            if (planJson.profile.weight_kg) setWeightKg(String(planJson.profile.weight_kg));
            if (planJson.profile.height_cm) setHeightCm(String(planJson.profile.height_cm));
            if (planJson.profile.goal) setGoal(planJson.profile.goal);
            if (planJson.profile.experience) setExperience(planJson.profile.experience);
            if (planJson.profile.days_per_week) setDaysPerWeek(String(planJson.profile.days_per_week));
          }

          const logsJson = (await logsRes.json().catch(() => null)) as {
            ok?: boolean;
            exercise_history?: Record<string, ExerciseHistoryEntry>;
          } | null;
          if (logsRes.ok && logsJson?.ok && logsJson.exercise_history) {
            setHistoryMap(logsJson.exercise_history);
          }
        } else {
          const dateQs = scopeQuery ? `${scopeQuery}&date=${logDate}` : `?date=${logDate}`;
          const [nutRes, waterRes, weightRes] = await Promise.all([
            fetch(`/api/member/pro/nutrition${dateQs}`, {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            }),
            fetch(`/api/member/pro/water${dateQs}`, {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            }),
            fetch(`/api/member/pro/weight${scopeQuery}`, {
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            }),
          ]);
          const nutJson = (await nutRes.json().catch(() => null)) as {
            ok?: boolean;
            logs?: NutritionLogRow[];
            totals?: { calories: number; protein_g: number; carbs_g: number; fats_g: number };
            diet_plan?: DietPlanRow | null;
            targets?: typeof nutritionTargets;
            catalog?: IndianFoodItem[];
            error?: string;
          } | null;
          if (!nutRes.ok || !nutJson?.ok) {
            setLoadError(nutJson?.error ?? 'Could not load Diet & Macros.');
            return;
          }
          setNutritionLogs(nutJson.logs ?? []);
          if (nutJson.totals) setTotals(nutJson.totals);
          if (nutJson.diet_plan) {
            setDietPlan(nutJson.diet_plan);
            setDietType(nutJson.diet_plan.diet_type);
          }
          if (nutJson.targets) setNutritionTargets(nutJson.targets);
          if (nutJson.catalog) setCatalog(nutJson.catalog);

          const waterJson = (await waterRes.json().catch(() => null)) as {
            ok?: boolean;
            total_ml?: number;
            target_ml?: number;
          } | null;
          if (waterRes.ok && waterJson?.ok) {
            setWaterMl(Number(waterJson.total_ml ?? 0));
            setWaterTargetMl(Number(waterJson.target_ml ?? 3000));
          }

          const weightJson = (await weightRes.json().catch(() => null)) as {
            ok?: boolean;
            logs?: Array<{ weight_kg: number; ema_7d: number | null }>;
          } | null;
          if (weightRes.ok && weightJson?.ok && Array.isArray(weightJson.logs) && weightJson.logs[0]) {
            setLatestWeight({
              weight_kg: Number(weightJson.logs[0].weight_kg),
              ema_7d: weightJson.logs[0].ema_7d ? Number(weightJson.logs[0].ema_7d) : null,
            });
          }
        }
      }
    } catch (err) {
      const msg =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Request timed out. Please try again.'
          : 'Network error while loading Pro features.';
      setLoadError(msg);
    } finally {
      clearTimeout(timeout);
      setLoading(false);
    }
  }, [mode, scopeQuery, logDate]);

  useEffect(() => {
    void loadProData();
  }, [loadProData]);

  // Countdown rest timer
  useEffect(() => {
    if (!timerRunning) {
      if (timerRef.current) clearInterval(timerRef.current);
      return;
    }
    timerRef.current = setInterval(() => {
      setTimerSeconds((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          playTimerBeep();
          onFlash('Rest finished — next set!');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [timerRunning, onFlash]);

  const days = workoutPlan?.plan_json?.days ?? [];
  const currentDay = days[activeDayIdx] ?? days[0] ?? null;
  const activeExercises = useMemo(
    () => [...(currentDay?.exercises ?? []), ...customExercises],
    [currentDay, customExercises]
  );

  useEffect(() => {
    if (activeExercises.length === 0) return;
    setSetTables((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const ex of activeExercises) {
        if (!next[ex.name]) {
          const prevHist = historyMap[ex.name];
          const defaultKg = prevHist ? String(prevHist.last_weight_kg) : '';
          const defaultReps = prevHist ? String(prevHist.last_reps) : '';
          const count = Math.max(1, ex.sets || 3);
          next[ex.name] = Array.from({ length: count }, (_, idx) => ({
            setNumber: idx + 1,
            kg: defaultKg,
            reps: defaultReps,
            completed: false,
          }));
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeExercises, historyMap]);

  const sessionStats = useMemo(() => {
    let completedVolumeKg = 0;
    let plannedVolumeKg = 0;
    let completedSets = 0;
    let totalReps = 0;
    let prCount = 0;
    for (const rows of Object.values(setTables)) {
      for (const r of rows) {
        if (r.isWarmup) continue;
        const w = Number(r.kg) || 0;
        const reps = Number(r.reps) || 0;
        plannedVolumeKg += w * reps;
        if (r.completed) {
          completedSets += 1;
          totalReps += reps;
          completedVolumeKg += w * reps;
          if (r.isPr) prCount += 1;
        }
      }
    }
    return {
      volumeKg: Math.round(completedVolumeKg),
      plannedVolumeKg: Math.round(plannedVolumeKg),
      completedSets,
      totalReps,
      prCount,
    };
  }, [setTables]);

  function startRestTimer(seconds: number) {
    setTimerSeconds(Math.max(15, seconds));
    setTimerRunning(true);
  }

  async function handleCheckout() {
    setCheckoutBusy(true);
    try {
      const res = await fetch('/api/member/pro/checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant_id: tenantId, member_id: memberId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        mode?: string;
        payment_session_id?: string;
        cashfree_env?: CashfreeMode;
        message?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        onFlash(json.error ?? 'Could not start checkout.');
        return;
      }
      if (json.mode === 'cashfree' && json.payment_session_id) {
        await openCashfreeCheckout(json.payment_session_id, json.cashfree_env ?? 'sandbox');
        await loadProData();
        onFlash('Payment submitted — Pro activates once confirmed.');
      } else {
        onFlash(json.message ?? 'Order recorded. Complete payment to activate Pro.');
        await loadProData();
      }
    } catch (err) {
      onFlash(err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleGenerateWorkout(e: React.FormEvent) {
    e.preventDefault();
    setGeneratingWorkout(true);
    try {
      const res = await fetch('/api/member/pro/workout/generate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          goal,
          experience,
          weight_kg: Number(weightKg),
          height_cm: Number(heightCm),
          days_per_week: Number(daysPerWeek),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; plan?: WorkoutPlanRow; error?: string };
      if (!res.ok || !json.ok || !json.plan) {
        onFlash(json.error ?? 'Could not generate workout plan.');
        return;
      }
      setWorkoutPlan(json.plan);
      setActiveDayIdx(0);
      setShowProfileForm(false);
      setSetTables({});
      onFlash('Workout routine ready.');
    } catch {
      onFlash('Could not generate workout plan.');
    } finally {
      setGeneratingWorkout(false);
    }
  }

  function updateSetField(
    exName: string,
    idx: number,
    field: 'kg' | 'reps' | 'rir',
    value: string
  ) {
    setSetTables((prev) => {
      const rows = [...(prev[exName] ?? [])];
      if (!rows[idx]) return prev;
      rows[idx] = { ...rows[idx], [field]: value };
      return { ...prev, [exName]: rows };
    });
  }

  function toggleSetWarmup(exName: string, idx: number) {
    setSetTables((prev) => {
      const rows = [...(prev[exName] ?? [])];
      if (!rows[idx]) return prev;
      rows[idx] = { ...rows[idx], isWarmup: !rows[idx].isWarmup };
      return { ...prev, [exName]: rows };
    });
  }

  async function mutatePlanExercise(payload: Record<string, unknown>) {
    setPlanBusy(true);
    try {
      const res = await fetch('/api/member/pro/workout/plan', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          plan_id: workoutPlan?.id,
          day_index: activeDayIdx,
          ...payload,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        plan?: WorkoutPlanRow;
        error?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.plan) {
        onFlash(json?.error ?? 'Could not update routine.');
        return;
      }
      setWorkoutPlan(json.plan);
      setSwapOpenFor(null);
    } catch {
      onFlash('Could not update routine.');
    } finally {
      setPlanBusy(false);
    }
  }

  function addSetRow(ex: GeneratedExercise) {
    setSetTables((prev) => {
      const rows = [...(prev[ex.name] ?? [])];
      const last = rows[rows.length - 1];
      rows.push({
        setNumber: rows.length + 1,
        kg: last?.kg ?? '',
        reps: last?.reps ?? '',
        completed: false,
      });
      return { ...prev, [ex.name]: rows };
    });
  }

  async function completeSetRow(ex: GeneratedExercise, idx: number) {
    const rows = setTables[ex.name] ?? [];
    const target = rows[idx];
    if (!target || target.saving) return;

    const prevHist = historyMap[ex.name];
    const weightVal = Number(target.kg || prevHist?.last_weight_kg || 0);
    const repsVal = Number.parseInt(target.reps || String(prevHist?.last_reps || 10), 10);

    if (!Number.isFinite(repsVal) || repsVal <= 0) {
      onFlash('Enter reps before completing a set.');
      return;
    }

    setSetTables((prev) => {
      const nextRows = [...(prev[ex.name] ?? [])];
      nextRows[idx] = { ...nextRows[idx], saving: true };
      return { ...prev, [ex.name]: nextRows };
    });

    try {
      const res = await fetch('/api/member/pro/workout/logs', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          plan_id: workoutPlan?.id ?? null,
          exercise_name: ex.name,
          set_number: target.setNumber,
          reps: repsVal,
          weight_kg: weightVal,
          is_warmup: Boolean(target.isWarmup),
          rir: target.rir ? Number(target.rir) : undefined,
          rest_seconds: ex.rest_seconds,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        prs?: { weight_pr?: boolean; e1rm_pr?: boolean; volume_pr?: boolean };
      };
      if (!res.ok || !json.ok) {
        onFlash(json.error ?? 'Could not save set.');
        setSetTables((prev) => {
          const nextRows = [...(prev[ex.name] ?? [])];
          nextRows[idx] = { ...nextRows[idx], saving: false };
          return { ...prev, [ex.name]: nextRows };
        });
        return;
      }

      const prevBest = prevHist?.best_weight_kg ?? 0;
      const isPr =
        !target.isWarmup &&
        Boolean(
          json.prs?.weight_pr ||
            json.prs?.e1rm_pr ||
            json.prs?.volume_pr ||
            (weightVal > 0 && weightVal > prevBest)
        );

      setSetTables((prev) => {
        const nextRows = [...(prev[ex.name] ?? [])];
        nextRows[idx] = {
          ...nextRows[idx],
          kg: String(weightVal),
          reps: String(repsVal),
          completed: true,
          saving: false,
          isPr,
        };
        return { ...prev, [ex.name]: nextRows };
      });

      setHistoryMap((prev) => ({
        ...prev,
        [ex.name]: {
          last_weight_kg: weightVal,
          last_reps: repsVal,
          best_weight_kg: Math.max(prevBest, weightVal),
          last_logged_at: new Date().toISOString(),
        },
      }));

      startRestTimer(ex.rest_seconds || 90);
    } catch {
      onFlash('Could not save set.');
      setSetTables((prev) => {
        const nextRows = [...(prev[ex.name] ?? [])];
        nextRows[idx] = { ...nextRows[idx], saving: false };
        return { ...prev, [ex.name]: nextRows };
      });
    }
  }

  function handleAddCustomExercise(e: React.FormEvent) {
    e.preventDefault();
    const clean = newExerciseName.trim();
    if (!clean) return;
    setCustomExercises((prev) => [
      ...prev,
      {
        name: clean,
        sets: 3,
        reps: '8-12',
        suggested_load: 'Custom',
        rest_seconds: 90,
      },
    ]);
    setNewExerciseName('');
  }

  async function handleGenerateDiet() {
    setGeneratingDiet(true);
    try {
      const res = await fetch('/api/member/pro/diet/generate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          diet_type: dietType,
          budget_tier: budgetTier,
          weight_kg: Number(weightKg) || 70,
          goal,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        diet_plan?: DietPlanRow;
        targets?: typeof nutritionTargets;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.diet_plan) {
        onFlash(json.error ?? 'Could not generate meal plan.');
        return;
      }
      setDietPlan(json.diet_plan);
      if (json.targets) setNutritionTargets(json.targets);
      onFlash('Indian meal plan updated.');
    } catch {
      onFlash('Could not generate meal plan.');
    } finally {
      setGeneratingDiet(false);
    }
  }

  async function handleQuickAddFood(item: IndianFoodItem) {
    setLoggingFood(true);
    try {
      const res = await fetch('/api/member/pro/nutrition', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          log_date: logDate,
          catalog_id: item.id,
          meal_slot: mealSlot,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        onFlash(json.error ?? 'Could not log food.');
        return;
      }
      await loadProData();
      onFlash(`Added ${item.name} (+${item.protein_g}g protein)`);
    } catch {
      onFlash('Could not log food.');
    } finally {
      setLoggingFood(false);
    }
  }

  async function handleCustomFoodSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customFoodName.trim()) return;
    setLoggingFood(true);
    try {
      const createRes = await fetch('/api/member/pro/foods', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          name: customFoodName.trim(),
          serving_label: customFoodServing.trim() || '1 serving',
          serving_grams: Number(customFoodGrams) || 100,
          calories: Number(customFoodCal) || 0,
          protein_g: Number(customFoodPro) || 0,
          carbs_g: Number(customFoodCarbs) || 0,
          fats_g: Number(customFoodFats) || 0,
          diet_type: dietType,
        }),
      });
      const createJson = (await createRes.json().catch(() => null)) as {
        ok?: boolean;
        food?: { id: string };
        error?: string;
      } | null;

      const logRes = await fetch('/api/member/pro/nutrition', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          createRes.ok && createJson?.ok && createJson.food?.id
            ? {
                tenant_id: tenantId,
                member_id: memberId,
                log_date: logDate,
                meal_slot: mealSlot,
                food_id: createJson.food.id,
              }
            : {
                tenant_id: tenantId,
                member_id: memberId,
                log_date: logDate,
                meal_slot: mealSlot,
                food_name: customFoodName.trim(),
                quantity_label: customFoodServing.trim() || null,
                calories: Number(customFoodCal) || 0,
                protein_g: Number(customFoodPro) || 0,
                carbs_g: Number(customFoodCarbs) || 0,
                fats_g: Number(customFoodFats) || 0,
              }
        ),
      });
      const json = (await logRes.json()) as { ok?: boolean; error?: string };
      if (!logRes.ok || !json.ok) {
        onFlash(json.error ?? 'Could not add food.');
        return;
      }
      setCustomFoodName('');
      setCustomFoodCal('');
      setCustomFoodPro('');
      setCustomFoodCarbs('');
      setCustomFoodFats('');
      setCustomFoodModalOpen(false);
      await loadProData();
    } catch {
      onFlash('Could not add food.');
    } finally {
      setLoggingFood(false);
    }
  }

  async function handleScaleFood(id: string, scaleFactor: number) {
    try {
      const res = await fetch('/api/member/pro/nutrition', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          id,
          scale_factor: scaleFactor,
        }),
      });
      if (res.ok) await loadProData();
    } catch {
      // ignore
    }
  }

  async function handleLogWater(amountMl: number) {
    setWaterBusy(true);
    try {
      const res = await fetch('/api/member/pro/water', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          log_date: logDate,
          amount_ml: amountMl,
        }),
      });
      if (res.ok) {
        setWaterMl((w) => w + amountMl);
        onFlash(`+${amountMl} ml water logged`);
      }
    } catch {
      // ignore
    } finally {
      setWaterBusy(false);
    }
  }

  async function handleLogWeight(e: React.FormEvent) {
    e.preventDefault();
    const val = Number(weightInput);
    if (!Number.isFinite(val) || val <= 20 || val >= 350) return;
    setWeightBusy(true);
    try {
      const res = await fetch('/api/member/pro/weight', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          log_date: logDate,
          weight_kg: val,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        log?: { weight_kg: number; ema_7d: number | null };
      };
      if (res.ok && json.ok && json.log) {
        setLatestWeight({
          weight_kg: Number(json.log.weight_kg),
          ema_7d: json.log.ema_7d ? Number(json.log.ema_7d) : null,
        });
        setWeightInput('');
        onFlash(`Weight logged: ${val} kg`);
      }
    } catch {
      // ignore
    } finally {
      setWeightBusy(false);
    }
  }

  async function handleDeleteFood(id: string) {
    try {
      const res = await fetch(
        `/api/member/pro/nutrition${scopeQuery ? `${scopeQuery}&id=${id}` : `?id=${id}`}`,
        { method: 'DELETE', credentials: 'same-origin' }
      );
      if (res.ok) await loadProData();
    } catch {
      // ignore
    }
  }

  if (loading) {
    return (
      <div className={`${CARD} p-6 text-center text-sm text-[#8A94A6]`}>
        Loading {mode === 'workout' ? 'Workout' : 'Diet & Macros'}…
      </div>
    );
  }

  if (loadError) {
    return (
      <section className={`${CARD} p-5 text-center space-y-3`}>
        <p className="text-xs font-medium text-rose-400">{loadError}</p>
        <button
          type="button"
          onClick={() => void loadProData()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#181B1F] px-4 py-2 text-xs font-semibold text-[#F5F7FA] hover:bg-white/[0.08]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </button>
      </section>
    );
  }

  const canonicalState = pro?.state ?? pro?.status ?? 'none';

  // ---- Editorial Dark Pro Paywall Card (WHOOP / Apple Fitness style) -------
  if (!pro?.active || canonicalState !== 'active') {
    return (
      <section className={`${CARD} p-5 space-y-5`}>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#10B981]">
            VYRONIQ PRO
          </p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <h2 className="text-2xl font-bold tracking-tight tabular-nums text-[#F5F7FA]">
              ₹49
            </h2>
            <span className="text-sm font-medium text-[#8A94A6]">/ month</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A6]">
            Personalized training splits, live set logger, and Indian macro tracking.
          </p>
        </div>

        <ul className="divide-y divide-white/[0.06] border-y border-white/[0.06] text-[13px] text-[#F5F7FA]">
          <li className="flex items-center gap-3 py-3">
            <Dumbbell className="h-4 w-4 shrink-0 text-[#8A94A6]" />
            <span>Custom AI Workout Splits</span>
          </li>
          <li className="flex items-center gap-3 py-3">
            <Timer className="h-4 w-4 shrink-0 text-[#8A94A6]" />
            <span>Set-by-set Tracker &amp; Rest Timer</span>
          </li>
          <li className="flex items-center gap-3 py-3">
            <Utensils className="h-4 w-4 shrink-0 text-[#8A94A6]" />
            <span>Indian Diet &amp; Macro Counter</span>
          </li>
        </ul>

        <button
          type="button"
          disabled={checkoutBusy}
          onClick={() => void handleCheckout()}
          className="inline-flex w-full items-center justify-center rounded-xl bg-[#F5F7FA] px-4 py-3 text-sm font-semibold text-[#0A0B0D] transition hover:bg-white disabled:opacity-60"
        >
          {checkoutBusy ? 'Starting checkout…' : 'Activate Pro · ₹49/mo'}
        </button>

        {canonicalState === 'pending' && (
          <p className="text-center text-xs font-medium text-amber-400">
            Payment pending confirmation. Tap refresh once paid.
          </p>
        )}
      </section>
    );
  }

  const proExpiryLabel = pro.expires_at
    ? new Date(pro.expires_at).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'Active';

  const filteredCatalog = catalog.filter((item) => {
    if (dietType === 'veg') return item.category === 'veg';
    if (dietType === 'eggetarian') return item.category === 'veg' || item.category === 'egg';
    return true;
  });

  return (
    <div className="space-y-4">
      {/* Pro Active Strip */}
      <div className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#121417] px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-medium text-[#F5F7FA]">
          <CheckCircle2 className="h-4 w-4 text-[#10B981]" />
          <span>Pro active until {proExpiryLabel}</span>
        </div>
        <button
          type="button"
          disabled={checkoutBusy}
          onClick={() => void handleCheckout()}
          className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2.5 py-1 text-[11px] font-semibold text-[#F5F7FA] hover:bg-white/[0.08]"
        >
          Renew ₹49
        </button>
      </div>

      {mode === 'workout' ? (
        <>
          {/* Live Session Summary Bar */}
          <section className={`${CARD} px-4 py-3`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-4">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
                    Volume
                  </p>
                  <p className="text-sm font-bold tabular-nums text-[#F5F7FA]">
                    {sessionStats.volumeKg.toLocaleString('en-IN')} kg
                    {sessionStats.plannedVolumeKg > sessionStats.volumeKg && (
                      <span className="ml-1 text-[11px] font-normal text-[#8A94A6]">
                        / {sessionStats.plannedVolumeKg.toLocaleString('en-IN')}
                      </span>
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
                    Sets
                  </p>
                  <p className="text-sm font-bold tabular-nums text-[#F5F7FA]">
                    {sessionStats.completedSets}
                  </p>
                </div>
                {sessionStats.prCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[#10B981]">
                    <Award className="h-3 w-3" />
                    {sessionStats.prCount} PR{sessionStats.prCount > 1 ? 's' : ''}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {sessionStats.completedSets > 0 && (
                  <button
                    type="button"
                    onClick={() => setSummaryOpen(true)}
                    className="rounded-lg bg-[#10B981] px-2.5 py-1.5 text-xs font-semibold text-[#0A0B0D]"
                  >
                    Finish
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowProfileForm((v) => !v)}
                  className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2.5 py-1.5 text-xs font-semibold text-[#F5F7FA] hover:bg-white/[0.08]"
                >
                  {showProfileForm ? 'Hide Split' : workoutPlan ? 'Edit Split' : 'Setup Split'}
                </button>
              </div>
            </div>
          </section>

          {/* Collapsible Split Setup Form */}
          {showProfileForm && (
            <section className={`${CARD} p-4`}>
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#F5F7FA]">
                <Dumbbell className="h-4 w-4 text-[#10B981]" />
                Routine Setup
              </h3>
              <form onSubmit={handleGenerateWorkout} className="mt-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8A94A6]">
                      Goal
                    </label>
                    <select value={goal} onChange={(e) => setGoal(e.target.value)} className={INPUT}>
                      <option value="muscle_gain">Muscle Gain</option>
                      <option value="bodybuilding">Bodybuilding</option>
                      <option value="powerlifting">Powerlifting</option>
                      <option value="strength">Strength</option>
                      <option value="fat_loss">Fat Loss</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8A94A6]">
                      Experience
                    </label>
                    <select value={experience} onChange={(e) => setExperience(e.target.value)} className={INPUT}>
                      <option value="beginner">Beginner</option>
                      <option value="intermediate">Intermediate</option>
                      <option value="advanced">Advanced</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8A94A6]">
                      Weight (kg)
                    </label>
                    <input
                      type="number"
                      min="25"
                      max="300"
                      value={weightKg}
                      onChange={(e) => setWeightKg(e.target.value)}
                      className={INPUT}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8A94A6]">
                      Height (cm)
                    </label>
                    <input
                      type="number"
                      min="100"
                      max="250"
                      value={heightCm}
                      onChange={(e) => setHeightCm(e.target.value)}
                      className={INPUT}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8A94A6]">
                      Days/Wk
                    </label>
                    <select value={daysPerWeek} onChange={(e) => setDaysPerWeek(e.target.value)} className={INPUT}>
                      <option value="3">3 days</option>
                      <option value="4">4 days</option>
                      <option value="5">5 days</option>
                      <option value="6">6 days</option>
                    </select>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={generatingWorkout}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#F5F7FA] px-4 py-2.5 text-sm font-semibold text-[#0A0B0D] hover:bg-white disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${generatingWorkout ? 'animate-spin' : ''}`} />
                  {generatingWorkout ? 'Generating Routine…' : workoutPlan ? 'Regenerate Routine' : 'Generate Routine'}
                </button>
              </form>
            </section>
          )}

          {/* Day Selector */}
          {workoutPlan && days.length > 0 && currentDay && (
            <section className={`${CARD} p-4 space-y-3`}>
              <div>
                <p className="text-xs font-bold text-[#F5F7FA]">{workoutPlan.plan_json.split_name}</p>
                <p className="text-[11px] text-[#8A94A6]">{currentDay.focus}</p>
              </div>

              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {days.map((d, idx) => (
                  <button
                    key={d.day}
                    type="button"
                    onClick={() => setActiveDayIdx(idx)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      idx === activeDayIdx
                        ? 'bg-[#F5F7FA] text-[#0A0B0D]'
                        : 'border border-white/[0.08] bg-[#181B1F] text-[#8A94A6]'
                    }`}
                  >
                    {d.day}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Hevy-style Set Tables */}
          <div className="space-y-3">
            {activeExercises.map((ex, exIdx) => {
              const prev = historyMap[ex.name];
              const rows = setTables[ex.name] ?? [];
              const isDayExercise = exIdx < (currentDay?.exercises.length ?? 0);
              const alts = ex.alternatives ?? [];
              return (
                <section key={`${ex.name}-${exIdx}`} className={`${CARD} p-4 space-y-2.5`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-[#F5F7FA]">{ex.name}</h4>
                      <p className="text-[11px] tabular-nums text-[#8A94A6]">
                        Target {ex.sets} × {ex.reps} · Rest {ex.rest_seconds}s
                        {prev ? ` · Best ${prev.best_weight_kg}kg` : ''}
                      </p>
                      {prev?.recommendation && (
                        <p className="mt-1 text-[11px] font-medium text-[#10B981]">
                          {prev.recommendation.reason}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isDayExercise && (
                        <button
                          type="button"
                          onClick={() => setSwapOpenFor(swapOpenFor === exIdx ? null : exIdx)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-[11px] font-medium text-[#8A94A6] hover:text-[#F5F7FA]"
                          title="Swap exercise"
                        >
                          <ArrowLeftRight className="h-3 w-3" />
                          Swap
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startRestTimer(ex.rest_seconds)}
                        className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-[11px] font-medium tabular-nums text-[#8A94A6] hover:text-[#F5F7FA]"
                      >
                        {ex.rest_seconds}s
                      </button>
                    </div>
                  </div>

                  {swapOpenFor === exIdx && (
                    <div className="rounded-xl border border-white/[0.08] bg-[#181B1F] p-2.5 space-y-2">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
                        Swap with alternative
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {alts.map((alt) => (
                          <button
                            key={alt.slug}
                            type="button"
                            disabled={planBusy}
                            onClick={() =>
                              void mutatePlanExercise({
                                action: 'replace',
                                replace_index: exIdx,
                                exercise_slug: alt.slug,
                              })
                            }
                            className="rounded-lg border border-white/[0.08] bg-[#121417] px-2.5 py-1 text-[11px] font-semibold text-[#F5F7FA] hover:border-[#10B981]"
                          >
                            {alt.name}
                          </button>
                        ))}
                        {exerciseCatalog
                          .filter((c) => c.name !== ex.name && !alts.some((a) => a.slug === c.slug))
                          .slice(0, 4)
                          .map((c) => (
                            <button
                              key={c.slug}
                              type="button"
                              disabled={planBusy}
                              onClick={() =>
                                void mutatePlanExercise({
                                  action: 'replace',
                                  replace_index: exIdx,
                                  exercise_slug: c.slug,
                                })
                              }
                              className="rounded-lg border border-white/[0.08] bg-[#121417] px-2.5 py-1 text-[11px] text-[#8A94A6] hover:text-[#F5F7FA]"
                            >
                              {c.name}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-12 gap-1.5 px-1 text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
                    <span className="col-span-2 text-center">Set</span>
                    <span className="col-span-3">Previous</span>
                    <span className="col-span-3 text-center">kg</span>
                    <span className="col-span-2 text-center">Reps</span>
                    <span className="col-span-2 text-center">Done</span>
                  </div>

                  <div className="space-y-1.5">
                    {rows.map((row, idx) => (
                      <div
                        key={row.setNumber}
                        className={`grid grid-cols-12 items-center gap-1.5 rounded-xl px-1.5 py-1 transition ${
                          row.completed
                            ? 'bg-[#10B981]/10'
                            : row.isWarmup
                              ? 'bg-amber-500/5'
                              : 'bg-[#181B1F]/70'
                        }`}
                      >
                        <div className="col-span-2 flex items-center justify-center gap-1 text-xs font-bold tabular-nums text-[#F5F7FA]">
                          <button
                            type="button"
                            onClick={() => toggleSetWarmup(ex.name, idx)}
                            title="Toggle Warm-up / Working set"
                            className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                              row.isWarmup
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'text-[#F5F7FA]'
                            }`}
                          >
                            {row.isWarmup ? 'W' : row.setNumber}
                          </button>
                          {row.isPr && (
                            <span className="rounded bg-[#10B981]/20 px-1 text-[9px] font-bold text-[#10B981]">
                              PR
                            </span>
                          )}
                        </div>
                        <div className="col-span-3 truncate text-[11px] tabular-nums text-[#8A94A6]">
                          {prev ? `${prev.last_weight_kg}kg × ${prev.last_reps}` : '—'}
                        </div>
                        <div className="col-span-3">
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            value={row.kg}
                            onChange={(e) => updateSetField(ex.name, idx, 'kg', e.target.value)}
                            placeholder={prev ? String(prev.last_weight_kg) : '0'}
                            className="w-full rounded-lg border border-white/[0.08] bg-[#0A0B0D] px-2 py-1.5 text-center text-xs font-semibold tabular-nums text-[#F5F7FA] outline-none focus:border-[#10B981]"
                          />
                        </div>
                        <div className="col-span-2">
                          <input
                            type="number"
                            min="1"
                            value={row.reps}
                            onChange={(e) => updateSetField(ex.name, idx, 'reps', e.target.value)}
                            placeholder={prev ? String(prev.last_reps) : '10'}
                            className="w-full rounded-lg border border-white/[0.08] bg-[#0A0B0D] px-1.5 py-1.5 text-center text-xs font-semibold tabular-nums text-[#F5F7FA] outline-none focus:border-[#10B981]"
                          />
                        </div>
                        <div className="col-span-2 flex justify-center">
                          <button
                            type="button"
                            disabled={row.saving}
                            onClick={() => void completeSetRow(ex, idx)}
                            aria-label={`Complete set ${row.setNumber}`}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                              row.completed
                                ? 'border-[#10B981] bg-[#10B981] text-[#0A0B0D]'
                                : 'border-white/[0.1] bg-[#121417] text-[#8A94A6] hover:border-[#10B981] hover:text-[#F5F7FA]'
                            }`}
                          >
                            <Check className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => addSetRow(ex)}
                    className="inline-flex w-full items-center justify-center gap-1 rounded-xl border border-dashed border-white/[0.1] py-1.5 text-xs font-semibold text-[#8A94A6] hover:text-[#F5F7FA]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Set
                  </button>
                </section>
              );
            })}
          </div>

          {/* Add Catalog or Custom Exercise */}
          <div className={`${CARD} space-y-2 p-3`}>
            {workoutPlan && exerciseCatalog.length > 0 && (
              <div className="flex gap-2">
                <select
                  value={addCatalogSlug}
                  onChange={(e) => setAddCatalogSlug(e.target.value)}
                  className="flex-1 rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2 text-xs text-[#F5F7FA] outline-none focus:border-[#10B981]"
                >
                  <option value="">Pick exercise from catalog…</option>
                  {exerciseCatalog.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.name} ({c.primary_muscle.replace('_', ' ')})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!addCatalogSlug || planBusy}
                  onClick={() => {
                    if (!addCatalogSlug) return;
                    void mutatePlanExercise({ action: 'add', exercise_slug: addCatalogSlug });
                    setAddCatalogSlug('');
                  }}
                  className="rounded-xl bg-[#10B981] px-3.5 py-2 text-xs font-semibold text-[#0A0B0D] disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            )}
            <form onSubmit={handleAddCustomExercise} className="flex gap-2">
              <input
                value={newExerciseName}
                onChange={(e) => setNewExerciseName(e.target.value)}
                placeholder="Or type custom exercise…"
                className="flex-1 rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2 text-xs text-[#F5F7FA] placeholder:text-[#8A94A6] outline-none focus:border-[#10B981]"
              />
              <button
                type="submit"
                className="rounded-xl bg-[#F5F7FA] px-3.5 py-2 text-xs font-semibold text-[#0A0B0D]"
              >
                Add
              </button>
            </form>
          </div>

          {/* Session Complete Summary Modal */}
          {summaryOpen && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
              onClick={() => setSummaryOpen(false)}
            >
              <div
                className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#121417] p-5 text-[#F5F7FA] space-y-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-[#10B981]">
                      Session Complete
                    </p>
                    <h3 className="mt-0.5 text-lg font-bold">Workout Summary</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSummaryOpen(false)}
                    className="rounded-lg p-1 text-[#8A94A6] hover:text-[#F5F7FA]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-white/[0.07] bg-[#181B1F] p-3">
                    <p className="text-[10px] uppercase tracking-wider text-[#8A94A6]">Total Volume</p>
                    <p className="mt-0.5 text-lg font-bold tabular-nums">
                      {sessionStats.volumeKg.toLocaleString('en-IN')} kg
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#181B1F] p-3">
                    <p className="text-[10px] uppercase tracking-wider text-[#8A94A6]">Working Sets</p>
                    <p className="mt-0.5 text-lg font-bold tabular-nums">
                      {sessionStats.completedSets}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#181B1F] p-3">
                    <p className="text-[10px] uppercase tracking-wider text-[#8A94A6]">Reps Done</p>
                    <p className="mt-0.5 text-lg font-bold tabular-nums">
                      {sessionStats.totalReps}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#181B1F] p-3">
                    <p className="text-[10px] uppercase tracking-wider text-[#8A94A6]">PRs Hit</p>
                    <p className="mt-0.5 text-lg font-bold tabular-nums text-[#10B981]">
                      {sessionStats.prCount}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSummaryOpen(false)}
                  className="w-full rounded-xl bg-[#F5F7FA] py-2.5 text-sm font-semibold text-[#0A0B0D]"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {/* Sticky Bottom Rest Timer Strip */}
          {(timerSeconds > 0 || timerRunning) && (
            <div className="fixed inset-x-0 bottom-[68px] z-30 mx-auto max-w-md px-4">
              <div className="flex items-center justify-between rounded-xl border border-white/[0.12] bg-[#181B1F] px-4 py-2.5 text-[#F5F7FA] shadow-lg">
                <div className="flex items-center gap-2">
                  <Timer className="h-4 w-4 text-[#10B981]" />
                  <span className="text-xs font-medium text-[#8A94A6]">Rest</span>
                  <span className="font-mono text-base font-bold tabular-nums">
                    {Math.floor(timerSeconds / 60)}:{String(timerSeconds % 60).padStart(2, '0')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTimerSeconds((s) => Math.max(0, s - 15))}
                    className="rounded-lg border border-white/[0.08] bg-[#121417] px-2.5 py-1 text-xs font-semibold tabular-nums text-[#F5F7FA]"
                  >
                    -15s
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimerSeconds((s) => s + 15)}
                    className="rounded-lg border border-white/[0.08] bg-[#121417] px-2.5 py-1 text-xs font-semibold tabular-nums text-[#F5F7FA]"
                  >
                    +15s
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerRunning(false);
                      setTimerSeconds(0);
                    }}
                    className="rounded-lg bg-[#10B981] px-2.5 py-1 text-xs font-semibold text-[#0A0B0D]"
                  >
                    Skip
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {/* Top Nutrition Card: Calorie Ring + Macro Cards + Formula Explanation */}
          {(() => {
            const calTarget = dietPlan?.target_calories ?? nutritionTargets?.target_calories ?? 2200;
            const proTarget = dietPlan?.target_protein_g ?? nutritionTargets?.target_protein_g ?? 130;
            const carbTarget = dietPlan?.target_carbs_g ?? nutritionTargets?.target_carbs_g ?? 240;
            const fatTarget = dietPlan?.target_fats_g ?? nutritionTargets?.target_fats_g ?? 60;
            const calRemaining = Math.round(calTarget - totals.calories);
            const ringPct = Math.min(100, Math.round((totals.calories / Math.max(1, calTarget)) * 100));
            const r = 30;
            const circ = 2 * Math.PI * r;
            const dashOffset = circ - (ringPct / 100) * circ;

            return (
              <section className={`${CARD} p-4 space-y-3`}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-[#F5F7FA]">
                    <Flame className="h-4 w-4 text-[#10B981]" />
                    Daily Nutrition
                  </h3>
                  <input
                    type="date"
                    value={logDate}
                    onChange={(e) => setLogDate(e.target.value)}
                    className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-[11px] tabular-nums text-[#F5F7FA]"
                  />
                </div>

                <div className="flex items-center gap-4">
                  <div className="relative flex h-20 w-20 shrink-0 items-center justify-center">
                    <svg className="h-20 w-20 -rotate-90" viewBox="0 0 76 76">
                      <circle
                        cx="38"
                        cy="38"
                        r={r}
                        fill="none"
                        stroke="rgba(255,255,255,0.07)"
                        strokeWidth="6"
                      />
                      <circle
                        cx="38"
                        cy="38"
                        r={r}
                        fill="none"
                        stroke={calRemaining < 0 ? '#f59e0b' : '#10B981'}
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeDasharray={circ}
                        strokeDashoffset={dashOffset}
                      />
                    </svg>
                    <div className="absolute text-center">
                      <p className="text-sm font-bold tabular-nums text-[#F5F7FA]">
                        {Math.abs(calRemaining)}
                      </p>
                      <p className="text-[9px] uppercase tracking-wider text-[#8A94A6]">
                        {calRemaining >= 0 ? 'left' : 'over'}
                      </p>
                    </div>
                  </div>

                  <div className="grid flex-1 grid-cols-3 gap-2">
                    {[
                      { label: 'Protein', val: totals.protein_g, target: proTarget, color: 'bg-emerald-400' },
                      { label: 'Carbs', val: totals.carbs_g, target: carbTarget, color: 'bg-sky-400' },
                      { label: 'Fats', val: totals.fats_g, target: fatTarget, color: 'bg-amber-400' },
                    ].map((m) => {
                      const pct = Math.min(100, Math.round((m.val / Math.max(1, m.target)) * 100));
                      return (
                        <div key={m.label} className="rounded-xl border border-white/[0.06] bg-[#181B1F] p-2">
                          <p className="text-[10px] font-medium text-[#8A94A6]">{m.label}</p>
                          <p className="mt-0.5 text-xs font-bold tabular-nums text-[#F5F7FA]">
                            {m.val}g
                          </p>
                          <p className="text-[10px] tabular-nums text-[#8A94A6]">/ {m.target}g</p>
                          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                            <div className={`h-full rounded-full ${m.color}`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {nutritionTargets && (
                  <div className="border-t border-white/[0.06] pt-2">
                    <button
                      type="button"
                      onClick={() => setShowCalcExplain((v) => !v)}
                      className="flex w-full items-center justify-between text-[11px] font-medium text-[#8A94A6] hover:text-[#F5F7FA]"
                    >
                      <span>How this was calculated</span>
                      <ChevronDown className={`h-3.5 w-3.5 transition ${showCalcExplain ? 'rotate-180' : ''}`} />
                    </button>
                    {showCalcExplain && (
                      <p className="mt-1.5 text-[11px] leading-relaxed text-[#8A94A6]">
                        {nutritionTargets.explanation}
                      </p>
                    )}
                  </div>
                )}
              </section>
            );
          })()}

          {/* Compact Water Intake & Today's Weight Cards */}
          <div className="grid grid-cols-2 gap-3">
            <section className={`${CARD} p-3.5 space-y-2`}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#8A94A6]">
                  <Droplets className="h-3.5 w-3.5 text-sky-400" />
                  Water
                </span>
                <span className="text-xs font-bold tabular-nums text-[#F5F7FA]">
                  {(waterMl / 1000).toFixed(2)}L
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="h-full rounded-full bg-sky-400"
                  style={{ width: `${Math.min(100, Math.round((waterMl / Math.max(1, waterTargetMl)) * 100))}%` }}
                />
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={waterBusy}
                  onClick={() => void handleLogWater(250)}
                  className="flex-1 rounded-lg border border-white/[0.08] bg-[#181B1F] py-1 text-[11px] font-semibold tabular-nums text-[#F5F7FA]"
                >
                  +250ml
                </button>
                <button
                  type="button"
                  disabled={waterBusy}
                  onClick={() => void handleLogWater(500)}
                  className="flex-1 rounded-lg border border-white/[0.08] bg-[#181B1F] py-1 text-[11px] font-semibold tabular-nums text-[#F5F7FA]"
                >
                  +500ml
                </button>
              </div>
            </section>

            <section className={`${CARD} p-3.5 space-y-2`}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#8A94A6]">
                  <Scale className="h-3.5 w-3.5 text-[#10B981]" />
                  Weight
                </span>
                <span className="text-xs font-bold tabular-nums text-[#F5F7FA]">
                  {latestWeight ? `${latestWeight.weight_kg} kg` : '—'}
                </span>
              </div>
              <p className="text-[10px] tabular-nums text-[#8A94A6]">
                7d EMA: {latestWeight?.ema_7d ? `${latestWeight.ema_7d} kg` : '—'}
              </p>
              <form onSubmit={handleLogWeight} className="flex gap-1">
                <input
                  type="number"
                  step="0.1"
                  min="25"
                  max="300"
                  value={weightInput}
                  onChange={(e) => setWeightInput(e.target.value)}
                  placeholder="kg"
                  className="w-full rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-[11px] tabular-nums text-[#F5F7FA]"
                />
                <button
                  type="submit"
                  disabled={weightBusy}
                  className="rounded-lg bg-[#F5F7FA] px-2 py-1 text-[11px] font-semibold text-[#0A0B0D]"
                >
                  Log
                </button>
              </form>
            </section>
          </div>

          {/* Indian Diet Preset, Budget & Meal Plan */}
          <section className={`${CARD} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#F5F7FA]">
                <Utensils className="h-4 w-4 text-[#10B981]" />
                Indian Meal Plan
              </h3>
              <select
                value={budgetTier}
                onChange={(e) => setBudgetTier(e.target.value as 'low' | 'mid' | 'high')}
                className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-[11px] font-medium text-[#F5F7FA]"
              >
                <option value="low">Budget: Low</option>
                <option value="mid">Budget: Mid</option>
                <option value="high">Budget: High</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: 'veg', label: 'Pure Veg' },
                { id: 'eggetarian', label: 'Eggetarian' },
                { id: 'non_veg', label: 'Non-Veg' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDietType(opt.id as 'veg' | 'eggetarian' | 'non_veg')}
                  className={`rounded-xl py-2 text-xs font-semibold transition ${
                    dietType === opt.id
                      ? 'bg-[#F5F7FA] text-[#0A0B0D]'
                      : 'border border-white/[0.08] bg-[#181B1F] text-[#8A94A6]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={generatingDiet}
              onClick={() => void handleGenerateDiet()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#0A0B0D] hover:bg-emerald-400 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${generatingDiet ? 'animate-spin' : ''}`} />
              {generatingDiet ? 'Building Meal Plan…' : 'Generate Indian Diet Plan'}
            </button>

            {dietPlan?.meals_json && dietPlan.meals_json.length > 0 && (
              <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {dietPlan.meals_json.map((meal) => (
                  <div key={meal.slot} className="py-3">
                    <div className="flex items-center justify-between text-xs font-bold text-[#F5F7FA]">
                      <span>{meal.title}</span>
                      <span className="tabular-nums text-[#10B981]">
                        {meal.calories} kcal · {meal.protein_g}g P
                      </span>
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[11px] text-[#8A94A6]">
                      {meal.items.map((it) => (
                        <li key={it}>• {it}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Quick-Add Indian Foods + Full-Macro Modal Trigger */}
          <section className={`${CARD} p-4 space-y-3`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#F5F7FA]">Log Food</h3>
              <div className="flex items-center gap-1.5">
                <select
                  value={mealSlot}
                  onChange={(e) => setMealSlot(e.target.value as 'breakfast' | 'lunch' | 'snack' | 'dinner')}
                  className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2 py-1 text-xs font-medium text-[#F5F7FA]"
                >
                  <option value="breakfast">Breakfast</option>
                  <option value="lunch">Lunch</option>
                  <option value="snack">Snack</option>
                  <option value="dinner">Dinner</option>
                </select>
                <button
                  type="button"
                  onClick={() => setCustomFoodModalOpen(true)}
                  className="rounded-lg border border-white/[0.08] bg-[#181B1F] px-2.5 py-1 text-xs font-semibold text-[#F5F7FA]"
                >
                  + Custom
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {filteredCatalog.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={loggingFood}
                  onClick={() => void handleQuickAddFood(item)}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#181B1F] px-3 py-2 text-left transition hover:bg-white/[0.08] disabled:opacity-50"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[#F5F7FA]">{item.name}</p>
                    <p className="truncate text-[10px] tabular-nums text-[#8A94A6]">
                      {item.quantity_label} · {item.calories} kcal · {item.protein_g}g P
                    </p>
                  </div>
                  <Plus className="h-3.5 w-3.5 shrink-0 text-[#10B981]" />
                </button>
              ))}
            </div>

            {/* Meal Slot Sections */}
            {(['breakfast', 'lunch', 'snack', 'dinner'] as const).map((slotKey) => {
              const slotRows = nutritionLogs.filter((l) => l.meal_slot === slotKey);
              if (slotRows.length === 0) return null;
              const slotCal = Math.round(slotRows.reduce((s, r) => s + Number(r.calories || 0), 0));
              const slotPro = Math.round(slotRows.reduce((s, r) => s + Number(r.protein_g || 0), 0) * 10) / 10;
              return (
                <div key={slotKey} className="border-t border-white/[0.06] pt-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span className="uppercase tracking-wider text-[#8A94A6]">{slotKey}</span>
                    <span className="tabular-nums text-[#F5F7FA]">
                      {slotCal} kcal · {slotPro}g P
                    </span>
                  </div>
                  <div className="divide-y divide-white/[0.06]">
                    {slotRows.map((log) => (
                      <div key={log.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-[#F5F7FA]">
                            {log.food_name} {log.quantity_label ? `(${log.quantity_label})` : ''}
                          </p>
                          <p className="text-[10px] tabular-nums text-[#8A94A6]">
                            {log.calories} kcal · {log.protein_g}g P · {log.carbs_g}g C · {log.fats_g}g F
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleScaleFood(log.id, 0.5)}
                            className="rounded border border-white/[0.08] bg-[#181B1F] px-1.5 py-0.5 text-[10px] tabular-nums text-[#8A94A6]"
                          >
                            0.5×
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleScaleFood(log.id, 1.5)}
                            className="rounded border border-white/[0.08] bg-[#181B1F] px-1.5 py-0.5 text-[10px] tabular-nums text-[#8A94A6]"
                          >
                            1.5×
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteFood(log.id)}
                            className="p-1 text-[#8A94A6] hover:text-rose-400"
                            title="Delete entry"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Full-Macro Custom Food Modal */}
          {customFoodModalOpen && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
              onClick={() => setCustomFoodModalOpen(false)}
            >
              <div
                className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#121417] p-5 text-[#F5F7FA] space-y-3"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold">Add Custom Food</h3>
                  <button
                    type="button"
                    onClick={() => setCustomFoodModalOpen(false)}
                    className="rounded-lg p-1 text-[#8A94A6]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <form onSubmit={handleCustomFoodSubmit} className="space-y-2.5">
                  <input
                    required
                    value={customFoodName}
                    onChange={(e) => setCustomFoodName(e.target.value)}
                    placeholder="Food name (e.g. Besan Chilla)"
                    className={INPUT}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={customFoodServing}
                      onChange={(e) => setCustomFoodServing(e.target.value)}
                      placeholder="Serving (e.g. 2 pcs)"
                      className={INPUT}
                    />
                    <input
                      type="number"
                      min="1"
                      value={customFoodGrams}
                      onChange={(e) => setCustomFoodGrams(e.target.value)}
                      placeholder="Grams"
                      className={INPUT}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min="0"
                      required
                      value={customFoodCal}
                      onChange={(e) => setCustomFoodCal(e.target.value)}
                      placeholder="Calories (kcal)"
                      className={INPUT}
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      required
                      value={customFoodPro}
                      onChange={(e) => setCustomFoodPro(e.target.value)}
                      placeholder="Protein (g)"
                      className={INPUT}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={customFoodCarbs}
                      onChange={(e) => setCustomFoodCarbs(e.target.value)}
                      placeholder="Carbs (g)"
                      className={INPUT}
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      value={customFoodFats}
                      onChange={(e) => setCustomFoodFats(e.target.value)}
                      placeholder="Fats (g)"
                      className={INPUT}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loggingFood}
                    className="w-full rounded-xl bg-[#10B981] py-2.5 text-sm font-semibold text-[#0A0B0D] disabled:opacity-60"
                  >
                    {loggingFood ? 'Saving…' : 'Save & Log Food'}
                  </button>
                </form>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
