'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Check,
  CheckCircle2,
  Dumbbell,
  Flame,
  Plus,
  RefreshCw,
  Timer,
  Trash2,
  Utensils,
} from 'lucide-react';
import { openCashfreeCheckout, type CashfreeMode } from '@/lib/cashfree';

interface ProStatus {
  active: boolean;
  status: 'active' | 'expired' | 'pending' | 'none';
  expires_at: string | null;
  days_remaining: number | null;
  price_inr: number;
}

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
  last_logged_at: string;
}

interface SetRowState {
  setNumber: number;
  kg: string;
  reps: string;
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

const CARD = 'bg-white rounded-2xl border border-slate-200 shadow-sm';
const INPUT =
  'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15';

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
  const [customExercises, setCustomExercises] = useState<GeneratedExercise[]>([]);
  const [newExerciseName, setNewExerciseName] = useState('');

  // Sticky rest timer state
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Diet & Macros state
  const [dietType, setDietType] = useState<'veg' | 'eggetarian' | 'non_veg'>('veg');
  const [dietPlan, setDietPlan] = useState<DietPlanRow | null>(null);
  const [generatingDiet, setGeneratingDiet] = useState(false);
  const [nutritionLogs, setNutritionLogs] = useState<NutritionLogRow[]>([]);
  const [totals, setTotals] = useState({ calories: 0, protein_g: 0, carbs_g: 0, fats_g: 0 });
  const [catalog, setCatalog] = useState<IndianFoodItem[]>([]);
  const [mealSlot, setMealSlot] = useState<'breakfast' | 'lunch' | 'snack' | 'dinner'>('snack');
  const [customFoodName, setCustomFoodName] = useState('');
  const [customFoodCal, setCustomFoodCal] = useState('');
  const [customFoodPro, setCustomFoodPro] = useState('');
  const [loggingFood, setLoggingFood] = useState(false);

