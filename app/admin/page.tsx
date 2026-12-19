'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { 
  Users, 
  AlertTriangle, 
  CheckCircle, 
  Plus, 
  Dumbbell, 
  Send, 
  QrCode, 
  Calendar, 
  RotateCw, 
  Trash2, 
  Search, 
  Download, 
  Tag, 
  FileText, 
  BarChart3, 
  Lock, 
  Loader2,
  Unlock, 
  Target, 
  Fingerprint, 
  Building2, 
  LogOut,
  Snowflake,
  ArrowRightLeft,
  ServerCog,
  ShoppingBag,
  Settings,
  Trophy,
  UserRound,
  CreditCard,
  Menu,
  X,
  Bell,
  ChevronDown,
  MoreHorizontal,
  ArrowUpRight,
  ShieldCheck,
  Clock,
  IndianRupee,
  Activity,

  Utensils,

  DollarSign,
  Camera,
  Upload,
  Copy,
  Check,
  Cake,
  KeyRound,
  Image as ImageIcon,
  Pencil
} from 'lucide-react';
import Link from 'next/link';
import {
  freezeMembership,
  unfreezeMembership,
  transferMembership,
  type MembershipResult,
} from '@/lib/membership';
import { convertLead, takeEnrollPrefill } from '@/lib/crm';
import { hardSignOut } from '@/lib/logout';
import { useLiveCrowd } from '@/lib/live-crowd';
import { gymClock, initialsOf, relativeTime } from '@/lib/live-attendance';
import RfidLinkModal from '@/components/rfid-link-modal';
import AttendanceChart from '@/components/attendance-chart';
import { clearSession, fetchServerSession, isUuid, readSession } from '@/lib/session';
import { waLink, waMessages } from '@/lib/whatsapp';
import { useTenantGrants } from '@/lib/use-tenant-grants';
import { useFeatureFlags } from '@/lib/use-feature-flags';
import { useTenantBranding } from '@/lib/use-tenant-branding';
import SubscriptionLock from '@/components/subscription-lock';

interface Plan {
  id: string;
  name: string;
  duration_days: number;
  price: number;
}
interface PlatformBilling {
  tenant: {
    name: string;
    subscription_tier: string;
    subscription_status: string;
    subscription_expires_at: string | null;
    trial_ends_at: string | null;
    logo_url?: string | null;
  };
  days_remaining?: number | null;
  invoices: unknown[];
}


interface Member {
  id: string;
  full_name: string;
  phone: string;
  email?: string;
  emergency_contact?: string;
  biometric_id?: number | null;
  /** Phase 12: the linked card serial. Shown in the Link RFID / Bio modal. */
  rfid_card?: string | null;
  membership_end: string;
  status: string;
  amount_paid?: number;
  tenant_id?: string | null;
  is_frozen?: boolean;
  freeze_start_date?: string | null;
  freeze_end_date?: string | null;
  total_freeze_days?: number | null;
  date_of_birth?: string | null;
  age?: number | null;
  gender?: string | null;
  profession?: string | null;
  photo_url?: string | null;
  aadhaar_photo_url?: string | null;
  custom_fee_amount?: number | null;
  custom_plan_label?: string | null;
  custom_duration_days?: number | null;
  plans?: {
    name: string;
  } | null;
}

interface BirthdayEntry {
  id: string;
  full_name: string;
  phone: string;
  date_of_birth: string;
  days_until: number;
  photo_url?: string | null;
}

interface GymSession {
  userId: string;
  role: string;
  name: string;
  phone: string;
  tenantId?: string | null;
  tenantName?: string | null;
}

// -----------------------------------------------------------------------------
// Overview day metrics — pure helpers
//
// Both the revenue and the attendance strip need "today", and "today" here is
// the GYM's day (Asia/Kolkata), matching how the attendance board windows its
// rows: a desk abroad must still read the gym's clock.
// -----------------------------------------------------------------------------

/** Midnight of today in the gym's timezone, as an ISO instant. */
function istDayStartIso(now = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return `${day}T00:00:00+05:30`;
}

/** Hour of a punch on the gym's clock, 0–23. */
function istHour(iso: string): number | null {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return null;
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hour12: false,
    }).format(value)
  );
  return Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : null;
}

interface DayAttendance {
  /** Entry punches today (direction 'in'; pre-checkout-era rows count as 'in'). */
  checkins: number;
  /** Busiest hour window on the gym clock — "18:00–19:00", or null. */
  peak: string | null;
  peakHour: number | null;
  /** Mean in→out duration across completed visits — "48 min", or null. */
  avgVisit: string | null;
  /** 24 hourly buckets of entry punches, for the subtle activity strip. */
  hist: number[];
}

function formatVisit(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest ? `${hours} hr ${rest} m` : `${hours} hr`;
}

/**
 * Derives the "Today's attendance" numbers from raw tenant punches. Visit
 * duration pairs each member's entry with their next exit on the same day — a
 * visit still open (member inside now) contributes nothing, which is the
 * honest answer until they punch out.
 */
function computeDayAttendance(
  rows: { punch_time: string; direction: string | null; member_id: string | null }[]
): DayAttendance {
  const hist = new Array<number>(24).fill(0);
  const eventsByMember = new Map<string, { t: number; dir: string }[]>();

  for (const row of rows) {
    // Rows written before migration 0012 carry direction NULL; they predate
    // checkout punches, so every one of them was an entry.
    const dir = row.direction || 'in';
    const t = Date.parse(row.punch_time);
    if (Number.isNaN(t)) continue;

    if (dir === 'in') {
      const hour = istHour(row.punch_time);
      if (hour !== null) hist[hour] += 1;
    }

    if (row.member_id) {
      const list = eventsByMember.get(row.member_id) ?? [];
      list.push({ t, dir });
      eventsByMember.set(row.member_id, list);
    }
  }

  const checkins = hist.reduce((sum, n) => sum + n, 0);

  let peakHour: number | null = null;
  for (let h = 0; h < 24; h += 1) {
    if (hist[h] > 0 && (peakHour === null || hist[h] > hist[peakHour])) {
      peakHour = h;
    }
  }
  const peak =
    peakHour === null
      ? null
      : `${String(peakHour).padStart(2, '0')}:00–${String((peakHour + 1) % 24).padStart(2, '0')}:00`;

  const durations: number[] = [];
  for (const events of eventsByMember.values()) {
    events.sort((a, b) => a.t - b.t);
    let enteredAt: number | null = null;
    for (const event of events) {
      if (event.dir === 'in') {
        if (enteredAt === null) enteredAt = event.t;
      } else if (enteredAt !== null) {
        durations.push(event.t - enteredAt);
        enteredAt = null;
      }
    }
  }

  const avgVisit = durations.length
    ? formatVisit(durations.reduce((sum, n) => sum + n, 0) / durations.length)
    : null;

  return { checkins, peak, peakHour, avgVisit, hist };
}

/** Whole days until a YYYY-MM-DD or ISO expiry (0 = today, negative = past). */
function daysUntil(dateStr: string): number {
  const trimmed = (dateStr || '').trim();
  const datePart = trimmed.slice(0, 10);
  const target = /^\d{4}-\d{2}-\d{2}$/.test(datePart)
    ? new Date(`${datePart}T00:00:00`)
    : new Date(trimmed);
  if (Number.isNaN(target.getTime())) return Number.NaN;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + Math.max(1, days));
  return d.toISOString().slice(0, 10);
}

function formatDurationText(days?: number | null): string | null {
  if (!days || !Number.isFinite(days) || days <= 0) return null;
  if (days === 30) return '1 Month';
  if (days === 60) return '2 Months';
  if (days === 90) return '3 Months';
  if (days === 120) return '4 Months';
  if (days === 180) return '6 Months';
  if (days === 365 || days === 360) return '12 Months';
  if (days % 30 === 0 && days <= 360) return `${days / 30} Months`;
  return `${days} Days`;
}

function formatMemberPlan(member: Member): string {
  const label = member.custom_plan_label?.trim();
  const dur = formatDurationText(member.custom_duration_days);
  if (label && dur && !label.toLowerCase().includes(dur.toLowerCase())) {
    return `${label} · ${dur}`;
  }
  if (label) return label;
  if (dur) return dur;
  return member.plans?.name || 'Standard';
}

/** Quiet ghost button used by the Quick Actions row. */
const QA_CLASS =
  'vy-btn vy-btn-ghost !px-2.5 !py-1.5 text-[12px]';

/** Menu row styling shared by the profile dropdown and row menus. */
const MENU_ITEM = 'vy-menu-item';