  const scopeQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (tenantId) p.set('tenant_id', tenantId);
    if (memberId) p.set('member_id', memberId);
    const qs = p.toString();
    return qs ? `?${qs}` : '';
  }, [tenantId, memberId]);

  const loadProData = useCallback(async () => {
    setLoading(true);
    try {
      const statusRes = await fetch(`/api/member/pro/status${scopeQuery}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const statusJson = (await statusRes.json()) as ProStatus & { ok?: boolean };
      if (statusRes.ok && statusJson.ok) {
        setPro(statusJson);
      }

      if (statusRes.ok && statusJson.active) {
        if (mode === 'workout') {
          const [planRes, logsRes] = await Promise.all([
            fetch(`/api/member/pro/workout/generate${scopeQuery}`, {
              credentials: 'same-origin',
              cache: 'no-store',
            }),
            fetch(`/api/member/pro/workout/logs${scopeQuery}`, {
              credentials: 'same-origin',
              cache: 'no-store',
            }),
          ]);
          const planJson = (await planRes.json()) as {
            ok?: boolean;
            plan?: WorkoutPlanRow | null;
            profile?: {
              weight_kg?: number | null;
              height_cm?: number | null;
              goal?: string | null;
              experience?: string | null;
              days_per_week?: number | null;
            } | null;
          };
          if (planRes.ok && planJson.ok) {
            setWorkoutPlan(planJson.plan ?? null);
            if (!planJson.plan) setShowProfileForm(true);
            if (planJson.profile) {
              if (planJson.profile.weight_kg) setWeightKg(String(planJson.profile.weight_kg));
              if (planJson.profile.height_cm) setHeightCm(String(planJson.profile.height_cm));
              if (planJson.profile.goal) setGoal(planJson.profile.goal);
              if (planJson.profile.experience) setExperience(planJson.profile.experience);
              if (planJson.profile.days_per_week) setDaysPerWeek(String(planJson.profile.days_per_week));
            }
          }
          const logsJson = (await logsRes.json()) as {
            ok?: boolean;
            exercise_history?: Record<string, ExerciseHistoryEntry>;
          };
          if (logsRes.ok && logsJson.ok && logsJson.exercise_history) {
            setHistoryMap(logsJson.exercise_history);
          }
        } else {
          const nutRes = await fetch(`/api/member/pro/nutrition${scopeQuery}`, {
            credentials: 'same-origin',
            cache: 'no-store',
          });
          const nutJson = (await nutRes.json()) as {
            ok?: boolean;
            logs?: NutritionLogRow[];
            totals?: { calories: number; protein_g: number; carbs_g: number; fats_g: number };
            diet_plan?: DietPlanRow | null;
            catalog?: IndianFoodItem[];
          };
          if (nutRes.ok && nutJson.ok) {
            setNutritionLogs(nutJson.logs ?? []);
            if (nutJson.totals) setTotals(nutJson.totals);
            if (nutJson.diet_plan) {
              setDietPlan(nutJson.diet_plan);
              setDietType(nutJson.diet_plan.diet_type);
            }
            if (nutJson.catalog) setCatalog(nutJson.catalog);
          }
        }
      }
    } catch {
      // keep silent UI fallback
    } finally {
      setLoading(false);
    }
  }, [mode, scopeQuery]);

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

  // Initialize Hevy-style set rows for each exercise when day/plan/history changes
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

  // Total session volume (sum(weight * reps) across completed sets) & PR count
  const sessionStats = useMemo(() => {
    let volumeKg = 0;
    let completedSets = 0;
    let prCount = 0;
    for (const rows of Object.values(setTables)) {
      for (const r of rows) {
        if (r.completed) {
          completedSets += 1;
          const w = Number(r.kg) || 0;
          const reps = Number(r.reps) || 0;
          volumeKg += w * reps;
          if (r.isPr) prCount += 1;
        }
      }
    }
    return { volumeKg: Math.round(volumeKg), completedSets, prCount };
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

  function updateSetField(exName: string, idx: number, field: 'kg' | 'reps', value: string) {
    setSetTables((prev) => {
      const rows = [...(prev[exName] ?? [])];
      if (!rows[idx]) return prev;
      rows[idx] = { ...rows[idx], [field]: value };
      return { ...prev, [exName]: rows };
    });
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
          rest_seconds: ex.rest_seconds,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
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
      const isPr = weightVal > 0 && weightVal > prevBest;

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
          weight_kg: Number(weightKg) || 70,
          goal,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; diet_plan?: DietPlanRow; error?: string };
      if (!res.ok || !json.ok || !json.diet_plan) {
        onFlash(json.error ?? 'Could not generate meal plan.');
        return;
      }
      setDietPlan(json.diet_plan);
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
      const res = await fetch('/api/member/pro/nutrition', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: tenantId,
          member_id: memberId,
          meal_slot: mealSlot,
          food_name: customFoodName.trim(),
          calories: Number(customFoodCal) || 0,
          protein_g: Number(customFoodPro) || 0,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        onFlash(json.error ?? 'Could not add food.');
        return;
      }
      setCustomFoodName('');
      setCustomFoodCal('');
      setCustomFoodPro('');
      await loadProData();
    } catch {
      onFlash('Could not add food.');
    } finally {
      setLoggingFood(false);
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
      <div className={`${CARD} p-6 text-center text-sm text-slate-500`}>
        Loading {mode === 'workout' ? 'Workout' : 'Diet & Macros'}…
      </div>
    );
  }

  // ---- Clean, Matte Native Paywall Strip (Zero Blur / Zero Dark Slabs) ----
  if (!pro?.active) {
    return (
      <section className={`${CARD} p-5 space-y-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
              Vyroniq Member Add-on
            </p>
            <h2 className="mt-0.5 text-lg font-bold tracking-tight text-slate-900">
              Pro Plan · ₹49/mo
            </h2>
          </div>
          <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700">
            30 days
          </span>
        </div>

        <ul className="space-y-2 border-t border-slate-100 pt-3 text-sm text-slate-700">
          <li className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>Custom AI Workout Splits</span>
          </li>
          <li className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>Set-by-set Tracker &amp; Rest Timer</span>
          </li>
          <li className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>Indian Diet &amp; Macro Counter</span>
          </li>
        </ul>

        <button
          type="button"
          disabled={checkoutBusy}
          onClick={() => void handleCheckout()}
          className="inline-flex w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60"
        >
          {checkoutBusy ? 'Starting checkout…' : 'Activate Pro · ₹49/mo'}
        </button>

        {pro?.status === 'pending' && (
          <p className="text-center text-xs font-medium text-amber-700">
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
      <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>Pro active until {proExpiryLabel}</span>
        </div>
        <button
          type="button"
          disabled={checkoutBusy}
          onClick={() => void handleCheckout()}
          className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50"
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
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Volume
                  </p>
                  <p className="text-sm font-bold tabular-nums text-slate-900">
                    {sessionStats.volumeKg.toLocaleString('en-IN')} kg
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Sets
                  </p>
                  <p className="text-sm font-bold tabular-nums text-slate-900">
                    {sessionStats.completedSets}
                  </p>
                </div>
                {sessionStats.prCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                    <Award className="h-3 w-3" />
                    {sessionStats.prCount} PR{sessionStats.prCount > 1 ? 's' : ''}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowProfileForm((v) => !v)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {showProfileForm ? 'Hide Split Setup' : workoutPlan ? 'Edit Split' : 'Setup Split'}
              </button>
            </div>
          </section>

          {/* Collapsible Split Setup Form */}
          {showProfileForm && (
            <section className={`${CARD} p-4`}>
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Dumbbell className="h-4 w-4 text-emerald-600" />
                Routine Setup
              </h3>
              <form onSubmit={handleGenerateWorkout} className="mt-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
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
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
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
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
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
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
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
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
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
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${generatingWorkout ? 'animate-spin' : ''}`} />
                  {generatingWorkout ? 'Generating Routine…' : workoutPlan ? 'Regenerate Routine' : 'Generate Routine'}
                </button>
              </form>
            </section>
          )}

          {/* Day Selector & Hevy-style Set Table */}
          {workoutPlan && days.length > 0 && currentDay && (
            <section className={`${CARD} p-4 space-y-3`}>
              <div>
                <p className="text-xs font-bold text-slate-900">{workoutPlan.plan_json.split_name}</p>
                <p className="text-[11px] text-slate-500">{currentDay.focus}</p>
              </div>

              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {days.map((d, idx) => (
                  <button
                    key={d.day}
                    type="button"
                    onClick={() => setActiveDayIdx(idx)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      idx === activeDayIdx
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {d.day}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Interactive Exercise Set Tables */}
          <div className="space-y-3">
            {activeExercises.map((ex) => {
              const prev = historyMap[ex.name];
              const rows = setTables[ex.name] ?? [];
              return (
                <section key={ex.name} className={`${CARD} p-4 space-y-2.5`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">{ex.name}</h4>
                      <p className="text-[11px] text-slate-500">
                        Target {ex.sets} × {ex.reps} · Rest {ex.rest_seconds}s
                        {prev ? ` · Best ${prev.best_weight_kg}kg` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => startRestTimer(ex.rest_seconds)}
                      className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700"
                    >
                      Timer {ex.rest_seconds}s
                    </button>
                  </div>

                  {/* Set Table Header */}
                  <div className="grid grid-cols-12 gap-1.5 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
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
                          row.completed ? 'bg-emerald-50/70' : 'bg-slate-50/60'
                        }`}
                      >
                        <div className="col-span-2 flex items-center justify-center gap-1 text-xs font-bold text-slate-700">
                          <span>{row.setNumber}</span>
                          {row.isPr && (
                            <span className="rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-800">
                              PR
                            </span>
                          )}
                        </div>
                        <div className="col-span-3 truncate text-[11px] text-slate-500">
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
                            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-center text-xs font-semibold tabular-nums text-slate-900 outline-none focus:border-emerald-600"
                          />
                        </div>
                        <div className="col-span-2">
                          <input
                            type="number"
                            min="1"
                            value={row.reps}
                            onChange={(e) => updateSetField(ex.name, idx, 'reps', e.target.value)}
                            placeholder={prev ? String(prev.last_reps) : '10'}
                            className="w-full rounded-lg border border-slate-200 bg-white px-1.5 py-1.5 text-center text-xs font-semibold tabular-nums text-slate-900 outline-none focus:border-emerald-600"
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
                                ? 'border-emerald-600 bg-emerald-600 text-white'
                                : 'border-slate-200 bg-white text-slate-500 hover:border-emerald-500 hover:text-emerald-600'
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
                    className="inline-flex w-full items-center justify-center gap-1 rounded-xl border border-dashed border-slate-200 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Set
                  </button>
                </section>
              );
            })}
          </div>

          {/* Add Custom Exercise */}
          <form onSubmit={handleAddCustomExercise} className={`${CARD} flex gap-2 p-3`}>
            <input
              value={newExerciseName}
              onChange={(e) => setNewExerciseName(e.target.value)}
              placeholder="Add exercise (e.g. Cable Flyes)"
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 outline-none focus:border-emerald-600 focus:bg-white"
            />
            <button
              type="submit"
              className="rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white"
            >
              Add
            </button>
          </form>

          {/* Sticky Bottom Rest Timer Strip */}
          {(timerSeconds > 0 || timerRunning) && (
            <div className="fixed inset-x-0 bottom-[68px] z-30 mx-auto max-w-md px-4">
              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-900 px-4 py-2.5 text-white shadow-lg">
                <div className="flex items-center gap-2">
                  <Timer className="h-4 w-4 text-emerald-400" />
                  <span className="text-xs font-medium text-slate-300">Rest</span>
                  <span className="font-mono text-base font-bold tabular-nums">
                    {Math.floor(timerSeconds / 60)}:{String(timerSeconds % 60).padStart(2, '0')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTimerSeconds((s) => Math.max(0, s - 15))}
                    className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200"
                  >
                    -15s
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimerSeconds((s) => s + 15)}
                    className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200"
                  >
                    +15s
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerRunning(false);
                      setTimerSeconds(0);
                    }}
                    className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white"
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
          {/* Daily Macro Progress */}
          <section className={`${CARD} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Flame className="h-4 w-4 text-emerald-600" />
                Today&apos;s Nutrition
              </h3>
              <span className="text-xs font-semibold text-slate-600">
                {totals.calories} / {dietPlan?.target_calories ?? 2200} kcal
              </span>
            </div>

            {[
              { label: 'Calories', val: totals.calories, target: dietPlan?.target_calories ?? 2200, unit: 'kcal', color: 'bg-emerald-600' },
              { label: 'Protein', val: totals.protein_g, target: dietPlan?.target_protein_g ?? 130, unit: 'g', color: 'bg-teal-600' },
              { label: 'Carbs', val: totals.carbs_g, target: dietPlan?.target_carbs_g ?? 240, unit: 'g', color: 'bg-sky-600' },
              { label: 'Fats', val: totals.fats_g, target: dietPlan?.target_fats_g ?? 60, unit: 'g', color: 'bg-amber-500' },
            ].map((bar) => {
              const pct = Math.min(100, Math.round((bar.val / Math.max(1, bar.target)) * 100));
              return (
                <div key={bar.label} className="space-y-1">
                  <div className="flex justify-between text-[11px] font-medium text-slate-600">
                    <span>{bar.label}</span>
                    <span className="tabular-nums">
                      {bar.val} / {bar.target} {bar.unit}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div className={`h-full rounded-full ${bar.color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </section>

          {/* Indian Diet Preset & Meal Plan */}
          <section className={`${CARD} p-4 space-y-3`}>
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Utensils className="h-4 w-4 text-emerald-600" />
              Indian Meal Plan
            </h3>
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
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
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
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${generatingDiet ? 'animate-spin' : ''}`} />
              {generatingDiet ? 'Building Meal Plan…' : 'Generate Indian Diet Plan'}
            </button>

            {dietPlan?.meals_json && dietPlan.meals_json.length > 0 && (
              <div className="space-y-2 pt-1">
                {dietPlan.meals_json.map((meal) => (
                  <div key={meal.slot} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                      <span>{meal.title}</span>
                      <span className="text-emerald-700">
                        {meal.calories} kcal · {meal.protein_g}g P
                      </span>
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                      {meal.items.map((it) => (
                        <li key={it}>• {it}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Quick-Add Indian Foods */}
          <section className={`${CARD} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Quick-Add Indian Foods</h3>
              <select
                value={mealSlot}
                onChange={(e) => setMealSlot(e.target.value as 'breakfast' | 'lunch' | 'snack' | 'dinner')}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700"
              >
                <option value="breakfast">Breakfast</option>
                <option value="lunch">Lunch</option>
                <option value="snack">Snack</option>
                <option value="dinner">Dinner</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {filteredCatalog.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={loggingFood}
                  onClick={() => void handleQuickAddFood(item)}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-left transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-slate-900">{item.name}</p>
                    <p className="text-[10px] text-slate-500">
                      {item.quantity_label} · {item.calories} kcal · {item.protein_g}g P
                    </p>
                  </div>
                  <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                </button>
              ))}
            </div>

            <form onSubmit={handleCustomFoodSubmit} className="grid grid-cols-4 gap-1.5 border-t border-slate-100 pt-2">
              <input
                value={customFoodName}
                onChange={(e) => setCustomFoodName(e.target.value)}
                placeholder="Custom food"
                className="col-span-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
              />
              <input
                type="number"
                min="0"
                value={customFoodCal}
                onChange={(e) => setCustomFoodCal(e.target.value)}
                placeholder="kcal"
                className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
              />
              <div className="flex gap-1">
                <input
                  type="number"
                  min="0"
                  value={customFoodPro}
                  onChange={(e) => setCustomFoodPro(e.target.value)}
                  placeholder="P(g)"
                  className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={loggingFood}
                  className="rounded-lg bg-slate-900 px-2.5 text-xs font-semibold text-white"
                >
                  Add
                </button>
              </div>
            </form>

            {nutritionLogs.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-100 pt-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Logged Today
                </p>
                {nutritionLogs.map((log) => (
                  <div key={log.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-800">
                        {log.food_name} {log.quantity_label ? `(${log.quantity_label})` : ''}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {log.meal_slot} · {log.calories} kcal · {log.protein_g}g protein
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteFood(log.id)}
                      className="p-1 text-slate-400 hover:text-rose-600"
                      title="Delete entry"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