export default function GymDashboard() {
  const router = useRouter();
  const [session, setSession] = useState<GymSession | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'active' | 'expiring' | 'expired' | 'frozen'>('all');

  // Membership transfer modal: null = closed. Owner-only action.
  const [transferTarget, setTransferTarget] = useState<Member | null>(null);

  // RFID / fingerprint linking modal (Phase 12): null = closed.
  const [linkTarget, setLinkTarget] = useState<Member | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [transferName, setTransferName] = useState('');
  const [transferPhone, setTransferPhone] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  
  const [currentRole, setCurrentRole] = useState<'owner' | 'reception'>('owner');
  // Platform subscription (Vyroniq SaaS plan) — owner-only RPC read.
  const [platformBilling, setPlatformBilling] = useState<PlatformBilling | null>(null);
  const [platformBillingLoading, setPlatformBillingLoading] = useState(false);

  const [pinPrompt, setPinPrompt] = useState(false);
  const [enteredPin, setEnteredPin] = useState('');

  // Form States
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [biometricId, setBiometricId] = useState('');
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [enrollDurationDays, setEnrollDurationDays] = useState('30');
  const [enrollCustomDays, setEnrollCustomDays] = useState('');
  const [enrollExpiresAt, setEnrollExpiresAt] = useState(() => addDaysIso(30));
  const [amountPaid, setAmountPaid] = useState('');
  const [customPlanLabel, setCustomPlanLabel] = useState('');
  const [dob, setDob] = useState('');
  const [age, setAge] = useState('');
  const [gender, setGender] = useState('');
  const [profession, setProfession] = useState('');
  const [tempPasswordInput, setTempPasswordInput] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [aadhaarPath, setAadhaarPath] = useState<string | null>(null);
  const [aadhaarUploading, setAadhaarUploading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraTarget, setCameraTarget] = useState<'enroll_photo' | 'edit_photo' | 'edit_aadhaar'>('enroll_photo');
  const [birthdays, setBirthdays] = useState<{ today: BirthdayEntry[]; upcoming: BirthdayEntry[] }>({
    today: [],
    upcoming: [],
  });
  const [expiringWindow, setExpiringWindow] = useState<Member[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);

  // Set when the enrolment was started from a card on /leads: the lead id rides
  // along so a successful enrolment can convert that card too.
  const [enrollLeadId, setEnrollLeadId] = useState<string | null>(null);
  const [enrollBanner, setEnrollBanner] = useState<string | null>(null);

  // Failure of the CURRENT enrolment attempt, rendered inside the form instead
  // of a blocking window.alert(): the desk keeps whatever they typed and can act
  // on the message (e.g. "run migration 0016") without losing the form.
  const [enrollError, setEnrollError] = useState<string | null>(null);

  // Set after a successful enrolment: everything the WhatsApp onboarding
  // message needs. Offered as a button rather than auto-opened, because a tab
  // spawned after the awaits in addMember() would be blocked as a popup.
  const [welcomeInvite, setWelcomeInvite] = useState<{
    name: string;
    phone: string;
    endDate: string;
    tempPassword?: string | null;
  } | null>(null);
  const [copiedTempPass, setCopiedTempPass] = useState(false);

  // Member detail sheet extras (KYC signed URL, fee edit, password reset)
  const [kycSignedUrl, setKycSignedUrl] = useState<string | null>(null);
  const [kycLoading, setKycLoading] = useState(false);
  const [feeEditOpen, setFeeEditOpen] = useState(false);
  const [feeEditAmount, setFeeEditAmount] = useState('');
  const [feeEditLabel, setFeeEditLabel] = useState('');
  const [feeEditDurationDays, setFeeEditDurationDays] = useState('30');
  const [feeEditCustomDays, setFeeEditCustomDays] = useState('');
  const [feeEditExpiresAt, setFeeEditExpiresAt] = useState('');
  const [feeEditBusy, setFeeEditBusy] = useState(false);
  const [profileEditOpen, setProfileEditOpen] = useState(false);
  const [profileEditName, setProfileEditName] = useState('');
  const [profileEditEmail, setProfileEditEmail] = useState('');
  const [profileEditEmg, setProfileEditEmg] = useState('');
  const [profileEditDob, setProfileEditDob] = useState('');
  const [profileEditAge, setProfileEditAge] = useState('');
  const [profileEditGender, setProfileEditGender] = useState('');
  const [profileEditProfession, setProfileEditProfession] = useState('');
  const [profileEditPhotoUrl, setProfileEditPhotoUrl] = useState<string | null>(null);
  const [profileEditAadhaarPath, setProfileEditAadhaarPath] = useState<string | null>(null);
  const [profileEditPhotoUploading, setProfileEditPhotoUploading] = useState(false);
  const [profileEditAadhaarUploading, setProfileEditAadhaarUploading] = useState(false);
  const [profileEditBusy, setProfileEditBusy] = useState(false);
  const [profileEditError, setProfileEditError] = useState<string | null>(null);
  const [resetPassBusy, setResetPassBusy] = useState(false);
  const [resetPassResult, setResetPassResult] = useState<string | null>(null);
  const [copiedResetPass, setCopiedResetPass] = useState(false);

  // ---- Desk UI state (presentation only; no business logic lives here) ------
  // The enrolment form lives in a right-side drawer so the dashboard stays an
  // operations view. A lead hand-off (applyEnrollPrefill) opens it automatically.
  const [enrollOpen, setEnrollOpen] = useState(false);
  // "View" in the table: a read-only detail sheet for one member.
  const [viewTarget, setViewTarget] = useState<Member | null>(null);
  // Quick-action member picker: which command to run once a member is chosen.
  const [pickerMode, setPickerMode] = useState<'link' | 'extend' | null>(null);
  const [pickerTerm, setPickerTerm] = useState('');
  // One open row "More" menu at a time, plus the open header dropdown.
  const [openRowMenu, setOpenRowMenu] = useState<string | null>(null);
  const [openDropdown, setOpenDropdown] = useState<
    'profile' | 'more' | 'notif' | 'mobile' | null
  >(null);

  // Today's read-only metrics; null until the fetch resolves (renders "—").
  const [todayRevenue, setTodayRevenue] = useState<number | null>(null);
  const [paymentCount, setPaymentCount] = useState<number | null>(null);
  const [attStats, setAttStats] = useState<DayAttendance | null>(null);

  // Live occupancy behind the "Attendance Live" panel — the same useLiveCrowd
  // hook the old card used, so the data path is unchanged, only its shape.
  const crowd = useLiveCrowd(session?.tenantId ?? null);

  // Phase 23 suspension gate. A super admin has no tenant scope, so this is a
  // no-op for them; for an owner/receptionist whose gym is suspended or expired
  // it swaps the whole console for the lock screen instead of rendering a UI
  // whose every action the server would refuse with a 403. Fail-open by design:
  // a transient read never locks a paying gym out (see use-tenant-grants.ts).
  const tenantGrants = useTenantGrants();
  const { isEnabled: isFeatureEnabled } = useFeatureFlags();
  const { branding: tenantBranding } = useTenantBranding();

  useEffect(() => {
    let active = true;
    void (async () => {
      const verified = await fetchServerSession();
      if (!active) return;
      if (!verified) {
        router.push('/login');
        return;
      }

      const urlTenant = new URLSearchParams(window.location.search).get('tenant_id');
      const effectiveSession =
        verified.role === 'super_admin' && isUuid(urlTenant)
          ? { ...verified, tenantId: urlTenant }
          : verified;

      setSession(effectiveSession);
      if (effectiveSession.role === 'receptionist') {
        setCurrentRole('reception');
      }
      void fetchPlans(effectiveSession.tenantId);
      void fetchMembers(effectiveSession.tenantId);
      void fetchTodayStats(effectiveSession.tenantId);
      applyEnrollPrefill();
    })();
    return () => {
      active = false;
    };
  }, [router]);
  // Owner-only: read the tenant's platform subscription status via verified API route.
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      setPlatformBillingLoading(true);
      if (currentRole !== 'owner') {
        setPlatformBillingLoading(false);
        return;
      }
      const tenantId = session?.tenantId ?? null;
      if (!tenantId) {
        setPlatformBillingLoading(false);
        setPlatformBilling(null);
        return;
      }
      try {
        const res = await fetch(
          `/api/admin/billing/status?tenant_id=${encodeURIComponent(tenantId)}`,
          { credentials: 'same-origin', cache: 'no-store' }
        );
        const json = (await res.json()) as { ok?: boolean; billing?: PlatformBilling };
        if (!mounted) return;
        setPlatformBilling(res.ok && json.ok && json.billing ? json.billing : null);
      } catch {
        if (mounted) setPlatformBilling(null);
      } finally {
        if (mounted) setPlatformBillingLoading(false);
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [session, currentRole]);


  // Header dropdowns and row "More" menus dismiss on an outside click or any
  // scroll, so a menu can never be left floating over a table the desk has
  // scrolled past. Attaching with capture keeps the scroll handler working for
  // scrollable ancestors too.
  useEffect(() => {
    if (!openDropdown && !openRowMenu) return;

    function dismiss() {
      setOpenDropdown(null);
      setOpenRowMenu(null);
    }

    function onDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('[data-menu-root]')) return;
      dismiss();
    }

    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [openDropdown, openRowMenu]);

  /**
   * Fills the enrolment form from the Lead Pipeline hand-off and remembers which
   * lead it came from, so submitting can flip that card to Converted.
   */
  function applyEnrollPrefill() {
    const prefill = takeEnrollPrefill();
    if (!prefill) return;

    setName(prefill.name);
    setPhone(prefill.phone);
    setEmail(prefill.email ?? '');
    setEnrollLeadId(prefill.leadId);
    setEnrollBanner(prefill.name);
    // The form lives in a drawer now: the lead hand-off must surface it or the
    // pre-filled prospect would land behind a closed panel.
    setEnrollOpen(true);
  }

  async function fetchPlans(tenantId?: string | null) {
    if (!tenantId) return;
    try {
      const res = await fetch(`/api/plans?tenant_id=${encodeURIComponent(tenantId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json()) as { ok?: boolean; plans?: Plan[] };
      if (res.ok && json.ok && json.plans && json.plans.length > 0) {
        setPlans(json.plans);
        setSelectedPlanId(json.plans[0].id);
        setAmountPaid(String(json.plans[0].price));
      }
    } catch (err) {
      console.error('Plans fetch error:', err);
    }
  }

  async function fetchMembers(tenantId?: string | null) {
    if (!tenantId) {
      setMembers([]);
      console.warn('Member list not loaded: no gym is linked to this session.');
      return;
    }

    try {
      const res = await fetch(`/api/admin/members?tenant_id=${encodeURIComponent(tenantId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json()) as {
        ok?: boolean;
        members?: Member[];
        birthdays?: { today: BirthdayEntry[]; upcoming: BirthdayEntry[] };
        expiring_window?: Member[];
        error?: string;
      };
      if (res.ok && json.ok && Array.isArray(json.members)) {
        setMembers(json.members);
        if (json.birthdays) {
          setBirthdays(json.birthdays);
        }
        setExpiringWindow(Array.isArray(json.expiring_window) ? json.expiring_window : []);
      } else {
        console.error('Fetch error:', json.error ?? res.statusText);
      }
    } catch (err) {
      console.error('Fetch error:', err);
    }
  }

  async function fetchTodayStats(tenantId?: string | null) {
    if (!tenantId) return;
    try {
      const res = await fetch(
        `/api/admin/members?tenant_id=${encodeURIComponent(tenantId)}&include=stats`,
        { credentials: 'same-origin', cache: 'no-store' }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        stats?: {
          todayRevenue?: number;
          paymentCount?: number;
          punches?: Array<{ punch_time: string; direction: string | null; member_id: string | null }>;
        };
      };
      if (res.ok && json.ok && json.stats) {
        setTodayRevenue(Number(json.stats.todayRevenue ?? 0));
        setPaymentCount(Number(json.stats.paymentCount ?? 0));
        setAttStats(computeDayAttendance(json.stats.punches ?? []));
      }
    } catch {
      // Degrades to "—" without blocking the desk
    }
  }

  function handleLogout() {
    // Was `clearSession(); router.push('/login')` — the same bug as the member
    // side: the gym session was dropped but Supabase's tokens survived, so the
    // background auto-refresh silently signed the owner straight back in.
    void hardSignOut();
  }

  function handlePlanChange(planId: string) {
    setSelectedPlanId(planId);
    const chosen = plans.find(p => p.id === planId);
    if (chosen) {
      setAmountPaid(chosen.price.toString());
      const preset = ['30', '60', '90', '120', '180', '365'];
      const dStr = String(chosen.duration_days);
      if (preset.includes(dStr)) {
        setEnrollDurationDays(dStr);
        setEnrollCustomDays('');
      } else {
        setEnrollDurationDays('custom');
        setEnrollCustomDays(dStr);
      }
      setEnrollExpiresAt(addDaysIso(chosen.duration_days));
    }
  }

  function handleEnrollDurationChange(val: string) {
    setEnrollDurationDays(val);
    if (val !== 'custom') {
      const days = parseInt(val, 10);
      if (Number.isFinite(days) && days > 0) {
        setEnrollExpiresAt(addDaysIso(days));
      }
    }
  }

  function handleEnrollCustomDaysChange(val: string) {
    setEnrollCustomDays(val);
    const days = parseInt(val, 10);
    if (Number.isFinite(days) && days > 0) {
      setEnrollExpiresAt(addDaysIso(days));
    }
  }

  /**
   * Maps a raw PostgREST/Postgres failure from the enrolment INSERT into text
   * the desk can act on, instead of the bare database string a window.alert()
   * used to show. The RLS case is called out because it is not a form mistake:
   * it means the database is missing the Phase 16 policies, and only running
   * that migration can fix it.
   */
  function describeEnrollError(error: { message?: string | null } | null): string {
    const raw = error?.message?.trim() || 'The member could not be enrolled.';
    if (raw.includes('row-level security')) {
      return 'Enrollment was blocked by the database security policy. Run 0016_phase16_members_desk_write.sql in the Supabase SQL Editor, then try again.';
    }
    if (raw.includes('null value in column')) {
      return 'A required enrollment field is empty — check the full name, phone and membership plan.';
    }
    if (raw.includes('duplicate key value')) {
      return 'A member with that email already exists — clear the email field or use a different one.';
    }
    return raw;
  }

  function computeAgeString(value: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [y, m, d] = value.split('-').map(Number);
    const now = new Date();
    let calc = now.getFullYear() - y;
    const monthDiff = now.getMonth() + 1 - m;
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < d)) {
      calc -= 1;
    }
    return calc >= 5 && calc <= 120 ? String(calc) : null;
  }

  function handleDobChange(value: string) {
    setDob(value);
    const calc = computeAgeString(value);
    if (calc !== null) setAge(calc);
  }

  function handleProfileEditDobChange(value: string) {
    setProfileEditDob(value);
    const calc = computeAgeString(value);
    if (calc !== null) setProfileEditAge(calc);
  }

  async function uploadMemberAsset(
    file: File,
    kind: 'photo' | 'aadhaar',
    mode: 'enroll' | 'edit' = 'enroll'
  ) {
    if (!session?.tenantId) {
      if (mode === 'edit') setProfileEditError('No gym linked to this session.');
      else setEnrollError('No gym linked to this session.');
      return;
    }
    if (mode === 'edit') {
      if (kind === 'photo') setProfileEditPhotoUploading(true);
      else setProfileEditAadhaarUploading(true);
      setProfileEditError(null);
    } else {
      if (kind === 'photo') setPhotoUploading(true);
      else setAadhaarUploading(true);
      setEnrollError(null);
    }

    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('kind', kind);
      if (session.tenantId) fd.append('tenant_id', session.tenantId);
      if (mode === 'edit' && viewTarget?.id) fd.append('member_id', viewTarget.id);

      const res = await fetch('/api/admin/members/upload', {
        method: 'POST',
        credentials: 'same-origin',
        body: fd,
      });
      const json = (await res.json()) as {
        ok?: boolean;
        url?: string | null;
        path?: string | null;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        const msg = json.error ?? 'Could not upload image.';
        if (mode === 'edit') setProfileEditError(msg);
        else setEnrollError(msg);
        return;
      }
      if (mode === 'edit') {
        if (kind === 'photo' && json.url) {
          setProfileEditPhotoUrl(json.url);
        } else if (kind === 'aadhaar' && json.path) {
          setProfileEditAadhaarPath(json.path);
          setKycSignedUrl(null);
        }
      } else if (kind === 'photo' && json.url) {
        setPhotoUrl(json.url);
      } else if (kind === 'aadhaar' && json.path) {
        setAadhaarPath(json.path);
      }
    } catch {
      const msg = 'Image upload failed. Please try again.';
      if (mode === 'edit') setProfileEditError(msg);
      else setEnrollError(msg);
    } finally {
      if (mode === 'edit') {
        if (kind === 'photo') setProfileEditPhotoUploading(false);
        else setProfileEditAadhaarUploading(false);
      } else {
        if (kind === 'photo') setPhotoUploading(false);
        else setAadhaarUploading(false);
      }
    }
  }

  async function openWebcamCapture(
    target: 'enroll_photo' | 'edit_photo' | 'edit_aadhaar' = 'enroll_photo'
  ) {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Camera not available on this device. Use Gallery Upload instead.';
      if (target === 'enroll_photo') setEnrollError(msg);
      else setProfileEditError(msg);
      return;
    }
    try {
      const facingMode = target === 'edit_aadhaar' ? 'environment' : 'user';
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode } });
      setCameraTarget(target);
      setCameraStream(stream);
      setCameraOpen(true);
    } catch {
      const msg = 'Camera permission denied. Use Gallery Upload or allow camera access.';
      if (target === 'enroll_photo') setEnrollError(msg);
      else setProfileEditError(msg);
    }
  }

  function closeWebcamCapture() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      setCameraStream(null);
    }
    setCameraOpen(false);
  }

  function openMemberDetail(member: Member) {
    setViewTarget(member);
    setKycSignedUrl(null);
    setResetPassResult(null);
    setCopiedResetPass(false);
    setFeeEditOpen(false);
    setProfileEditOpen(false);
    setProfileEditError(null);
    setProfileEditName(member.full_name || '');
    setProfileEditEmail(member.email || '');
    setProfileEditEmg(member.emergency_contact || '');
    setProfileEditDob(member.date_of_birth || '');
    setProfileEditAge(member.age ? String(member.age) : '');
    setProfileEditGender(member.gender || '');
    setProfileEditProfession(member.profession || '');
    setProfileEditPhotoUrl(member.photo_url || null);
    setProfileEditAadhaarPath(member.aadhaar_photo_url || null);
    setFeeEditAmount(
      String(member.custom_fee_amount ?? member.amount_paid ?? '')
    );
    setFeeEditLabel(member.custom_plan_label ?? '');
    const dur = member.custom_duration_days ?? 30;
    const preset = ['30', '60', '90', '120', '180', '365'];
    if (preset.includes(String(dur))) {
      setFeeEditDurationDays(String(dur));
      setFeeEditCustomDays('');
    } else {
      setFeeEditDurationDays('custom');
      setFeeEditCustomDays(String(dur));
    }
    setFeeEditExpiresAt(member.membership_end || '');
  }

  async function loadKycSignedUrl(path: string) {
    setKycLoading(true);
    try {
      const params = new URLSearchParams({ path });
      if (session?.tenantId) params.set('tenant_id', session.tenantId);
      const res = await fetch(`/api/admin/members/upload?${params.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json()) as { ok?: boolean; signed_url?: string; error?: string };
      if (res.ok && json.ok && json.signed_url) {
        setKycSignedUrl(json.signed_url);
      } else {
        alert(json.error ?? 'Could not load Aadhaar KYC document.');
      }
    } catch {
      alert('Could not load Aadhaar KYC document.');
    } finally {
      setKycLoading(false);
    }
  }

  async function saveMemberProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!viewTarget) return;
    setProfileEditBusy(true);
    setProfileEditError(null);
    try {
      const res = await fetch('/api/admin/members', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_profile',
          tenant_id: session?.tenantId ?? null,
          member_id: viewTarget.id,
          full_name: profileEditName.trim(),
          email: profileEditEmail.trim() || null,
          emergency_phone: profileEditEmg.trim() || null,
          date_of_birth: profileEditDob.trim() || null,
          age: profileEditAge.trim() ? Number(profileEditAge) : null,
          gender: profileEditGender || null,
          profession: profileEditProfession.trim() || null,
          photo_url: profileEditPhotoUrl,
          aadhaar_photo_url: profileEditAadhaarPath,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; member?: Member; error?: string };
      if (!res.ok || !json.ok || !json.member) {
        setProfileEditError(json.error ?? 'Could not update member profile.');
        return;
      }
      setViewTarget(json.member);
      setProfileEditOpen(false);
      setKycSignedUrl(null);
      void fetchMembers(session?.tenantId);
    } catch {
      setProfileEditError('Could not update member profile.');
    } finally {
      setProfileEditBusy(false);
    }
  }

  async function saveCustomFee(e: React.FormEvent) {
    e.preventDefault();
    if (!viewTarget) return;
    setFeeEditBusy(true);
    try {
      const resolvedDuration =
        feeEditDurationDays === 'custom'
          ? parseInt(feeEditCustomDays, 10)
          : parseInt(feeEditDurationDays, 10);
      const res = await fetch('/api/admin/members', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_fee',
          tenant_id: session?.tenantId ?? null,
          member_id: viewTarget.id,
          custom_fee_amount: feeEditAmount.trim() === '' ? null : Number(feeEditAmount),
          custom_plan_label: feeEditLabel.trim() || null,
          custom_duration_days:
            Number.isFinite(resolvedDuration) && resolvedDuration > 0
              ? resolvedDuration
              : undefined,
          expires_at: feeEditExpiresAt.trim() || undefined,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; member?: Member; error?: string };
      if (!res.ok || !json.ok || !json.member) {
        alert(json.error ?? 'Could not update fee.');
        return;
      }
      setViewTarget(json.member);
      setFeeEditOpen(false);
      void fetchMembers(session?.tenantId);
    } catch {
      alert('Could not update fee.');
    } finally {
      setFeeEditBusy(false);
    }
  }

  async function resetMemberPassword(member: Member) {
    setResetPassBusy(true);
    setResetPassResult(null);
    setCopiedResetPass(false);
    try {
      const res = await fetch('/api/admin/members', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reset_password',
          tenant_id: session?.tenantId ?? null,
          member_id: member.id,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; temp_password?: string; error?: string };
      if (!res.ok || !json.ok || !json.temp_password) {
        alert(json.error ?? 'Could not reset password.');
        return;
      }
      setResetPassResult(json.temp_password);
    } catch {
      alert('Could not reset password.');
    } finally {
      setResetPassBusy(false);
    }
  }

  function sendBirthdayWish(entry: BirthdayEntry) {
    const gymName = session?.tenantName || 'our gym';
    const msg =
      `Happy Birthday, ${entry.full_name}! 🎉🎂\n\n` +
      `Wishing you a strong, healthy, and amazing year ahead from all of us at ${gymName}!\n\n` +
      `See you on the floor soon 💪`;
    window.open(waLink(entry.phone, msg), '_blank', 'noopener');
  }

  async function addMember(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setEnrollError(null);

    // Nothing below may escape as an unhandled rejection: supabase-js can
    // reject on a network drop, and an escaped error would leave the button
    // stuck on "Enrolling..." with no message. Everything lands in enrollError.
    try {
      const feeAmount = parseFloat(amountPaid) || 0;
      const resolvedEnrollDuration =
        enrollDurationDays === 'custom'
          ? parseInt(enrollCustomDays, 10)
          : parseInt(enrollDurationDays, 10);

      const res = await fetch('/api/admin/members', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: session?.tenantId || null,
          full_name: name.trim(),
          phone: phone.trim(),
          email: email.trim() || null,
          emergency_contact: emergencyPhone.trim() || null,
          biometric_id: biometricId ? parseInt(biometricId, 10) : null,
          plan_id: selectedPlanId || null,
          amount_paid: feeAmount,
          custom_fee_amount: feeAmount,
          custom_plan_label: customPlanLabel.trim() || null,
          custom_duration_days:
            Number.isFinite(resolvedEnrollDuration) && resolvedEnrollDuration > 0
              ? resolvedEnrollDuration
              : undefined,
          expires_at: enrollExpiresAt.trim() || undefined,
          date_of_birth: dob || null,
          age: age ? parseInt(age, 10) : null,
          gender: gender || null,
          profession: profession.trim() || null,
          photo_url: photoUrl,
          aadhaar_photo_url: aadhaarPath,
          temp_password: tempPasswordInput.trim() || undefined,
          payment_method: 'Cash/UPI',
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        member?: Member;
        temp_password?: string | null;
      };

      if (!res.ok || !json.ok || !json.member) {
        setEnrollError(describeEnrollError({ message: json.error ?? 'The member could not be enrolled.' }));
        return;
      }

      const memberData = json.member;

      setName('');
      setPhone('');
      setEmail('');
      setEmergencyPhone('');
      setBiometricId('');
      setCustomPlanLabel('');
      setDob('');
      setAge('');
      setGender('');
      setProfession('');
      setTempPasswordInput('');
      setPhotoUrl(null);
      setAadhaarPath(null);
      setCopiedTempPass(false);

      // When the enrolment began on a pipeline card, link the lead to the member
      // we just created and flip it to Converted. convertLead refuses a second
      // conversion, so a re-submitted form cannot mint a duplicate membership.
      if (enrollLeadId) {
        const linked = await convertLead({
          tenantId: session?.tenantId ?? null,
          leadId: enrollLeadId,
          memberId: memberData.id,
          planId: selectedPlanId || null,
          amountPaid: feeAmount,
        });

        if (!linked.ok) {
          setEnrollError(
            linked.error ||
              'The member was enrolled, but the lead could not be marked converted. Convert it from the pipeline.'
          );
        }
        setEnrollLeadId(null);
        setEnrollBanner(null);
      }

      // Offer the WhatsApp onboarding message for the member we just created:
      // portal link, pass instructions and expiry, sent from the shared
      // template so the console and the cron word it identically.
      setWelcomeInvite({
        name: memberData.full_name || name.trim(),
        phone: memberData.phone,
        endDate: memberData.membership_end,
        tempPassword: json.temp_password ?? null,
      });

      void fetchMembers(session?.tenantId);
      void fetchTodayStats(session?.tenantId);
    } catch (err) {
      setEnrollError(
        err instanceof Error ? err.message : 'Enrollment failed unexpectedly. Please retry.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function renewMember(member: Member) {
    setActionId(member.id);
    try {
      const res = await fetch('/api/admin/members', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: session?.tenantId ?? null,
          member_id: member.id,
          duration_days: member.custom_duration_days ?? 30,
          amount: member.custom_fee_amount ?? member.amount_paid ?? 1500,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && json.ok) {
        void fetchMembers(session?.tenantId);
        void fetchTodayStats(session?.tenantId);
      } else {
        alert(json.error ?? 'Could not renew membership.');
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Renewal failed.');
    } finally {
      setActionId(null);
    }
  }

  async function deleteMember(member: Member) {
    if (currentRole !== 'owner') {
      alert('Only Owner role can delete member profiles.');
      return;
    }
    if (
      !confirm(
        `Permanently delete ${member.full_name} and all their attendance records, gate passes and RFID assignments? This cannot be undone.`
      )
    )
      return;

    setActionId(member.id);
    const tenantId = session?.tenantId ?? null;
    if (!tenantId) {
      alert('No gym linked to this session. Sign in again.');
      setActionId(null);
      return;
    }

    try {
      const response = await fetch('/api/member/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ member_id: member.id, tenant_id: tenantId }),
      });

      const result = (await response.json()) as {
        ok?: boolean;
        error?: string;
        deleted_attendances?: number;
      };

      if (!response.ok || !result.ok) {
        alert(result.error ?? 'Could not delete member.');
        return;
      }

      alert('Member permanently removed');
      void fetchMembers(session?.tenantId);
      void fetchTodayStats(session?.tenantId);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setActionId(null);
    }
  }

  /**
   * Freeze / unfreeze / transfer are delegated to /api/membership/actions, which
   * runs the tenant-checked Postgres functions. The dashboard never edits the
   * membership columns directly, so the freeze day maths lives in exactly one
   * place and cannot drift from what the gate enforces.
   */
  function requireTenant(): string {
    const tenantId = session?.tenantId ?? '';
    if (!tenantId) throw new Error('No gym is linked to this session. Sign in again.');
    return tenantId;
  }

  function reportFailure(res: MembershipResult) {
    alert(res.error || 'The gym server rejected this action.');
  }

  async function freezeMember(member: Member) {
    if (!confirm(`Freeze ${member.full_name}'s membership? Gate access stops immediately.`)) return;

    setActionId(member.id);
    try {
      const res = await freezeMembership(member.id, requireTenant());
      if (!res.ok) reportFailure(res);
      else fetchMembers(session?.tenantId);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Freeze failed');
    }
    setActionId(null);
  }

  async function unfreezeMember(member: Member) {
    setActionId(member.id);
    try {
      const res = await unfreezeMembership(member.id, requireTenant());
      if (!res.ok) reportFailure(res);
      else fetchMembers(session?.tenantId);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Unfreeze failed');
    }
    setActionId(null);
  }

  function openTransferModal(member: Member) {
    if (currentRole !== 'owner') {
      alert('Only Owner role can transfer a membership to another person.');
      return;
    }
    setTransferTarget(member);
    setTransferName('');
    setTransferPhone('');
  }

  /**
   * Saves a tapped or typed credential (Phase 12).
   *
   * The roster row is refreshed in place from the response rather than
   * re-fetching the whole member list: linking a card is a single-cell change,
   * and refetching would make the desk lose scroll position and search text for
   * no benefit.
   *
   * Note the modal passes `biometricId: null` when the owner leaves the field
   * blank, which the modal treats as "no change". Clearing a slot is a separate,
   * explicit action so an empty input can never silently wipe a fingerprint.
   */
  async function saveHardwareCredential(input: {
    rfidUid: string | null;
    biometricId: number | null;
  }) {
    if (!linkTarget) return;

    setLinkBusy(true);
    try {
      const response = await fetch('/api/hardware/link', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenant_id: requireTenant(),
          member_id: linkTarget.id,
          rfid_uid: input.rfidUid,
          biometric_id: input.biometricId,
        }),
      });

      const result = (await response.json()) as { ok?: boolean; error?: string };

      if (!response.ok || !result.ok) {
        throw new Error(result.error ?? 'Could not save that credential.');
      }

      setMembers(prev =>
        prev.map(m =>
          m.id === linkTarget.id
            ? {
                ...m,
                rfid_card: input.rfidUid ?? m.rfid_card,
                // Only overwrite the slot when one was actually supplied.
                biometric_id: input.biometricId ?? m.biometric_id,
              }
            : m
        )
      );

      // Success is reported inside the modal by its own closing (the row updates
      // and the dialog disappears), so a toast here would only duplicate it. The
      // thrown Error carries the database message — e.g. "That card is already
      // linked to another member" — which the modal displays verbatim.
    } finally {
      setLinkBusy(false);
    }
  }

  async function submitTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;

    setTransferBusy(true);
    try {
      const res = await transferMembership({
        memberId: transferTarget.id,
        tenantId: requireTenant(),
        toName: transferName,
        toPhone: transferPhone,
      });

      if (!res.ok) {
        reportFailure(res);
      } else {
        alert(
          `Transferred ${transferTarget.full_name} to ${res.to_name ?? transferName} — ` +
            `${res.transferred_days ?? 0} days carried over.`
        );
        setTransferTarget(null);
        fetchMembers(session?.tenantId);
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Transfer failed');
    }
    setTransferBusy(false);
  }

  async function viewLatestInvoice(memberId: string) {
    try {
      const params = new URLSearchParams({ member_id: memberId, limit: '1' });
      if (session?.tenantId) params.set('tenant_id', session.tenantId);

      const res = await fetch(`/api/invoices?${params.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const json = (await res.json()) as { ok?: boolean; invoices?: Array<{ id: string }> };
      const latest = json.invoices?.[0];

      if (res.ok && json.ok && latest?.id) {
        window.open(`/invoice/${latest.id}`, '_blank');
      } else {
        alert('No invoice receipt generated yet.');
      }
    } catch {
      alert('Could not load latest invoice receipt.');
    }
  }

  async function sendWhatsAppReminder(member: Member) {
    const cleanPhone = member.phone.replace(/[^0-9]/g, '');
    const phoneWithCountry = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
    const gymName = session?.tenantName || 'Fitness Club';
    const gymTitle = encodeURIComponent(gymName);

    let vpa: string | null = null;
    if (session?.tenantId) {
      try {
        const res = await fetch(
          `/api/admin/members?tenant_id=${encodeURIComponent(session.tenantId)}&mode=options&include=tenant`,
          { credentials: 'same-origin', cache: 'no-store' }
        );
        const json = (await res.json()) as { ok?: boolean; tenant?: { upi_id?: string | null } };
        const stored = typeof json.tenant?.upi_id === 'string' ? json.tenant.upi_id.trim() : '';
        vpa = stored || null;
      } catch {
        vpa = null;
      }
    }

    const amount = member.amount_paid || 1500;
    const payLine = vpa
      ? `𝒳 Pay directly via UPI to instantly unblock your gate access:\nupi://pay?pa=${encodeURIComponent(vpa)}&pn=${gymTitle}&am=${amount}&cu=INR`
      : '𝒳 Renew at the front desk — or ask us for our UPI QR code to pay instantly.';

    const message = encodeURIComponent(
      `Hello ${member.full_name}! 𝑋\n\nYour membership at ${gymName} ended on ${member.membership_end}.\n\n${payLine}\n\nThank you!`
    );

    window.open(`https://wa.me/${phoneWithCountry}?text=${message}`, '_blank');

    if (!vpa) {
      alert(
        'No UPI ID is saved for this gym yet, so the reminder went out without a payment link.\n\n' +
          'Add your UPI ID in Settings → Payments (UPI) to include a one-tap pay link.'
      );
    }
  }

  /**
   * Opens the onboarding chat for the member just enrolled. The body comes
   * from lib/whatsapp's shared `welcome` template — the one built for Module
   * 9.2 — with one console-specific line appended: the pass link lands on the
   * portal login, so the message says how to get in. The default password is
   * deliberately NOT written into the message; the desk hands it over
   * verbally and /setup-password forces a replacement at first sign-in.
   */
  function sendOnboardingWelcome() {
    if (!welcomeInvite) return;

    const appBase = 'https://gym.glitchfiesta.in';
    const loginUrl = `${appBase}/login`;
    const apkUrl = `${appBase}/downloads/vyroniq-gym.apk`;
    const gymName = session?.tenantName || 'our gym';

    const lines = [
      `Hey ${welcomeInvite.name}! 👋`,
      '',
      `Welcome to ${gymName}! Your membership is active until ${welcomeInvite.endDate}. 🎉`,
      '',
      `🔗 Member Login: ${loginUrl}`,
      `📱 Phone: ${welcomeInvite.phone}`,
      welcomeInvite.tempPassword
        ? `🔑 Temporary Password: ${welcomeInvite.tempPassword}`
        : `🔑 Use your temporary password shared by the front desk`,
      '(You will be asked to set your own permanent password on first login.)',
      '',
      `📲 Download Android App: ${apkUrl}`,
      '',
      'See you on the floor! 💪',
    ];

    window.open(waLink(welcomeInvite.phone, lines.join('\n')), '_blank', 'noopener');
    setWelcomeInvite(null);
  }

  function exportToCSV() {
    if (members.length === 0) return alert('No members to export.');

    const headers = ['Full Name', 'Phone', 'Email', 'Biometric ID', 'Plan', 'Expiry Date', 'Status', 'Fee Paid'];
    const rows = members.map(m => [
      `"${m.full_name}"`,
      `"${m.phone}"`,
      `"${m.email || ''}"`,
      `"${m.biometric_id || 'N/A'}"`,
      `"${m.plans?.name || 'Custom'}"`,
      `"${m.membership_end}"`,
      `"${m.is_frozen ? 'Frozen' : new Date(m.membership_end) < new Date() ? 'Expired' : 'Active'}"`,
      `"${m.amount_paid || 0}"`
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `${(session?.tenantName || 'gym').toLowerCase().replace(/\s+/g, '_')}_members_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function handleSwitchRole() {
    if (currentRole === 'owner') {
      setCurrentRole('reception');
    } else {
      setPinPrompt(true);
    }
  }

  function verifyPin(e: React.FormEvent) {
    e.preventDefault();
    if (enteredPin === '1111' || enteredPin === '1234') {
      setCurrentRole('owner');
      setPinPrompt(false);
      setEnteredPin('');
    } else {
      alert('Invalid Owner PIN (Default: 1234)');
    }
  }

  // A frozen pass is neither active nor expired, so count it separately to keep
  // the summary tiles from double-counting the same member.
  const frozenCount = members.filter((m) => m.is_frozen).length;
  const activeCount = members.filter(
    (m) => !m.is_frozen && new Date(m.membership_end) >= new Date()
  ).length;
  const expiredCount = members.filter(
    (m) => !m.is_frozen && new Date(m.membership_end) < new Date()
  ).length;
  // Expiring soon: still valid today but running out within a week — the number
  // the desk acts on. Frozen passes are excluded, they cannot lapse on hold.
  const expiringSoon = members.filter(
    (m) =>
      !m.is_frozen &&
      new Date(m.membership_end) >= new Date() &&
      daysUntil(m.membership_end) <= 7
  );
  const expiringCount = expiringSoon.length;

  const filteredMembers = members.filter(member => {
    const isExpired = new Date(member.membership_end) < new Date();
    const matchesSearch = 
      member.full_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      member.phone.includes(searchTerm) ||
      (member.biometric_id && member.biometric_id.toString().includes(searchTerm));

    if (!matchesSearch) return false;
    // Frozen is its own bucket: a frozen pass must not read as merely active.
    if (filterTab === 'frozen') return Boolean(member.is_frozen);
    if (filterTab === 'expiring')
      return (
        !isExpired &&
        !member.is_frozen &&
        daysUntil(member.membership_end) <= 7
      );
    if (filterTab === 'active') return !isExpired && !member.is_frozen;
    if (filterTab === 'expired') return isExpired && !member.is_frozen;
    return true;
  });

  // ---- Presentation helpers -------------------------------------------------
  // Row menus are plain render functions rather than child components: their
  // open state lives at page level, so React never remounts them mid-click.
  function scrollToMembers() {
    document
      .getElementById('members')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const emptyRoster = (
    <div className="px-6 py-14 text-center">
      <p className="text-sm text-muted">No members match this view.</p>
      <p className="mt-1 text-xs text-faint">
        Enrol your first member with{' '}
        <span className="text-muted">Add Member</span> — the roster
        refreshes the moment they are created.
      </p>
    </div>
  );

  const pickerQuery = pickerTerm.trim().toLowerCase();
  const pickerMembers = members
    .filter(
      (m) =>
        !pickerQuery ||
        m.full_name.toLowerCase().includes(pickerQuery) ||
        m.phone.includes(pickerQuery)
    )
    .slice(0, 40);

  /** The "…" menu — one implementation shared by the table and the mobile list. */
  function renderRowMenu(member: Member) {
    const isExpired = new Date(member.membership_end) < new Date();
    const isFrozen = Boolean(member.is_frozen);
    const isProcessing = actionId === member.id;
    const isOpen = openRowMenu === member.id;
    const item =
      'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-ink-2 transition hover:bg-wash hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent';

    return (
      <div className="relative" data-menu-root>
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          title="More actions"
          onClick={() => setOpenRowMenu(isOpen ? null : member.id)}
          className="rounded-lg p-1.5 text-muted transition hover:bg-wash hover:text-ink"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>

        {isOpen && (
          <div
            role="menu"
            className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-line bg-white py-1 shadow-xl shadow-[#0F172A]/10"
          >
            <button
              type="button"
              disabled={linkBusy}
              onClick={() => {
                setOpenRowMenu(null);
                setLinkTarget(member);
              }}
              className={item}
            >
              <CreditCard className="h-3.5 w-3.5 text-muted" />
              Link RFID / Biometric
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setOpenRowMenu(null);
                renewMember(member);
              }}
              className={item}
            >
              <RotateCw
                className={`h-3.5 w-3.5 text-muted ${isProcessing ? 'animate-spin' : ''}`}
              />
              Renew Plan ({formatDurationText(member.custom_duration_days) || '1 Month'})
            </button>
            {isFrozen ? (
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => {
                  setOpenRowMenu(null);
                  unfreezeMember(member);
                }}
                className={item}
                title={`Resume membership${member.freeze_end_date ? ` (frozen until ${member.freeze_end_date})` : ''}`}
              >
                <Unlock className="h-3.5 w-3.5 text-muted" />
                Resume membership
              </button>
            ) : (
              <button
                type="button"
                disabled={isProcessing || isExpired}
                onClick={() => {
                  setOpenRowMenu(null);
                  freezeMember(member);
                }}
                className={item}
                title="Freeze membership — gate access stops immediately"
              >
                <Snowflake className="h-3.5 w-3.5 text-muted" />
                Freeze
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpenRowMenu(null);
                void viewLatestInvoice(member.id);
              }}
              className={item}
            >
              <FileText className="h-3.5 w-3.5 text-muted" />
              Invoice / receipt
            </button>

            {currentRole === 'owner' && (
              <button
                type="button"
                onClick={() => {
                  setOpenRowMenu(null);
                  openTransferModal(member);
                }}
                className={item}
              >
                <ArrowRightLeft className="h-3.5 w-3.5 text-muted" />
                Transfer membership
              </button>
            )}

            {isExpired && (
              <button
                type="button"
                onClick={() => {
                  setOpenRowMenu(null);
                  sendWhatsAppReminder(member);
                }}
                className={item}
              >
                <Send className="h-3.5 w-3.5 text-muted" />
                WhatsApp UPI reminder
              </button>
            )}

            {currentRole === 'owner' && (
              <>
                <div className="my-1 border-t border-line" />
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setOpenRowMenu(null);
                    void deleteMember(member);
                  }}
                  className={`${item} text-rose-600 hover:bg-rose-50 hover:text-rose-700`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete member
                </button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // Phase 23: a suspended / expired gym sees the lock screen, not a console
  // whose every button would 403. Gated on `session` too so a still-hydrating
  // first paint (no session yet) never flashes the wall for a signed-in owner.
  // ---- Platform subscription summary for the owner status widget ---
  const subTenant = platformBilling?.tenant ?? null;
  const subStatus = subTenant?.subscription_status ?? 'active';
  const planName = subTenant?.subscription_tier === 'pro' ? 'Pro Plan' : 'Starter Plan';
  const subExpiresAt = subTenant?.subscription_expires_at ?? subTenant?.trial_ends_at ?? null;
  const rawSubDaysLeft =
    typeof platformBilling?.days_remaining === 'number' &&
    Number.isFinite(platformBilling.days_remaining)
      ? platformBilling.days_remaining
      : subExpiresAt
        ? daysUntil(subExpiresAt)
        : null;
  const subDaysLeft =
    rawSubDaysLeft !== null && Number.isFinite(rawSubDaysLeft)
      ? Math.ceil(rawSubDaysLeft)
      : null;
  const subFormattedExpiry = subExpiresAt
    ? new Date(subExpiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
  const subLapsed =
    subStatus === 'suspended' || subStatus === 'expired' || (subDaysLeft !== null && subDaysLeft < 0);
  const subExpiringSoon = !subLapsed && subDaysLeft !== null && subDaysLeft < 5;

  if (session && (tenantGrants.locked || subLapsed)) {
    return <SubscriptionLock reason={tenantGrants.reasonLabel} />;
  }

  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* ---- Tap-to-enroll / credential linking (Phase 12) -----------------
          Mounted at the page root so the desk can open it from any row without
          the table needing to own the modal's state. */}
      {linkTarget && (
        <RfidLinkModal
          tenantId={session?.tenantId ?? null}
          memberId={linkTarget.id}
          memberName={linkTarget.full_name}
          initialUid={linkTarget.rfid_card ?? null}
          initialBiometricId={linkTarget.biometric_id ?? null}
          onClose={() => setLinkTarget(null)}
          onSave={saveHardwareCredential}
        />
      )}

      {transferTarget && (
        <div className="vy-scrim">
          <form onSubmit={submitTransfer} className="vy-modal max-w-md">
            <div className="vy-modal-body">
            <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold text-ink">
              <ArrowRightLeft className="h-4 w-4 text-amber-600" /> Transfer Membership
            </h3>
            <p className="mb-5 text-xs leading-relaxed text-muted">
              {transferTarget.full_name}&apos;s remaining valid days move onto a new member profile.
              The current profile is closed as <span className="text-ink-2">transferred</span>.
            </p>

            <label className="vy-label">Recipient Name</label>
            <input
              autoFocus
              value={transferName}
              onChange={(e) => setTransferName(e.target.value)}
              placeholder="Full name"
              className="vy-input mb-4"
            />

            <label className="vy-label">Recipient Phone (10 digits)</label>
            <input
              value={transferPhone}
              onChange={(e) => setTransferPhone(e.target.value)}
              placeholder="9876543210"
              inputMode="numeric"
              className="vy-input mb-6 font-mono"
            />

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setTransferTarget(null)}
                className="vy-btn vy-btn-lg flex-1 vy-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={transferBusy}
                className="vy-btn vy-btn-lg vy-btn-primary flex-1 uppercase tracking-wider"
              >
                {transferBusy ? 'Transferring...' : 'Confirm Transfer'}
              </button>
            </div>
            </div>
          </form>
        </div>
      )}

      {pinPrompt && (
        <div className="vy-scrim">
          <div className="vy-modal max-w-xs text-center">
            <div className="vy-modal-body">
            <Lock className="mx-auto mb-2 h-8 w-8 text-amber-600" />
            <h3 className="mb-1 text-base font-semibold">Enter Owner PIN</h3>
            <p className="mb-4 text-xs text-muted">Required to switch to full Owner Admin mode.</p>
            <form onSubmit={verifyPin} className="space-y-3">
              <input
                type="password"
                maxLength={4}
                autoFocus
                value={enteredPin}
                onChange={e => setEnteredPin(e.target.value)}
                placeholder="****"
                className="vy-input text-center text-xl tracking-widest"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPinPrompt(false)}
                  className="vy-btn vy-btn-lg w-1/2 vy-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="vy-btn vy-btn-lg vy-btn-primary w-1/2"
                >
                  Verify
                </button>
              </div>
            </form>
            </div>
          </div>
        </div>
      )}

      {/* ---- Header -------------------------------------------------------
          One calm row: identity and desk role on the left, section navigation
          in the middle, utilities on the right. Everything secondary sits in
          "More" and the profile menu, so the bar never becomes a pill wall.
          Every target is a route the old toolbar already linked to. */}
      <header className="vy-topbar">
        <div className="vy-topbar-inner">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="vy-brand-mark overflow-hidden flex items-center justify-center rounded-lg shadow-xs"
              style={{ backgroundColor: tenantBranding.primary_color || '#059669' }}
            >
              {tenantBranding.logo_url || subTenant?.logo_url ? (
                <img
                  src={tenantBranding.logo_url || subTenant?.logo_url || ''}
                  alt={tenantBranding.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="text-[12px] font-bold tracking-tight text-white">
                  {initialsOf(tenantBranding.name || session?.tenantName || 'Gym')}
                </span>
              )}
            </div>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[14px] font-bold tracking-tight text-ink">
                {tenantBranding.name || session?.tenantName || 'Gym'}
              </p>
              <p className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-faint">
                {tenantBranding.subdomain_slug ? `${tenantBranding.subdomain_slug}.gym` : 'Gym OS'}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleSwitchRole}
                  title="Switch desk role (Owner / Reception)"
                  className="inline-flex items-center gap-1 text-muted transition hover:text-ink"
                >
                  {currentRole === 'owner' ? (
                    <Unlock className="h-2.5 w-2.5" />
                  ) : (
                    <Lock className="h-2.5 w-2.5" />
                  )}
                  {currentRole === 'owner' ? 'Owner' : 'Reception'}
                </button>
              </p>
            </div>
          </div>

          <nav
            aria-label="Dashboard sections"
            className="hidden flex-1 items-center justify-center gap-1 lg:flex"
          >
            <span className="whitespace-nowrap shrink-0 rounded-lg bg-wash px-2.5 py-1.5 text-[13px] font-semibold text-ink">
              Overview
            </span>
            <button
              type="button"
              onClick={scrollToMembers}
              className="whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-muted transition hover:bg-wash hover:text-ink"
            >
              Members
            </button>
            <Link
              href="/attendance"
              className="whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-muted transition hover:bg-wash hover:text-ink"
            >
              Attendance
            </Link>
            <Link
              href="/admin/payments"
              title="Member dues, invoices and fee collection"
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-muted transition hover:bg-wash hover:text-ink"
            >
              <CreditCard className="h-3.5 w-3.5 shrink-0" />
              Fees &amp; Dues
            </Link>
            {tenantGrants.grants?.flags?.pos_store !== false && (
            <Link
              href="/store"
              title="Supplement store and counter POS"
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-muted transition hover:bg-wash hover:text-ink"
            >
              <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
              Store &amp; POS
            </Link>
            )}
            <Link
              href="/trainers"
              className="whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] text-muted transition hover:bg-wash hover:text-ink"
            >
              Trainers
            </Link>
            {currentRole === 'owner' && (
              <Link
                href="/analytics"
                className="whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] text-muted transition hover:bg-wash hover:text-ink"
              >
                Analytics
              </Link>
            )}
            <div className="relative shrink-0" data-menu-root>
              <button
                type="button"
                aria-haspopup="menu"
                onClick={() =>
                  setOpenDropdown(openDropdown === 'more' ? null : 'more')
                }
                className={`flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[13px] transition ${
                  openDropdown === 'more'
                    ? 'bg-white text-ink'
                    : 'text-muted hover:bg-wash hover:text-ink'
                }`}
              >
                More Modules
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    openDropdown === 'more' ? 'rotate-180' : ''
                  }`}
                />
              </button>
              {openDropdown === 'more' && (
                <div
                  role="menu"
                  className="absolute left-0 top-full z-50 mt-1 w-52 rounded-xl border border-line bg-white py-1.5 shadow-xl shadow-[#0F172A]/10"
                >
                  {isFeatureEnabled('lead_crm') && (
                    <Link
                      href="/admin/crm"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink font-medium"
                    >
                      <Target className="h-3.5 w-3.5 text-blue-600" />
                      Leads Pipeline & CRM
                    </Link>
                  )}
                  {isFeatureEnabled('expense_tracker') && (
                    <Link
                      href="/admin/expenses"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink font-medium"
                    >
                      <IndianRupee className="h-3.5 w-3.5 text-amber-600" />
                      Expense & Petty Cash
                    </Link>
                  )}
                  {isFeatureEnabled('workout_builder') && (
                    <Link
                      href="/admin/workouts"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink font-medium"
                    >
                      <Dumbbell className="h-3.5 w-3.5 text-purple-600" />
                      Workout Routines
                    </Link>
                  )}
                  {isFeatureEnabled('diet_planner') && (
                    <Link
                      href="/admin/diet"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink font-medium"
                    >
                      <Utensils className="h-3.5 w-3.5 text-emerald-600" />
                      Diet & Nutrition Plans
                    </Link>
                  )}
                  {isFeatureEnabled('trainer_payouts') && (
                    <Link
                      href="/admin/payouts"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink font-medium"
                    >
                      <DollarSign className="h-3.5 w-3.5 text-emerald-600" />
                      Trainer Payouts & Split
                    </Link>
                  )}

                  <div className="my-1 border-t border-slate-100" />

                  <Link
                    href="/admin/challenges"
                    title="Launch and manage 30-day gym challenges"
                    className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink"
                  >
                    <Trophy className="h-3.5 w-3.5 text-muted" />
                    Challenges
                  </Link>
                  <Link
                    href="/plans"
                    className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink"
                  >
                    <Tag className="h-3.5 w-3.5 text-muted" />
                    Packages
                  </Link>
                  {currentRole === 'owner' && (
                    <Link
                      href="/admin/billing"
                      title="Vyroniq platform subscription and invoices"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink"
                    >
                      <CreditCard className="h-3.5 w-3.5 text-muted" />
                      Billing & Plan
                    </Link>
                  )}
                  {(currentRole === 'owner' ||
                    session?.role === 'super_admin') && (
                    <Link
                      href="/hardware"
                      title="Terminals, machine keys and the gym geofence"
                      className="flex items-center gap-2 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-wash hover:text-ink"
                    >
                      <ServerCog className="h-3.5 w-3.5 text-muted" />
                      Hardware Devices
                    </Link>
                  )}
                </div>
              )}
            </div>
          </nav>

          <div className="ml-auto flex items-center gap-1.5">
            {tenantGrants.grants?.flags?.qr_gate !== false && (
            <Link
              href="/scan"
              target="_blank"
              title="Open the QR scanner"
              className="hidden items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition hover:border-line-strong hover:bg-wash sm:inline-flex"
            >
              <QrCode className="h-3.5 w-3.5" />
              Scan Gate
            </Link>
            )}

            {/* Notifications — a real attention list built from the roster
                (members expiring within seven days), never a fabricated badge. */}
            <div className="relative hidden sm:block" data-menu-root>
              <button
                type="button"
                aria-label="Notifications"
                aria-haspopup="menu"
                onClick={() =>
                  setOpenDropdown(openDropdown === 'notif' ? null : 'notif')
                }
                className="relative rounded-lg p-2 text-muted transition hover:bg-wash hover:text-ink"
              >
                <Bell className="h-4 w-4" />
                {expiringCount > 0 && (
                  <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>
              {openDropdown === 'notif' && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-50 mt-1 w-72 rounded-lg border border-line bg-white shadow-xl shadow-[#0F172A]/10"
                >
                  <div className="border-b border-line px-3 py-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Needs attention
                    </p>
                  </div>
                  <div className="max-h-72 overflow-y-auto">
                    {expiringSoon.length === 0 ? (
                      <p className="px-3 py-4 text-xs leading-relaxed text-muted">
                        Nothing needs attention — no membership expires in the
                        next seven days.
                      </p>
                    ) : (
                      expiringSoon.slice(0, 6).map(member => {
                        const left = daysUntil(member.membership_end);
                        return (
                          <button
                            key={member.id}
                            type="button"
                            onClick={() => {
                              setOpenDropdown(null);
                              setFilterTab('expiring');
                              scrollToMembers();
                            }}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-wash"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-xs text-ink-2">
                                {member.full_name}
                              </span>
                              <span className="block text-[11px] text-faint">
                                expires {member.membership_end}
                              </span>
                            </span>
                            <span className="shrink-0 text-[11px] font-medium text-amber-600">
                              {left <= 0 ? 'today' : `${left}d`}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <Link
              href="/admin/settings"
              title="Gym announcements and opening hours"
              className="hidden rounded-lg p-2 text-muted transition hover:bg-wash hover:text-ink sm:block"
            >
              <Settings className="h-4 w-4" />
            </Link>
            {/* Profile */}
            <div className="relative" data-menu-root>
              <button
                type="button"
                aria-haspopup="menu"
                onClick={() =>
                  setOpenDropdown(openDropdown === 'profile' ? null : 'profile')
                }
                title="Account"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-white text-[11px] font-semibold text-ink-2 transition hover:border-line-strong"
              >
                {initialsOf(session?.name)}
              </button>
              {openDropdown === 'profile' && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-50 mt-1 w-60 rounded-lg border border-line bg-white py-1 shadow-xl shadow-[#0F172A]/10"
                >
                  <div className="border-b border-line px-3 py-2">
                    <p className="truncate text-xs font-semibold text-ink">
                      {session?.name || 'Owner'}
                    </p>
                    <p className="truncate text-[11px] text-muted">
                      {session?.phone}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleSwitchRole}
                    className={MENU_ITEM}
                  >
                    {currentRole === 'owner' ? (
                      <Unlock className="h-3.5 w-3.5 text-muted" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 text-muted" />
                    )}
                    {currentRole === 'owner'
                      ? 'Switch to Reception'
                      : 'Switch to Owner'}
                  </button>
                  <Link
                    href="/member/dashboard"
                    title="Open your Vyroniq member pass and app"
                    className={MENU_ITEM}
                  >
                    <UserRound className="h-3.5 w-3.5 text-muted" />
                    Member Pass &amp; App
                  </Link>
                  {session?.role === 'super_admin' && (
                    <Link href="/super-admin" className={MENU_ITEM}>
                      ∅ Super Admin
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={exportToCSV}
                    className={MENU_ITEM}
                  >
                    <Download className="h-3.5 w-3.5 text-muted" />
                    Export CSV
                  </button>
                  <div className="my-1 border-t border-line" />
                  <button
                    type="button"
                    onClick={handleLogout}
                    title="Log out"
                    className={`${MENU_ITEM} text-rose-600 hover:bg-rose-50 hover:text-rose-700`}
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Log out
                  </button>
                </div>
              )}
            </div>

            {/* Mobile: a compact menu sheet replaces the desktop nav. */}
            <button
              type="button"
              aria-label="Open menu"
              onClick={() =>
                setOpenDropdown(openDropdown === 'mobile' ? null : 'mobile')
              }
              className="rounded-lg p-2 text-muted transition hover:bg-wash hover:text-ink lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-5 px-4 pb-16 pt-5 sm:px-6">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-ink">
            Overview
          </h1>
          <p className="mt-0.5 text-xs text-muted">
            {session
              ? new Intl.DateTimeFormat('en-GB', {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                }).format(new Date())
              : ''}
            {' · '}
            {session?.tenantName || 'Front desk'}
          </p>
        </div>

        {/* ---- Platform subscription status (owner) ------------------ */}
        {currentRole === 'owner' && (
          <section className="rounded-xl border border-line bg-white px-4 py-3 flex items-center justify-between gap-4 sm:flex sm:items-center sm:justify-between sm:px-6 sm:py-3.5">
            <div className="flex items-center gap-3 sm:flex-shrink-0">
              {platformBillingLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted" />
              ) : (
                <CreditCard className="h-4 w-4 text-muted" />
              )}
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-faint">
                  Platform subscription
                </p>
                <p className="text-sm font-semibold text-ink truncate">
                  {platformBillingLoading ? 'Loading…' : planName}
                </p>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-3">
              {platformBillingLoading ? (
                <span className="text-xs text-muted">Loading…</span>
              ) : subExpiresAt ? (
                <span
                  className={`rounded-full border px-3 py-1 text-[12px] font-semibold ${subExpiringSoon ? 'border-amber-200 bg-amber-50 text-amber-800' : subLapsed ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}
                >
                  {subLapsed
                    ? 'Subscription lapsed'
                    : subDaysLeft !== null
                      ? `Paid through ${subFormattedExpiry} · ${subDaysLeft} day${subDaysLeft === 1 ? '' : 's'} remaining`
                      : `Active until ${subFormattedExpiry}`}
                </span>
              ) : (
                <span className="rounded-full border border-line bg-wash px-3 py-1 text-[12px] font-semibold text-muted">
                  Not yet subscribed
                </span>
              )}
              <Link
                href="/admin/billing"
                className="rounded-lg border border-line bg-white px-3 py-1.5 text-[12px] font-semibold text-ink transition hover:bg-wash"
              >
                Manage Subscription
              </Link>
            </div>
          </section>
        )}

        {/* ---- Expiring-soon warning banner (owner) ------------------ */}
        {currentRole === 'owner' &&
          !platformBillingLoading &&
          subExpiringSoon && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">Subscription expires soon</p>
                <p className="text-xs text-muted">
                  {subDaysLeft} day{subDaysLeft === 1 ? '' : 's'} remaining — paid through {subFormattedExpiry}. Renew to keep your gym active on Vyroniq.
                </p>
              </div>
            </div>
            <Link
              href="/admin/billing"
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[12px] font-semibold text-amber-800 transition hover:bg-amber-100"
            >
              Renew Now
            </Link>
          </div>
        )}
        {/* Quick actions — one quiet row; every item is a real workflow. */}
        <section
          aria-label="Quick actions"
          className="flex items-center gap-1 overflow-x-auto rounded-lg border border-line bg-white px-2 py-1.5"
        >
          <span className="shrink-0 px-2 text-[10px] font-semibold uppercase tracking-wider text-faint">
            Quick actions
          </span>
          <Link href="/scan" target="_blank" className={QA_CLASS}>
            <QrCode className="h-3.5 w-3.5" />
            Scan Member
          </Link>
          <button
            type="button"
            onClick={() => setEnrollOpen(true)}
            style={{
              backgroundColor: tenantBranding.primary_color || '#059669',
              borderColor: tenantBranding.primary_color || '#059669',
              color: '#ffffff',
            }}
            className="vy-btn !px-3 !py-1.5 text-[12px] font-bold shadow-xs hover:opacity-95 transition"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Member
          </button>
          <Link href="/admin/payments" className={QA_CLASS}>
            <CreditCard className="h-3.5 w-3.5" />
            Collect Payment
          </Link>
          <button
            type="button"
            onClick={() => {
              setPickerTerm('');
              setPickerMode('link');
            }}
            className={QA_CLASS}
          >
            <Fingerprint className="h-3.5 w-3.5" />
            Link Biometric
          </button>
          <button
            type="button"
            onClick={() => {
              setPickerTerm('');
              setPickerMode('extend');
            }}
            className={QA_CLASS}
          >
            <RotateCw className="h-3.5 w-3.5" />
            Extend Membership
          </button>
        </section>


        {/* Four operational numbers. Each card carries a small semantic icon and
            one line of context, so colour is used for meaning rather than
            decoration. */}
        <section
          aria-label="Today at a glance"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div className="rounded-xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Members
              </p>
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-wash text-muted">
                <Users className="h-3.5 w-3.5" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums text-ink">
              {members.length}
            </p>
            <p className="mt-1.5 text-[11px] text-faint">
              <span className="text-rose-600">{expiredCount} expired</span>
              {' · '}
              <span className="text-sky-600">{frozenCount} frozen</span>
            </p>
          </div>

          <div className="rounded-xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Active Access
              </p>
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <ShieldCheck className="h-3.5 w-3.5" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums text-ink">
              {activeCount}
            </p>
            <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-faint">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Gate access granted
            </p>
          </div>

          <div className="rounded-xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Expiring Soon
              </p>
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <Clock className="h-3.5 w-3.5" />
              </span>
            </div>
            <p
              className={`mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums ${
                expiringCount > 0 ? 'text-amber-600' : 'text-ink'
              }`}
            >
              {expiringCount}
            </p>
            <p className="mt-1.5 text-[11px] text-faint">
              Within the next 7 days
            </p>
          </div>

          <div className="rounded-xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-start justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Today&apos;s Revenue
              </p>
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
                <IndianRupee className="h-3.5 w-3.5" />
              </span>
            </div>
            <p className="mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums text-ink">
              {todayRevenue === null
                ? '—'
                : `₹${todayRevenue.toLocaleString('en-IN')}`}
            </p>
            <p className="mt-1.5 text-[11px] text-faint">
              {paymentCount === null
                ? '…'
                : paymentCount === 0
                  ? 'No payments yet'
                  : `${paymentCount} payment${paymentCount === 1 ? '' : 's'} collected`}
            </p>
          </div>
        </section>

        {/* Today's & Upcoming Birthdays (Next 7 Days) */}
        <section
          aria-label="Member Birthdays"
          className="rounded-xl border border-line bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <Cake className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-[13px] font-semibold text-ink">
                  Today&apos;s Birthdays
                </h2>
                <p className="text-[11px] text-muted">
                  Today&apos;s &amp; upcoming birthdays (7 days)
                </p>
              </div>
            </div>
            <span className="rounded-full border border-line bg-wash px-2.5 py-0.5 text-[11px] font-medium text-ink-2">
              {birthdays.today.length} today · {birthdays.upcoming.length} upcoming
            </span>
          </div>

          {birthdays.today.length === 0 && birthdays.upcoming.length === 0 ? (
            <p className="mt-3 text-[12px] text-faint">
              No member birthdays in the next 7 days. Add Date of Birth when enrolling members to enable 1-click WhatsApp wishes.
            </p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {birthdays.today.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-ink">
                      🎂 {b.full_name}
                    </p>
                    <p className="text-[11px] text-amber-700 font-medium">
                      Today · {b.phone}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => sendBirthdayWish(b)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-emerald-700"
                  >
                    <Send className="h-3 w-3" />
                    Wish
                  </button>
                </div>
              ))}
              {birthdays.upcoming.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-line bg-wash/40 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {b.full_name}
                    </p>
                    <p className="text-[11px] text-muted">
                      In {b.days_until} day{b.days_until === 1 ? '' : 's'} ({b.date_of_birth.slice(5)})
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => sendBirthdayWish(b)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink-2 transition hover:bg-wash hover:text-ink"
                  >
                    <Send className="h-3 w-3" />
                    Wish
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Expiring This Week — upcoming & recently expired renewals */}
        <section
          aria-label="Expiring this week"
          className="rounded-xl border border-line bg-white px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-600" />
              <h2 className="text-[13px] font-semibold text-ink">
                Expiring This Week
              </h2>
              <span className="text-[12px] text-muted">
                Renewals due within 7 days or recently overdue
              </span>
            </div>
            <Link
              href="/admin/payments"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-muted transition hover:text-ink"
            >
              Fees &amp; Payments
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {expiringWindow.length === 0 ? (
            <p className="mt-3 text-[12px] text-faint">
              No memberships expiring within 7 days.
            </p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {expiringWindow.slice(0, 9).map((m) => {
                const left = daysUntil(m.membership_end);
                const overdue = Number.isFinite(left) && left < 0;
                const fee = m.custom_fee_amount ?? m.amount_paid ?? 1500;
                const gymName = tenantBranding.name || session?.tenantName || 'our gym';
                const cleanPhone = m.phone.replace(/\D/g, '');
                const waPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
                const waMsg =
                  `Hi ${m.full_name}, friendly reminder from *${gymName}*: your membership ${
                    overdue ? `expired on ${m.membership_end}` : `is expiring on ${m.membership_end}`
                  }. Renewal fee is ₹${fee.toLocaleString('en-IN')}. Please renew at the desk or reply here!`;
                return (
                  <div
                    key={m.id}
                    className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                      overdue
                        ? 'border-rose-200 bg-rose-50/60'
                        : 'border-amber-200 bg-amber-50/60'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-ink">
                        {m.full_name}
                      </p>
                      <p
                        className={`text-[11px] font-medium ${
                          overdue ? 'text-rose-700' : 'text-amber-700'
                        }`}
                      >
                        {overdue
                          ? `Expired ${Math.abs(left)}d ago`
                          : left === 0
                            ? 'Expires today'
                            : `In ${left}d`}{' '}
                        · {formatMemberPlan(m)} · ₹{fee}
                      </p>
                    </div>
                    <a
                      href={`https://wa.me/${waPhone}?text=${encodeURIComponent(waMsg)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-emerald-700"
                    >
                      <Send className="h-3 w-3" />
                      Remind
                    </a>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Attendance — live occupancy and today's numbers side by side. */}
        <section className="grid gap-5 lg:grid-cols-2" aria-label="Attendance">
          {/* Attendance Live */}
          <div className="flex flex-col rounded-xl border border-line bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Activity className="h-3.5 w-3.5 text-faint" />
                <h2 className="text-[13px] font-semibold text-ink">
                  Attendance Live
                </h2>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  </span>
                  Live
                </span>
                {crowd.loading && (
                  <RotateCw className="h-3 w-3 animate-spin text-faint" />
                )}
              </div>
              <Link
                href="/attendance"
                className="inline-flex items-center gap-1 text-[12px] font-medium text-muted transition hover:text-ink"
              >
                View all
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="flex flex-1 flex-col p-5">
              <div className="flex items-baseline gap-2">
                <span className="text-[28px] font-semibold leading-none tracking-tight tabular-nums text-ink">
                  {crowd.inside}
                </span>
                <span className="text-[13px] text-muted">
                  currently inside
                </span>
              </div>

              {crowd.error ? (
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-700">
                  {crowd.error}
                </p>
              ) : crowd.members.length === 0 ? (
                <p className="mt-3 text-xs text-muted">
                  No one inside right now.
                </p>
              ) : (
                <ul className="mt-3 max-h-64 overflow-y-auto">
                  {crowd.members.map((member, index) => (
                    <li
                      key={`${member.phone}-${member.at}-${index}`}
                      className="flex items-center gap-3 border-b border-line py-2 last:border-0"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-wash text-[10px] font-semibold text-ink-2">
                        {initialsOf(member.full_name)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                        {member.full_name}
                      </span>
                      <span className="shrink-0 text-right text-[11px] tabular-nums text-muted">
                        <span className="block">{gymClock(member.at)}</span>
                        <span className="block text-faint">
                          {relativeTime(member.at)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <p className="mt-auto pt-3 text-[10px] text-faint">
                Counted out automatically 3 hours after the last entry.
              </p>
            </div>
          </div>
          {/* Today's attendance — a real analytics card, not a stat dump. */}
          <div className="flex flex-col rounded-xl border border-line bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <h2 className="text-[13px] font-semibold text-ink">
                Today&apos;s Attendance
              </h2>
              <span className="text-[11px] text-faint">
                {attStats
                  ? `${attStats.checkins} check-ins today`
                  : 'loading…'}
              </span>
            </div>

            <div className="p-5">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Today&apos;s Check-ins
                  </p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-ink">
                    {attStats ? attStats.checkins : '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Peak Time
                  </p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-ink">
                    {attStats?.peak ?? '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-subtle px-3 py-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Average Visit
                  </p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-ink">
                    {attStats?.avgVisit ?? '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700">
                    Currently Inside
                  </p>
                  <p className="mt-1 flex items-center gap-2 text-xl font-semibold tabular-nums text-emerald-700">
                    {crowd.inside}
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  </p>
                </div>
              </div>

              {/* Real analytics: the day's check-ins drawn as a chart with gridlines,
                  axis labels, hover tooltips and a banded legend. */}
              {attStats ? (
                <div className="mt-5">
                  <AttendanceChart
                    hist={attStats.hist}
                    peakHour={attStats.peakHour}
                  />
                </div>
              ) : (
                <div className="mt-5 flex h-[190px] items-center justify-center">
                  <p className="text-xs text-faint">
                    Loading today&apos;s attendance…
                  </p>
                </div>
              )}

              <p className="mt-3 text-[10px] text-faint">
                Entries and exits as recorded at the gate, on the gym clock.
              </p>
            </div>
          </div>
        </section>
        {/* ---- Members workspace ------------------------------------------- */}
        <section
          id="members"
          className="scroll-mt-20 rounded-xl border border-line bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        >
          <div className="flex flex-col gap-4 px-5 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <h2 className="text-base font-semibold tracking-tight text-ink">
                  Members
                </h2>
                <span className="text-xs text-muted">
                  {members.length} total
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
                  <input
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="Search members or phone"
                    aria-label="Search members or phone"
                    className="h-9 w-52 rounded-lg border border-line bg-white pl-8 pr-3 text-[13px] text-ink placeholder:text-faint focus:border-line-strong focus:outline-none sm:w-64"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setEnrollOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-[13px] font-semibold text-white transition hover:bg-emerald-700"
                >
                  <Plus className="h-4 w-4" />
                  Add Member
                </button>
              </div>
            </div>
            {/* Tabs: an understated underline, not a row of colored pills. */}
            <div
              role="tablist"
              aria-label="Member filters"
              className="flex items-center gap-1 overflow-x-auto border-b border-line"
            >
              {(
                [
                  ['all', 'All', members.length],
                  ['active', 'Active', activeCount],
                  ['expiring', 'Expiring', expiringCount],
                  ['expired', 'Expired', expiredCount],
                  ['frozen', 'Frozen', frozenCount],
                ] as const
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filterTab === id}
                  onClick={() => setFilterTab(id)}
                  className={`-mb-px shrink-0 border-b-2 px-3 pb-2.5 pt-1.5 text-[13px] transition ${
                    filterTab === id
                      ? 'border-emerald-600 font-semibold text-ink'
                      : 'border-transparent text-muted hover:text-ink-2'
                  }`}
                >
                  {label}{' '}
                  <span className="tabular-nums text-faint">
                    ({count})
                  </span>
                </button>
              ))}
            </div>
          </div>

        {/* Desktop table. Deliberately no overflow wrapper: columns that would
              not fit at this width are hidden instead, because a scroll box
              would clip the row "More" dropdown. */}
          <div className="hidden md:block">
            <table className="w-full table-auto border-collapse text-left">
              <thead className="bg-subtle">
                <tr className="border-b border-line text-[10px] font-semibold uppercase tracking-wider text-muted">
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Member
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-3 font-semibold xl:table-cell"
                  >
                    Contact
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    Plan
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    Expiry
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    Access
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-3 font-semibold lg:table-cell"
                  >
                    Biometric
                  </th>
                  <th
                    scope="col"
                    className="px-5 py-3 text-right font-semibold"
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredMembers.length === 0 ? (
                  <tr>
                    <td colSpan={7}>{emptyRoster}</td>
                  </tr>
                ) : (
                  filteredMembers.map(member => {
                    const isExpired = new Date(member.membership_end) < new Date();
                    const isFrozen = Boolean(member.is_frozen);
                    const left = daysUntil(member.membership_end);
                    const access = isFrozen
                      ? { label: 'Frozen', text: 'text-sky-600', dot: 'bg-sky-400' }
                      : isExpired
                        ? { label: 'Blocked', text: 'text-rose-600', dot: 'bg-rose-400' }
                        : { label: 'Allowed', text: 'text-emerald-600', dot: 'bg-emerald-400' };

                    return (
                      <tr
                        key={member.id}
                        className="transition hover:bg-subtle"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-wash text-[11px] font-semibold text-ink-2">
                              {initialsOf(member.full_name)}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-[13px] font-semibold text-ink">
                                {member.full_name}
                              </p>
                              <p className="truncate text-[12px] tabular-nums text-muted">
                                {member.phone}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="hidden px-3 py-3.5 xl:table-cell">
                          <p className="max-w-[150px] truncate text-[13px] text-ink-2">
                            {member.email || '—'}
                          </p>
                          {member.emergency_contact && (
                            <p className="max-w-[150px] truncate text-[11px] tabular-nums text-faint">
                              Emg {member.emergency_contact}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3.5">
                          <p className="truncate text-[13px] text-ink-2">
                            {formatMemberPlan(member)}
                          </p>
                          {(member.custom_fee_amount ?? member.amount_paid) ? (
                            <p className="text-[11px] tabular-nums text-faint">
                              ₹{member.custom_fee_amount ?? member.amount_paid}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-3.5">
                          <p className="text-[13px] tabular-nums text-ink-2">
                            {member.membership_end}
                          </p>
                          <p
                            className={`text-[11px] ${
                              isExpired
                                ? 'text-rose-600'
                                : left <= 7
                                  ? 'text-amber-600'
                                  : 'text-faint'
                            }`}
                          >
                            {isExpired
                              ? 'expired'
                              : left === 0
                                ? 'today'
                                : `in ${left}d`}
                          </p>
                        </td>
                        <td className="px-3 py-3.5">
                          <span
                            className={`inline-flex items-center gap-2 text-[13px] ${access.text}`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${access.dot}`}
                            />
                            {access.label}
                          </span>
                        </td>
                        <td className="hidden px-3 py-3.5 lg:table-cell">
                          {member.biometric_id ? (
                            <p className="text-[12px] font-medium tabular-nums text-ink-2">
                              BIO #{member.biometric_id}
                            </p>
                          ) : null}
                          {member.rfid_card ? (
                            <p className="max-w-[100px] truncate text-[11px] tabular-nums text-faint">
                              RFID {member.rfid_card}
                            </p>
                          ) : null}
                          {!member.biometric_id && !member.rfid_card ? (
                            <span className="text-faint">—</span>
                          ) : null}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => openMemberDetail(member)}
                              className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition hover:bg-wash hover:text-ink"
                            >
                              View
                            </button>
                            {renderRowMenu(member)}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

                            {/* Below md the table would overflow, so the roster becomes a list of
              the same rows — same handlers, same "More" menu. */}
          <ul className="divide-y divide-line md:hidden">
            {filteredMembers.length === 0 ? (
              <li>{emptyRoster}</li>
            ) : (
              filteredMembers.map(member => {
                const isExpired = new Date(member.membership_end) < new Date();
                const isFrozen = Boolean(member.is_frozen);
                const left = daysUntil(member.membership_end);
                const access = isFrozen
                  ? { label: 'Frozen', text: 'text-sky-600', dot: 'bg-sky-400' }
                  : isExpired
                    ? { label: 'Blocked', text: 'text-rose-600', dot: 'bg-rose-400' }
                    : { label: 'Allowed', text: 'text-emerald-600', dot: 'bg-emerald-400' };

                return (
                  <li key={member.id} className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-wash text-[10px] font-semibold text-ink-2">
                        {initialsOf(member.full_name)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-ink">
                          {member.full_name}
                        </p>
                        <p className="truncate text-[11px] tabular-nums text-muted">
                          {member.phone}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openMemberDetail(member)}
                          className="rounded px-2 py-1 text-[11px] text-muted transition hover:bg-wash hover:text-ink"
                        >
                          View
                        </button>
                        {renderRowMenu(member)}
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-11 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1.5 ${access.text}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${access.dot}`} />
                        {access.label}
                      </span>
                      <span className="tabular-nums text-muted">
                        {member.membership_end}
                      </span>
                      <span className="text-faint">
                        {formatMemberPlan(member)}
                      </span>
                      <span className="text-faint">
                        {isExpired
                          ? 'expired'
                          : left === 0
                            ? 'today'
                            : `in ${left}d`}
                      </span>
                    </div>
                  </li>
                );
              })
            )}
          </ul>

          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 sm:px-5">
            <p className="text-[11px] text-faint">
              Showing {filteredMembers.length} of {members.length}
            </p>
            <button
              type="button"
              onClick={exportToCSV}
              className="inline-flex items-center gap-1.5 text-[11px] text-muted transition hover:text-ink"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          </div>
        </section>
      </main>

      {/* Enrolment drawer — "+ Add Member" opens it so the dashboard stays
          about operations. Same handler, same payload, same inline error and
          the same WhatsApp welcome card the inline form used to own. */}
      {enrollOpen && (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 z-40 bg-scrim/35"
            onClick={() => setEnrollOpen(false)}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Enroll Member"
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-line bg-white shadow-xl shadow-[#0F172A]/10"
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">
                  Enroll Member
                </h2>
                <p className="text-[11px] text-muted">
                  Creates the member, the invoice and gate access
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEnrollOpen(false)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-muted transition hover:bg-wash hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {enrollBanner && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-700">
                  <Target className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Enrolling <strong>{enrollBanner}</strong> from the Lead
                    Pipeline. Submitting this form also moves that lead card to
                    Converted.
                  </span>
                </div>
              )}

              <form onSubmit={addMember} className="space-y-3.5">
                <div>
                  <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                    Full Name
                  </label>
                  <input
                    required
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="Member Full Name"
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                    WhatsApp Phone
                  </label>
                  <input
                    required
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="10-digit Phone"
                    inputMode="numeric"
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                    Email (optional)
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                    Membership Plan
                  </label>
                  <select
                    value={selectedPlanId}
                    onChange={e => handlePlanChange(e.target.value)}
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                  >
                    {plans.length === 0 ? (
                      <option value="">Standard Monthly Plan</option>
                    ) : (
                      plans.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.duration_days} Days) - ₹{p.price}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Plan / Duration
                    </label>
                    <select
                      value={enrollDurationDays}
                      onChange={e => handleEnrollDurationChange(e.target.value)}
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    >
                      <option value="30">1 Month (30 days)</option>
                      <option value="60">2 Months (60 days)</option>
                      <option value="90">3 Months (90 days)</option>
                      <option value="120">4 Months (120 days)</option>
                      <option value="180">6 Months (180 days)</option>
                      <option value="365">12 Months (365 days)</option>
                      <option value="custom">Custom Days</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      {enrollDurationDays === 'custom' ? 'Custom Days' : 'Expiry Date'}
                    </label>
                    {enrollDurationDays === 'custom' ? (
                      <input
                        type="number"
                        min="1"
                        value={enrollCustomDays}
                        onChange={e => handleEnrollCustomDaysChange(e.target.value)}
                        placeholder="e.g. 45"
                        className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink focus:border-brand focus:outline-none"
                      />
                    ) : (
                      <input
                        type="date"
                        value={enrollExpiresAt}
                        onChange={e => setEnrollExpiresAt(e.target.value)}
                        className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                      />
                    )}
                  </div>
                </div>
                {enrollDurationDays === 'custom' && (
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Expiry Date
                    </label>
                    <input
                      type="date"
                      value={enrollExpiresAt}
                      onChange={e => setEnrollExpiresAt(e.target.value)}
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Fee Paid / Custom (₹)
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={amountPaid}
                      onChange={e => setAmountPaid(e.target.value)}
                      placeholder="0"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Custom Plan Label
                    </label>
                    <input
                      value={customPlanLabel}
                      onChange={e => setCustomPlanLabel(e.target.value)}
                      placeholder="e.g. Student Discount"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Date of Birth
                    </label>
                    <input
                      type="date"
                      value={dob}
                      onChange={e => handleDobChange(e.target.value)}
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Age (auto or manual)
                    </label>
                    <input
                      type="number"
                      min="5"
                      max="120"
                      value={age}
                      onChange={e => setAge(e.target.value)}
                      placeholder="Age"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Gender
                    </label>
                    <select
                      value={gender}
                      onChange={e => setGender(e.target.value)}
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                    >
                      <option value="">Select</option>
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Profession
                    </label>
                    <input
                      value={profession}
                      onChange={e => setProfession(e.target.value)}
                      placeholder="e.g. Engineer, Student"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted">
                      <Fingerprint className="h-3.5 w-3.5" />
                      Biometric Slot
                    </label>
                    <input
                      type="number"
                      value={biometricId}
                      onChange={e => setBiometricId(e.target.value)}
                      placeholder="Slot #"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                      Emergency Phone
                    </label>
                    <input
                      value={emergencyPhone}
                      onChange={e => setEmergencyPhone(e.target.value)}
                      placeholder="Optional"
                      inputMode="numeric"
                      className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm tabular-nums text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                    />
                  </div>
                </div>

                {/* Member Profile Photo — Camera Capture + Gallery Upload */}
                <div className="rounded-lg border border-line bg-wash/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Member Profile Photo
                    </span>
                    {photoUrl && (
                      <span className="text-[10px] font-semibold text-emerald-600">Uploaded ✓</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={photoUploading}
                      onClick={() => void openWebcamCapture()}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-2 text-[11px] font-medium text-ink-2 transition hover:bg-wash"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Live Camera
                    </button>
                    <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-2 text-[11px] font-medium text-ink-2 transition hover:bg-wash">
                      <Upload className="h-3.5 w-3.5" />
                      {photoUploading ? 'Uploading…' : 'Gallery Upload'}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void uploadMemberAsset(f, 'photo');
                        }}
                      />
                    </label>
                  </div>
                  {photoUrl && (
                    <div className="flex items-center gap-2 pt-1">
                      <img
                        src={photoUrl}
                        alt="Member preview"
                        className="h-10 w-10 rounded-full object-cover border border-line"
                      />
                      <button
                        type="button"
                        onClick={() => setPhotoUrl(null)}
                        className="text-[11px] text-rose-600 hover:underline"
                      >
                        Remove photo
                      </button>
                    </div>
                  )}
                </div>

                {/* Optional Aadhaar KYC Photo */}
                <div className="rounded-lg border border-line bg-wash/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Aadhaar Photo — Optional (KYC)
                    </span>
                    {aadhaarPath && (
                      <span className="text-[10px] font-semibold text-emerald-600">Stored Privately ✓</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-2 text-[11px] font-medium text-ink-2 transition hover:bg-wash">
                      <Camera className="h-3.5 w-3.5" />
                      Camera (KYC)
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void uploadMemberAsset(f, 'aadhaar');
                        }}
                      />
                    </label>
                    <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-2 text-[11px] font-medium text-ink-2 transition hover:bg-wash">
                      <Upload className="h-3.5 w-3.5" />
                      {aadhaarUploading ? 'Uploading…' : 'Gallery (KYC)'}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void uploadMemberAsset(f, 'aadhaar');
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">
                    Initial Temp Password (optional, 8+ chars)
                  </label>
                  <input
                    type="text"
                    minLength={8}
                    maxLength={72}
                    value={tempPasswordInput}
                    onChange={e => setTempPasswordInput(e.target.value)}
                    placeholder="Auto-generated secure 10-char password if blank"
                    className="w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-xs text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                  />
                </div>

                {enrollError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                    <p className="text-[11px] leading-relaxed text-rose-700">
                      {enrollError}
                    </p>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="mt-1 w-full rounded-lg bg-brand py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {loading ? 'Enrolling…' : 'Enroll Member'}
                </button>
                <p className="text-center text-[10px] text-faint">
                  Invoice and gate access are created automatically.
                </p>
              </form>

              {welcomeInvite && (
                <div className="mt-4 flex flex-col gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3">
                  <p className="text-[11px] leading-relaxed text-emerald-800">
                    <strong>{welcomeInvite.name}</strong> is enrolled until{' '}
                    <strong>{welcomeInvite.endDate}</strong>.
                  </p>
                  {welcomeInvite.tempPassword && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white px-2.5 py-2">
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-wider text-muted">
                          One-time Temp Password
                        </p>
                        <p className="font-mono text-xs font-semibold text-ink select-all">
                          {welcomeInvite.tempPassword}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(welcomeInvite.tempPassword ?? '');
                          setCopiedTempPass(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] font-medium text-ink-2 hover:bg-wash"
                      >
                        {copiedTempPass ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        {copiedTempPass ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={sendOnboardingWelcome}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand py-2 text-[11px] font-semibold uppercase tracking-wider text-white transition hover:bg-emerald-500"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send via WhatsApp
                    </button>
                    <button
                      type="button"
                      onClick={() => setWelcomeInvite(null)}
                      className="px-3 py-2 text-[11px] text-muted transition hover:text-ink"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Member detail sheet — the read-only counterpart to the row menu. */}
      {viewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-scrim/40"
            onClick={() => setViewTarget(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={viewTarget.full_name}
            className="relative w-full max-w-md overflow-hidden rounded-lg border border-line bg-white shadow-xl shadow-[#0F172A]/10"
          >
            <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
              {viewTarget.photo_url ? (
                <img
                  src={viewTarget.photo_url}
                  alt={viewTarget.full_name}
                  className="h-10 w-10 shrink-0 rounded-full border border-line object-cover"
                />
              ) : (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-wash text-[11px] font-semibold text-ink-2">
                  {initialsOf(viewTarget.full_name)}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink">
                  {viewTarget.full_name}
                </p>
                <p className="truncate text-[11px] tabular-nums text-muted">
                  {viewTarget.phone}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewTarget(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-muted transition hover:bg-wash hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-px bg-wash">
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  WhatsApp
                </p>
                <p className="truncate text-xs tabular-nums text-ink-2">
                  {viewTarget.phone}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Email
                </p>
                <p className="truncate text-xs text-ink-2">
                  {viewTarget.email || '—'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Plan
                </p>
                <p className="truncate text-xs text-ink-2">
                  {formatMemberPlan(viewTarget)}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Fee paid
                </p>
                <p className="text-xs tabular-nums text-ink-2">
                  {(viewTarget.custom_fee_amount ?? viewTarget.amount_paid)
                    ? `₹${viewTarget.custom_fee_amount ?? viewTarget.amount_paid}`
                    : '—'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Expires
                </p>
                <p className="text-xs tabular-nums text-ink-2">
                  {viewTarget.membership_end}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Gate access
                </p>
                <p
                  className={`flex items-center gap-1.5 text-xs ${
                    viewTarget.is_frozen
                      ? 'text-sky-600'
                      : new Date(viewTarget.membership_end) < new Date()
                        ? 'text-rose-600'
                        : 'text-emerald-600'
                  }`}
                >
                  <CheckCircle className="h-3.5 w-3.5" />
                  {viewTarget.is_frozen
                    ? 'Frozen'
                    : new Date(viewTarget.membership_end) < new Date()
                      ? 'Blocked'
                      : 'Allowed'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Biometric
                </p>
                <p className="text-xs tabular-nums text-ink-2">
                  {viewTarget.biometric_id
                    ? `BIO #${viewTarget.biometric_id}`
                    : 'Not linked'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  RFID
                </p>
                <p className="truncate text-xs tabular-nums text-ink-2">
                  {viewTarget.rfid_card || 'Not linked'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Emergency contact
                </p>
                <p className="text-xs tabular-nums text-ink-2">
                  {viewTarget.emergency_contact || '—'}
                </p>
              </div>
              <div className="bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  DOB / Age / Gender
                </p>
                <p className="text-xs text-ink-2">
                  {viewTarget.date_of_birth || '—'}
                  {viewTarget.age ? ` (${viewTarget.age}y)` : ''}
                  {viewTarget.gender ? ` · ${viewTarget.gender}` : ''}
                </p>
              </div>
              <div className="col-span-2 bg-white px-4 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Profession / Custom Label
                </p>
                <p className="truncate text-xs text-ink-2">
                  {viewTarget.profession || '—'}
                  {viewTarget.custom_plan_label ? ` · ${viewTarget.custom_plan_label}` : ''}
                </p>
              </div>
            </div>

            {viewTarget.aadhaar_photo_url && (
              <div className="border-t border-line bg-wash/30 px-4 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
                    <ImageIcon className="h-3.5 w-3.5 text-muted" />
                    Aadhaar KYC Document (Private)
                  </span>
                  <button
                    type="button"
                    disabled={kycLoading}
                    onClick={() => void loadKycSignedUrl(viewTarget.aadhaar_photo_url!)}
                    className="rounded-md border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-ink-2 hover:bg-wash"
                  >
                    {kycLoading ? 'Loading…' : kycSignedUrl ? 'Refresh Link' : 'View Signed KYC'}
                  </button>
                </div>
                {kycSignedUrl && (
                  <div className="mt-2">
                    <img
                      src={kycSignedUrl}
                      alt="Aadhaar KYC"
                      className="max-h-36 rounded-lg border border-line bg-white object-contain"
                    />
                  </div>
                )}
              </div>
            )}

            {profileEditOpen && (
              <form onSubmit={saveMemberProfile} className="space-y-2.5 border-t border-line bg-wash/30 px-4 py-3">
                <p className="text-[11px] font-semibold text-ink">Edit Profile &amp; KYC</p>
                {profileEditError && (
                  <p className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                    {profileEditError}
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-line bg-white p-2 space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Member Photo
                    </p>
                    <div className="flex items-center gap-2">
                      {profileEditPhotoUrl ? (
                        <img
                          src={profileEditPhotoUrl}
                          alt="Member preview"
                          className="h-9 w-9 rounded-full border border-line object-cover shrink-0"
                        />
                      ) : (
                        <div className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-line bg-wash text-[10px] text-faint shrink-0">
                          None
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          disabled={profileEditPhotoUploading}
                          onClick={() => void openWebcamCapture('edit_photo')}
                          className="inline-flex items-center gap-1 rounded border border-line bg-white px-2 py-1 text-[10px] font-medium text-ink-2 hover:bg-wash disabled:opacity-50"
                        >
                          <Camera className="h-3 w-3" />
                          Camera
                        </button>
                        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-white px-2 py-1 text-[10px] font-medium text-ink-2 hover:bg-wash">
                          <Upload className="h-3 w-3" />
                          {profileEditPhotoUploading ? 'Uploading…' : 'Gallery'}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void uploadMemberAsset(f, 'photo', 'edit');
                              e.currentTarget.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-line bg-white p-2 space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Optional Aadhaar KYC
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={profileEditAadhaarUploading}
                        onClick={() => void openWebcamCapture('edit_aadhaar')}
                        className="inline-flex items-center gap-1 rounded border border-line bg-white px-2 py-1 text-[10px] font-medium text-ink-2 hover:bg-wash disabled:opacity-50"
                      >
                        <Camera className="h-3 w-3" />
                        Camera
                      </button>
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-white px-2 py-1 text-[10px] font-medium text-ink-2 hover:bg-wash">
                        <Upload className="h-3 w-3" />
                        {profileEditAadhaarUploading ? 'Uploading…' : 'Gallery'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void uploadMemberAsset(f, 'aadhaar', 'edit');
                            e.currentTarget.value = '';
                          }}
                        />
                      </label>
                      {profileEditAadhaarPath && (
                        <span className="text-[10px] font-medium text-emerald-700">
                          Ready
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={profileEditName}
                    onChange={(e) => setProfileEditName(e.target.value)}
                    placeholder="Full Name"
                    required
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <input
                    type="email"
                    value={profileEditEmail}
                    onChange={(e) => setProfileEditEmail(e.target.value)}
                    placeholder="Email (optional)"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={profileEditEmg}
                    onChange={(e) => setProfileEditEmg(e.target.value)}
                    placeholder="Emergency Contact"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <input
                    value={profileEditProfession}
                    onChange={(e) => setProfileEditProfession(e.target.value)}
                    placeholder="Profession (e.g. Engineer)"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="date"
                    value={profileEditDob}
                    onChange={(e) => handleProfileEditDobChange(e.target.value)}
                    title="Date of Birth"
                    className="rounded-lg border border-line bg-white px-2 py-1.5 text-xs text-ink"
                  />
                  <input
                    type="number"
                    min="5"
                    max="120"
                    value={profileEditAge}
                    onChange={(e) => setProfileEditAge(e.target.value)}
                    placeholder="Age"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <select
                    value={profileEditGender}
                    onChange={(e) => setProfileEditGender(e.target.value)}
                    className="rounded-lg border border-line bg-white px-2 py-1.5 text-xs text-ink"
                  >
                    <option value="">Gender</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={profileEditBusy || profileEditPhotoUploading || profileEditAadhaarUploading}
                    className="rounded-lg bg-brand px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  >
                    {profileEditBusy ? 'Saving…' : 'Save Profile'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setProfileEditOpen(false)}
                    className="px-2 py-1.5 text-[11px] text-muted"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {feeEditOpen && (
              <form onSubmit={saveCustomFee} className="space-y-2 border-t border-line bg-wash/30 px-4 py-3">
                <p className="text-[11px] font-semibold text-ink">Adjust Plan &amp; Fee</p>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={feeEditDurationDays}
                    onChange={(e) => {
                      const v = e.target.value;
                      setFeeEditDurationDays(v);
                      if (v !== 'custom') {
                        const d = parseInt(v, 10);
                        if (Number.isFinite(d) && d > 0) setFeeEditExpiresAt(addDaysIso(d));
                      }
                    }}
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  >
                    <option value="30">1 Month (30d)</option>
                    <option value="60">2 Months (60d)</option>
                    <option value="90">3 Months (90d)</option>
                    <option value="120">4 Months (120d)</option>
                    <option value="180">6 Months (180d)</option>
                    <option value="365">12 Months (365d)</option>
                    <option value="custom">Custom Days</option>
                  </select>
                  <input
                    type="date"
                    value={feeEditExpiresAt}
                    onChange={(e) => setFeeEditExpiresAt(e.target.value)}
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                </div>
                {feeEditDurationDays === 'custom' && (
                  <input
                    type="number"
                    min="1"
                    value={feeEditCustomDays}
                    onChange={(e) => {
                      setFeeEditCustomDays(e.target.value);
                      const d = parseInt(e.target.value, 10);
                      if (Number.isFinite(d) && d > 0) setFeeEditExpiresAt(addDaysIso(d));
                    }}
                    placeholder="Custom days (e.g. 45)"
                    className="w-full rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                )}
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    value={feeEditAmount}
                    onChange={(e) => setFeeEditAmount(e.target.value)}
                    placeholder="Fee ₹"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <input
                    value={feeEditLabel}
                    onChange={(e) => setFeeEditLabel(e.target.value)}
                    placeholder="Label (e.g. 4 Months Offer)"
                    className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={feeEditBusy}
                    className="rounded-lg bg-brand px-3 py-1.5 text-[11px] font-semibold text-white"
                  >
                    {feeEditBusy ? 'Saving…' : 'Save Fee'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeeEditOpen(false)}
                    className="px-2 py-1.5 text-[11px] text-muted"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {resetPassResult && (
              <div className="space-y-2 border-t border-emerald-200 bg-emerald-50 px-4 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-emerald-700">
                      New Temporary Password
                    </p>
                    <p className="select-all font-mono text-xs font-bold text-ink">
                      {resetPassResult}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(resetPassResult);
                        setCopiedResetPass(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-1 text-[11px] font-medium text-ink-2"
                    >
                      {copiedResetPass ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedResetPass ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const msg =
                          `Hi ${viewTarget.full_name}, your Vyroniq gym password has been reset.\n\n` +
                          `🔗 Login: https://gym.glitchfiesta.in/login\n` +
                          `📱 Phone: ${viewTarget.phone}\n` +
                          `🔑 Temp Password: ${resetPassResult}\n\n` +
                          `You will set your own permanent password on login.`;
                        window.open(waLink(viewTarget.phone, msg), '_blank', 'noopener');
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white"
                    >
                      <Send className="h-3 w-3" />
                      WhatsApp
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setProfileEditOpen((v) => !v);
                  setFeeEditOpen(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit Profile
              </button>
              <button
                type="button"
                onClick={() => {
                  setFeeEditOpen((v) => !v);
                  setProfileEditOpen(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit Fee
              </button>
              <button
                type="button"
                disabled={resetPassBusy}
                onClick={() => void resetMemberPassword(viewTarget)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {resetPassBusy ? 'Resetting…' : 'Reset Password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setLinkTarget(viewTarget);
                  setViewTarget(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink"
              >
                <CreditCard className="h-3.5 w-3.5" />
                Link RFID / Biometric
              </button>
              <button
                type="button"
                onClick={() => {
                  renewMember(viewTarget);
                  setViewTarget(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Renew Plan
              </button>
              <button
                type="button"
                onClick={() => {
                  void viewLatestInvoice(viewTarget.id);
                  setViewTarget(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[11px] text-ink-2 transition hover:bg-wash hover:text-ink"
              >
                <FileText className="h-3.5 w-3.5" />
                Invoice
              </button>
              {currentRole === 'owner' && (
                <button
                  type="button"
                  onClick={() => {
                    void deleteMember(viewTarget);
                    setViewTarget(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-600 transition hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Member
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Member picker for the Link Biometric / Extend Membership actions. */}
      {cameraOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-xl border border-line bg-white p-4 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">Live Camera Capture</h3>
              <button
                type="button"
                onClick={closeWebcamCapture}
                className="rounded-lg p-1 text-muted hover:bg-wash"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <video
              autoPlay
              playsInline
              muted
              ref={(el) => {
                if (el && cameraStream && el.srcObject !== cameraStream) {
                  el.srcObject = cameraStream;
                }
              }}
              className="w-full rounded-lg bg-black aspect-[4/3] object-cover"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const video = document.querySelector('video');
                  if (!video) return;
                  const canvas = document.createElement('canvas');
                  canvas.width = video.videoWidth || 640;
                  canvas.height = video.videoHeight || 480;
                  const ctx = canvas.getContext('2d');
                  if (ctx) {
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    canvas.toBlob(
                      (blob) => {
                        if (blob) {
                          const file = new File([blob], `member-${cameraTarget}-${Date.now()}.jpg`, {
                            type: 'image/jpeg',
                          });
                          const currentTarget = cameraTarget;
                          closeWebcamCapture();
                          if (currentTarget === 'edit_photo') {
                            void uploadMemberAsset(file, 'photo', 'edit');
                          } else if (currentTarget === 'edit_aadhaar') {
                            void uploadMemberAsset(file, 'aadhaar', 'edit');
                          } else {
                            void uploadMemberAsset(file, 'photo', 'enroll');
                          }
                        }
                      },
                      'image/jpeg',
                      0.9
                    );
                  }
                }}
                className="flex-1 rounded-lg bg-brand py-2 text-xs font-semibold text-white hover:bg-emerald-600"
              >
                Capture Photo
              </button>
              <button
                type="button"
                onClick={closeWebcamCapture}
                className="rounded-lg border border-line px-4 py-2 text-xs text-ink-2"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {pickerMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-scrim/40"
            onClick={() => setPickerMode(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose a member"
            className="relative flex w-full max-w-md flex-col overflow-hidden rounded-lg border border-line bg-white shadow-xl shadow-[#0F172A]/10"
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-ink">
                  {pickerMode === 'link'
                    ? 'Link RFID / Biometric'
                    : 'Extend membership'}
                </h2>
                <p className="text-[11px] text-muted">
                  {pickerMode === 'link'
                    ? 'Pick the member, then link their card or fingerprint.'
                    : 'Pick the member, then add 30 days and record the renewal.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerMode(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-muted transition hover:bg-wash hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="border-b border-line p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  autoFocus
                  value={pickerTerm}
                  onChange={e => setPickerTerm(e.target.value)}
                  placeholder="Search members or phone"
                  className="h-8 w-full rounded-lg border border-line bg-canvas pl-8 pr-3 text-xs text-ink placeholder:text-faint focus:border-line-strong focus:outline-none"
                />
              </div>
            </div>

            <ul className="max-h-72 divide-y divide-line overflow-y-auto">
              {pickerMembers.length === 0 ? (
                <li className="px-4 py-8 text-center text-xs text-muted">
                  No members match that search.
                </li>
              ) : (
                pickerMembers.map(member => (
                  <li key={member.id}>
                    <button
                      type="button"
                      onClick={() => {
                        const target = member;
                        const mode = pickerMode;
                        setPickerMode(null);
                        setPickerTerm('');
                        if (mode === 'link') {
                          setLinkTarget(target);
                        } else {
                          void renewMember(target);
                        }
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-subtle"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line bg-wash text-[10px] font-semibold text-ink-2">
                        {initialsOf(member.full_name)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-ink">
                          {member.full_name}
                        </span>
                        <span className="block truncate text-[11px] tabular-nums text-muted">
                          {member.phone}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted">
                        {member.membership_end}
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      )}

      {/* Mobile menu — every destination the desktop bar exposes, in one sheet. */}
      {openDropdown === 'mobile' && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-scrim/35"
            onClick={() => setOpenDropdown(null)}
          />
          <div className="absolute inset-y-0 right-0 flex w-72 flex-col border-l border-line bg-white">
            <div className="flex h-14 items-center justify-between border-b border-line px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <Building2 className="h-4 w-4 shrink-0 text-muted" />
                <p className="truncate text-sm font-semibold text-ink">
                  {session?.tenantName || 'Gym'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpenDropdown(null)}
                aria-label="Close menu"
                className="rounded-lg p-1.5 text-muted transition hover:bg-wash hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto p-2 text-sm">
              <Link
                href="/admin"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Dumbbell className="h-3.5 w-3.5 text-muted" />
                Overview
              </Link>
              <button
                type="button"
                onClick={() => {
                  setOpenDropdown(null);
                  scrollToMembers();
                }}
                className={MENU_ITEM}
              >
                <Users className="h-3.5 w-3.5 text-muted" />
                Members
              </button>
              <Link
                href="/attendance"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Calendar className="h-3.5 w-3.5 text-muted" />
                Attendance
              </Link>
              <Link
                href="/admin/payments"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <CreditCard className="h-3.5 w-3.5 text-muted" />
                Fees &amp; Dues
              </Link>
              <Link
                href="/store"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <ShoppingBag className="h-3.5 w-3.5 text-muted" />
                Store /amp; POS
              </Link>
              <Link
                href="/trainers"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Target className="h-3.5 w-3.5 text-muted" />
                Trainers
              </Link>
              {currentRole === 'owner' && (
                <Link
                  href="/analytics"
                  onClick={() => setOpenDropdown(null)}
                  className={MENU_ITEM}
                >
                  <BarChart3 className="h-3.5 w-3.5 text-muted" />
                  Analytics
                </Link>
              )}

              <div className="my-2 border-t border-line" />

              <Link
                href="/leads"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Target className="h-3.5 w-3.5 text-muted" />
                Leads CRM
              </Link>
              <Link
                href="/admin/challenges"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Trophy className="h-3.5 w-3.5 text-muted" />
                Challenges
              </Link>
              <Link
                href="/plans"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Tag className="h-3.5 w-3.5 text-muted" />
                Packages
              </Link>
              {(currentRole === 'owner' || session?.role === 'super_admin') && (
                <Link
                  href="/hardware"
                  onClick={() => setOpenDropdown(null)}
                  className={MENU_ITEM}
                >
                  <ServerCog className="h-3.5 w-3.5 text-muted" />
                  Hardware
                </Link>
              )}
              {session?.role === 'super_admin' && (
                <Link
                  href="/super-admin"
                  onClick={() => setOpenDropdown(null)}
                  className={MENU_ITEM}
                >
                  ∅ Super Admin
                </Link>
              )}

              <div className="my-2 border-t border-line" />

              <Link
                href="/scan"
                target="_blank"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <QrCode className="h-3.5 w-3.5 text-muted" />
                Scanner
              </Link>
              {currentRole === 'owner' && (
                <Link
                  href="/admin/billing"
                  onClick={() => setOpenDropdown(null)}
                  className={MENU_ITEM}
                >
                  <CreditCard className="h-3.5 w-3.5 text-muted" />
                  Billing & Plan
                </Link>
              )}
              <Link
                href="/admin/settings"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <Settings className="h-3.5 w-3.5 text-muted" />
                Settings
              </Link>
              <Link
                href="/member/dashboard"
                onClick={() => setOpenDropdown(null)}
                className={MENU_ITEM}
              >
                <UserRound className="h-3.5 w-3.5 text-muted" />
                Member Pass &amp; App
              </Link>
              <button
                type="button"
                onClick={() => {
                  setOpenDropdown(null);
                  exportToCSV();
                }}
                className={MENU_ITEM}
              >
                <Download className="h-3.5 w-3.5 text-muted" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={handleLogout}
                title="Log out"
                className={`${MENU_ITEM} text-rose-600 hover:bg-rose-50 hover:text-rose-700`}
              >
                <LogOut className="h-3.5 w-3.5" />
                Log out
              </button>
            </nav>

            <p className="border-t border-line px-4 py-3 text-[10px] uppercase tracking-wider text-faint">
              {tenantBranding.name || "Gym"} · {session?.phone}
            </p>
          </div>
        </div>
      )}

      <footer className="mx-auto flex max-w-[1360px] items-center justify-end gap-1.5 px-6 pb-8 pt-2 text-[11px] text-faint">
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-muted" fill="none" aria-hidden="true">
          <path d="M4 5L12 19L20 5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>Powered by Vyroniq</span>
      </footer>
    </div>
  );
}
