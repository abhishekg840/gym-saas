'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import {
  Bell,
  ChevronRight,
  Dumbbell,
  Flame,
  Home,
  Loader2,
  LogOut,
  MessageCircle,
  Package,
  Pencil,
  Phone,
  Pin,
  Plus,
  Settings,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ShoppingBag,
  Store,
  Target,
  Timer,
  TrendingDown,
  TrendingUp,
  Trophy,
  User,
  Utensils,
  X,
} from 'lucide-react';
import { fetchServerSession, readSession, clearSession, type GymSession } from '@/lib/session';
import { hardSignOut } from '@/lib/logout';
import LiveCrowdCard from '@/components/live-crowd-card';
import { PASS_WINDOW_MS } from '@/lib/passtoken';
import { mintGatePass } from '@/lib/passmint';
import AvatarUploader from '@/components/avatar-uploader';
import AccountSettings from '@/components/account-settings';
import BadgeShowcase from '@/components/badge-showcase';
import HardwareIdentityCard from '@/components/hardware-identity-card';
import MemberProPanel from '@/components/member-pro-tabs';
import PasswordGate from '@/components/password-gate';
import ActiveSessionModal from '@/components/active-session-modal';
import { loadHardwareIdentity, rfidDisplay, slotDisplay, HARDWARE_IDENTITY_HINT, type HardwareIdentity } from '@/lib/identity';
import { loadBadges, loadMemberStats, type MemberBadge, type MemberStats } from '@/lib/gamification';
import {
  EMPTY_STREAK,
  WORKOUT_SPLITS,
  SPLIT_SUGGESTIONS,
  cancelReservation,
  expiryCountdown,
  gymOpenState,
  lastPerformance,
  loadCompanionData,
  logWeight,
  logWorkout,
  reserveProduct,
  rushLevel,
  setUsername,
  splitVolume,
  streakHeadline,
  timeAgo,
  weightSparkPath,
  weightTrend,
  type CompanionData,
  type WorkoutSplit,
} from '@/lib/companion';

// =============================================================================
// Shell constants — the whole member app is one light surface
// =============================================================================
type TabId = 'home' | 'workout' | 'diet' | 'progress' | 'store';

const TABS: { id: TabId; label: string; icon: typeof Home }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'workout', label: 'Workout', icon: Dumbbell },
  { id: 'diet', label: 'Diet', icon: Utensils },
  { id: 'progress', label: 'Progress', icon: TrendingUp },
  { id: 'store', label: 'Store', icon: Store },
];

/** Every card in the app: matte obsidian surface, razor-thin border. */
const CARD = 'rounded-2xl border border-white/[0.07] bg-[#121417]';

/** Primary flat CTA button: high-contrast emerald with dark text. */
const PRIMARY =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-[#10B981] hover:bg-emerald-400 text-[#0A0B0D] font-semibold disabled:opacity-60';

/** Tactile feedback for every pressable. */
const TAP = 'transition-all duration-150 active:scale-[0.97]';

const INPUT =
  'w-full rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2.5 text-sm text-[#F5F7FA] placeholder:text-[#8A94A6] outline-none focus:border-[#10B981]';

/** The member-facing name for a reservation's state. */
const RESERVATION_LABEL: Record<string, { label: string; tone: string; hint: string }> = {
  pending: {
    label: 'Waiting at Desk',
    tone: 'bg-amber-50 text-amber-700 border-amber-200',
    hint: 'Show this screen at the counter to collect it.',
  },
  picked_up: {
    label: 'Picked Up',
    tone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    hint: 'Handed over and billed at the desk.',
  },
  cancelled: {
    label: 'Cancelled',
    tone: 'bg-slate-100 text-slate-500 border-slate-200',
    hint: 'This reservation was closed.',
  },
};

/** Store categories, with the icon the catalogue groups them under. */
const CATEGORY_META: Record<string, { label: string; icon: typeof Package }> = {
  protein: { label: 'Protein', icon: Package },
  supplements: { label: 'Supplements', icon: Package },
  merchandise: { label: 'Gear', icon: ShoppingBag },
  beverages: { label: 'Drinks', icon: Utensils },
  gear: { label: 'Gear', icon: ShoppingBag },
};

interface StoreItem {
  id: string;
  name: string;
  category: string;
  selling_price: number;
  stock_quantity: number;
  /**
   * Public Storage URL of the product photo, or null for no photo. Added by
   * migration 0007; the member store could not show it until the query above
   * started asking for this column.
   */
  image_url?: string | null;
}

/** What /api/member/pass returns for the signed-in member. */
interface PassMember {
  id: string;
  full_name: string;
  phone: string;
  username: string | null;
  tenant_id: string | null;
  tenant_name: string;
  upi_id: string | null;
  membership_end: string | null;
  status: string;
  is_frozen: boolean;
  freeze_end_date: string | null;
  is_expired: boolean;
}

/** Member-facing labels for the notice `type` an owner picks in /admin/settings. */
const NOTICE_LABELS: Record<string, string> = {
  general: 'Notice',
  alert: 'Alert',
  event: 'Event',
  maintenance: 'Maintenance',
  offer: 'Offer',
};

/** Tailwind for each notice badge. Keyed the same way as NOTICE_LABELS. */
const NOTICE_TONES: Record<string, string> = {
  general: 'border-slate-200 bg-slate-100 text-slate-600',
  alert: 'border-rose-200 bg-rose-50 text-rose-700',
  event: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  maintenance: 'border-amber-200 bg-amber-50 text-amber-700',
  offer: 'border-cyan-200 bg-cyan-50 text-cyan-700',
};

interface TabProps {
  data: CompanionData;
  onFlash: (message: string, kind?: 'ok' | 'bad') => void;
  onSaved: () => Promise<void>;
}

/** Why the gate pass cannot be shown, in member-facing words. Null = show it. */
interface PassLock {
  title: string;
  message: string;
  /** The tailwind tone for the card that replaces the QR code. */
  tone: string;
}

/**
 * A clock that only runs while `active`.
 *
 * Reading the wall clock during render is impure and React has no reason to
 * re-render when a second passes, so time is modelled as state an interval
 * advances. The first reading lands on a macrotask rather than synchronously in
 * the effect body, which keeps the component from cascading a render before it
 * has anything to show.
 */
function useClock(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!active) return;

    const tick = () => setNow(Date.now());

    const prime = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, intervalMs);

    return () => {
      window.clearTimeout(prime);
      window.clearInterval(interval);
    };
  }, [active, intervalMs]);

  return now;
}

function greeting(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

// =============================================================================
// The app shell
// =============================================================================

export default function MemberDashboard() {
  const router = useRouter();

  /**
   * The session, read once on mount. `null` covers both "still hydrating" and
   * "not signed in", which is why the redirect lives in an effect below: the gate
   * cannot tell those two apart before localStorage is readable.
   */
  const [session, setSession] = useState<GymSession | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<TabId>('home');
  const [data, setData] = useState<CompanionData | null>(null);
  const [pass, setPass] = useState<PassMember | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeKind, setNoticeKind] = useState<'ok' | 'bad'>('ok');
  const [insideNow, setInsideNow] = useState(0);
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [qrSeconds, setQrSeconds] = useState<number | null>(null);
  /**
   * True when the last mint attempt returned no token. A valid-but-unminted
   * pass (server has no AUTH_SECRET yet, or a dropped request) must not be
   * mistaken for a dead membership — the card says "getting ready" and offers a
   * retry instead of sending the member to the front desk.
   */
  const [qrError, setQrError] = useState(false);

  /** The 30-second window the last minted token belongs to. */
  const lastWindow = useRef(-1);
  /** The greeting is decided once per mount, so it cannot flip mid-session. */
  const [greetingAt] = useState(() => new Date());

  // ---- Phase 10 identity (photo, hardware credentials, badges) ---------------
  // Held here, not inside HealthTab, because the header avatar and the profile
  // modal need the same photo without the tab being mounted.
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [hardware, setHardware] = useState<HardwareIdentity | null>(null);
  const [badges, setBadges] = useState<MemberBadge[]>([]);
  const [stats, setStats] = useState<MemberStats | null>(null);
  /** The profile sheet: photo + hardware identity, reachable from the header. */
  const [profileOpen, setProfileOpen] = useState(false);
  /** Phase 11: the Settings view, which is where the @handle now lives. */
  const [settingsOpen, setSettingsOpen] = useState(false);

  /**
   * Phase 11: until this member has set their own password, the app is BLOCKED
   * behind PasswordGate. Defaults to true so the gate shows on the very first
   * paint rather than flashing the dashboard and then covering it — which would
   * leak the whole member's data for a frame on a shared device.
   */
  const [passwordDone, setPasswordDone] = useState(true);

  const memberId = session?.role === 'member' ? session.userId : null;
  const memberPhone = session?.phone ?? '';

  function flash(message: string, kind: 'ok' | 'bad' = 'ok') {
    setNotice(message);
    setNoticeKind(kind);
  }

  /**
   * The Phase 10 bundle. Badges and the photo are separate concerns from the
   * four tabs' data, so a failed badge read must not blank the dashboard — each
   * load is independent and simply leaves its own slice empty.
   */
  const loadIdentity = useCallback(async () => {
    if (!memberId) return;

    const [identity, earned, memberStats] = await Promise.all([
      loadHardwareIdentity(memberId),
      loadBadges(memberId),
      loadMemberStats(memberId),
    ]);

    setHardware(identity);
    setBadges(earned);
    setStats(memberStats);
  }, [memberId]);

  /** Hydrates verified session from vyroniq_session cookie on mount. */
  useEffect(() => {
    let active = true;
    void fetchServerSession().then((verified) => {
      if (!active) return;
      setSession(verified ?? readSession());
      setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (!session || session.role !== 'member') router.replace('/login');
  }, [ready, session, router]);

  /**
   * DUAL ROLE (Phase 12): does this member ALSO run the gym?
   *
   * The owner-console badge only appears for someone who genuinely has a staff
   * account, so this asks gym_users for a matching phone — scoped to the SAME
   * tenant as the member's, so a member of Gym A never sees a link into an owner
   * console they do not belong to.
   *
   * Read directly rather than through a new endpoint: gym_users is a small
   * operator table the app already reads in /api/auth/login, and this is a
   * single-column existence check on the client for display purposes only. It
   * grants nothing — navigating to / is still checked server-side by the
   * tenant-scoped routes.
   */
  const [isStaffToo, setIsStaffToo] = useState(false);

  // Derived rather than stored: a guard effect that calls setState(false) before
  // returning is the synchronous-update-in-effect pattern. Computing the inputs
  // first and only setting state inside the async continuation keeps the one
  // legitimate state write where it belongs.
  const staffPhone = (session?.phone ?? '').replace(/\D/g, '').slice(-10);
  const staffTenant = session?.tenantId ?? null;
  const canCheckStaff = ready && staffPhone.length === 10 && staffTenant !== null;

  useEffect(() => {
    // No early setState: when the inputs are unusable the state is already the
    // correct value (false), or `arm` below resets it via the cleanup.
    if (!canCheckStaff) return;

    let cancelled = false;

    void (async () => {
      try {
        if (!memberId) return;
        const res = await fetch(
          `/api/member/companion?member_id=${encodeURIComponent(memberId)}`,
          { credentials: 'same-origin', cache: 'no-store' }
        );
        const json = (await res.json()) as { ok?: boolean; is_staff_too?: boolean };
        if (!cancelled && res.ok && json.ok) {
          setIsStaffToo(Boolean(json.is_staff_too));
        }
      } catch {
        /* the badge is a convenience; stay hidden on failure */
      }
    })();

    return () => {
      cancelled = true;
      // Clearing on scope change stops one gym's answer leaking into another's
      // badge after a sign-out, without an extra render on the happy path.
      setIsStaffToo(false);
    };
  }, [canCheckStaff, staffPhone, staffTenant]);

  /** Reloads the four tabs' bundle. */
  const refresh = useCallback(async () => {
    if (!memberId) return;
    const result = await loadCompanionData(memberId);
    if (!result.ok) {
      flash(result.error ?? 'Could not load your dashboard.', 'bad');
      return;
    }
    setData(result.data);

    // Phase 11: the password gate reads the SAME bundle the tabs use, so there
    // is no extra round trip just to decide whether to block the app.
    setPasswordDone(result.data.member?.password_setup_completed !== false);
  }, [memberId]);

  /**
   * The membership lookup behind the Gate Pass. It carries the gym name for the
   * card header and the UPI id for the pay-at-the-desk shortcut.
   */
  const loadPass = useCallback(async () => {
    if (!memberId && !memberPhone) return;

    try {
      const response = await fetch('/api/member/pass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(memberId ? { member_id: memberId } : { phone: memberPhone }),
      });

      const result = (await response.json()) as { ok?: boolean; member?: PassMember };
      if (result.ok && result.member) setPass(result.member);
    } catch {
      // The pass card falls back to the bundle's own member row; a failed lookup
      // is not worth an error banner across the whole screen.
    }
  }, [memberId, memberPhone]);

  useEffect(() => {
    if (!memberId) return;
    // Fetching on mount is an external subscription; the state it writes is the
    // result of that fetch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    void loadPass();
    void loadIdentity();
  }, [memberId, refresh, loadPass, loadIdentity]);

  /**
   * The photo itself. profiles.avatar_url is the column the uploader writes
   * (mirrored into members.avatar_url by the same RPC), so one read covers both
   * the roster view and this header.
   */
  useEffect(() => {
    if (!memberId) return;

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/member/companion?member_id=${encodeURIComponent(memberId)}`,
          { credentials: 'same-origin', cache: 'no-store' }
        );
        const json = (await res.json()) as { ok?: boolean; avatar_url?: string | null };
        if (!cancelled && res.ok && json.ok) {
          setAvatarUrl(json.avatar_url ?? null);
        }
      } catch {
        /* ignore */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [memberId]);

  // --- Live floor count for the rush indicator -------------------------------
  const loadRush = useCallback(async () => {
    const tenantId = data?.tenant_id ?? pass?.tenant_id;
    if (!tenantId) return;

    try {
      const res = await fetch(
        `/api/attendance?view=rush&tenant_id=${encodeURIComponent(tenantId)}`,
        { credentials: 'same-origin', cache: 'no-store' }
      );
      const json = (await res.json()) as { ok?: boolean; insideNow?: number };
      if (res.ok && json.ok && typeof json.insideNow === 'number') {
        setInsideNow(json.insideNow);
      }
    } catch {
      /* keep previous count */
    }
  }, [data?.tenant_id, pass?.tenant_id]);

  useEffect(() => {
    if (!data?.tenant_id && !pass?.tenant_id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadRush();
    const timer = window.setInterval(loadRush, 60_000);
    return () => window.clearInterval(timer);
  }, [data?.tenant_id, pass?.tenant_id, loadRush]);

  /**
   * Membership-only pass state. Phase 5 removed every location rule: a frozen or
   * expired membership is the only thing that can hide the QR code.
   */
  const passLock = useMemo((): PassLock | null => {
    const live = pass ?? data?.member ?? null;
    if (!live) return null;

    if (live.is_frozen) {
      return {
        title: 'Membership Paused',
        message: live.freeze_end_date
          ? `Your membership is paused until ${live.freeze_end_date}. Ask the desk to resume it and your pass returns instantly.`
          : 'Your membership is paused. Ask the desk to resume it and your pass returns instantly.',
        tone: 'bg-slate-50 border-slate-200 text-slate-700',
      };
    }

    if (pass?.is_expired) {
      return {
        title: 'Membership Expired',
        message:
          'Renew at the front desk to reopen your gate pass. Your training history is safe.',
        tone: 'bg-rose-50 border-rose-200 text-rose-700',
      };
    }

    const status = live.status ?? 'active';
    if (status !== 'active') {
      return {
        title: 'Membership Inactive',
        message: `Your membership is marked "${status}". See the front desk to reactivate it.`,
        tone: 'bg-amber-50 border-amber-200 text-amber-800',
      };
    }

    return null;
  }, [pass, data?.member]);

  /**
   * The rotating credential, re-minted on every 30-second window. The claims
   * (member id + phone) travel to /api/member/pass/mint, which signs them
   * server-side — there is no location proof to attach any more, and the kiosk
   * re-checks the membership itself when the code is scanned.
   */
  useEffect(() => {
    if (!memberId) return;

    const tick = () => {
      const windowIndex = Math.floor(Date.now() / PASS_WINDOW_MS);
      setQrSeconds(30 - (Math.floor(Date.now() / 1000) % 30));

      if (windowIndex === lastWindow.current) return;
      lastWindow.current = windowIndex;

      if (passLock) {
        setQrToken(null);
        setQrError(false);
        return;
      }

      // The signature is applied where the key lives; the browser only asks for
      // THIS window's signed token, so a leaked bundle cannot forge one.
      void mintGatePass({ id: memberId, ph: memberPhone }).then((token) => {
        // A newer window may have started while the mint was in flight.
        if (lastWindow.current !== windowIndex) return;
        setQrToken(token);
        // Remember the failure so the card can offer a retry instead of
        // implying the membership itself is the problem.
        setQrError(token === null);
      });
    };

    const prime = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(prime);
      window.clearInterval(interval);
    };
  }, [memberId, memberPhone, passLock]);

  /**
   * Manual retry: force the NEXT interval tick to mint immediately rather than
   * waiting out the rest of the 30-second window. Resetting lastWindow to -1
   * makes the very next tick take the mint branch again.
   */
  function retryPass() {
    lastWindow.current = -1;
    setQrError(false);
  }

  function signOut() {
    // Was `clearSession(); router.replace('/login')` — which is exactly what
    // caused the logout loop: it removed the gym session but left Supabase's
    // tokens in localStorage, autoRefreshToken renewed them on the next mount,
    // and the user was bounced straight back into the app.
    void hardSignOut();
  }

  const displayName = pass?.full_name ?? data?.member?.full_name ?? session?.name ?? 'Member';
  const handle = pass?.username ?? data?.member?.username ?? session?.username ?? null;

  /**
   * Heaviest bench the member has ever logged, for the locked-badges ring. The
   * PR list is already in memory, so this costs nothing extra; a name that does
   * not contain "bench" is ignored on purpose (the SQL rule is the same).
   */
  const heaviestBenchKg = useMemo(
    () =>
      (stats?.prs ?? [])
        .filter((pr) => /bench/i.test(pr.exercise))
        .reduce((max, pr) => Math.max(max, Number(pr.weight) || 0), 0),
    [stats]
  );

  /**
   * Phase 11 (Module 6): the blocking first-run screen.
   *
   * Rendered INSTEAD of the whole app rather than as a modal on top, so no
   * member data is ever painted behind it. On a shared phone at the desk that
   * matters: a dismissible modal would still expose the previous member's
   * streak, weight and gate pass behind it.
   */
  if (!passwordDone) {
    return (
      <PasswordGate
        memberId={memberId}
        name={displayName}
        onFlash={flash}
        onDone={async () => {
          setPasswordDone(true);
          await refresh();
        }}
        // Phase 12: the escape hatch. Deliberately does NOT call
        // fn_member_mark_password_setup — the member still has no password, so
        // password_setup_completed stays false and the reminder can return later
        // from Settings. It only stops this screen from being a dead end.
        onSkip={() => {
          setPasswordDone(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0B0D] pb-24 text-[#F5F7FA]">
      {memberId && (
        <ActiveSessionModal
          memberId={memberId}
          tenantId={data?.tenant_id || pass?.tenant_id || null}
          onSessionClosed={refresh}
        />
      )}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#0A0B0D]/95 backdrop-blur">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2 px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              onClick={() => setProfileOpen(true)}
              title="Edit profile photo"
              aria-label="Open your profile"
              className={`shrink-0 rounded-full ring-1 ring-white/[0.14] ${TAP}`}
            >
              <span className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#181B1F] text-xs font-bold text-[#F5F7FA]">
                {avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={avatarUrl}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                ) : (
                  displayName
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((word) => word.charAt(0))
                    .join('')
                    .toUpperCase() || 'M'
                )}
              </span>
            </button>
            <div className="min-w-0">
              <p className="text-sm font-bold leading-snug tracking-tight text-[#F5F7FA]">{displayName}</p>
              <p className="truncate text-[11px] font-medium text-[#8A94A6]">
                {handle ? `@${handle}` : pass?.tenant_name ?? 'Member'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <LiveCrowdCard tenantId={session?.tenantId ?? pass?.tenant_id ?? data?.tenant_id ?? null} variant="badge" tone="dark" />

            {isStaffToo && (
              <Link
                href="/admin"
                title="You also manage this gym — open the owner console"
                className={`inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#121417] px-2.5 py-2 text-[11px] font-semibold text-[#F5F7FA] hover:bg-[#181B1F] ${TAP}`}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" />
                Owner
              </Link>
            )}

            <button
              onClick={signOut}
              title="Sign out"
              aria-label="Sign out"
              className={`rounded-xl border border-white/[0.08] bg-[#121417] p-2 text-[#8A94A6] hover:text-[#F5F7FA] ${TAP}`}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-md space-y-4 px-4 py-4">
        {notice && (
          <div
            role="status"
            className={`rounded-xl border px-3 py-2.5 text-xs font-medium ${
              noticeKind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {notice}
          </div>
        )}

        {tab === 'home' && (
          <HomeTab
            pass={pass}
            data={data}
            lock={passLock}
            qrToken={qrToken}
            qrSeconds={qrSeconds}
            qrError={qrError}
            insideNow={insideNow}
            displayName={displayName}
            handle={handle}
            hardware={hardware}
            now={greetingAt}
            onRefresh={refresh}
            onRetry={retryPass}
          />
        )}
        {tab === 'progress' && data && (
          <div className="space-y-4">
            <MemberProPanel
              mode="progress"
              tenantId={data?.tenant_id || pass?.tenant_id || session?.tenantId || null}
              memberId={memberId || null}
              onFlash={flash}
            />
            <HealthTab
            data={data}
            onFlash={flash}
            onSaved={refresh}
            avatarUrl={avatarUrl}
            onAvatarChange={setAvatarUrl}
            tenantId={session?.tenantId ?? null}
            hardware={hardware}
            badges={badges}
            bestStreak={data.streak.best}
            heaviestBenchKg={heaviestBenchKg}
            onOpenProfile={() => setProfileOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          </div>
        )}
        {tab === 'workout' && (
          <MemberProPanel
            mode="workout"
            tenantId={data?.tenant_id || pass?.tenant_id || session?.tenantId || null}
            memberId={memberId || null}
            onFlash={flash}
          />
        )}
        {tab === 'diet' && (
          <MemberProPanel
            mode="diet"
            tenantId={data?.tenant_id || pass?.tenant_id || session?.tenantId || null}
            memberId={memberId || null}
            onFlash={flash}
          />
        )}
        {tab === 'store' && data && <StoreTab data={data} onFlash={flash} onSaved={refresh} />}
      </main>

      {/* Settings — where the @handle, personal details and security live
          (Phase 11). Separate from the profile sheet on purpose: changing a
          handle is a deliberate, rate-limited act, not a photo edit. */}
      {settingsOpen && data && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Account settings"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-white/[0.08] bg-[#0A0B0D] p-4 sm:rounded-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-widest text-[#8A94A6]">
                Settings
              </p>
              <button
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
                className={`rounded-xl border border-white/[0.08] bg-[#121417] p-2 text-[#8A94A6] hover:text-[#F5F7FA] ${TAP}`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <AccountSettings
              memberId={data.member?.id ?? null}
              currentUsername={data.member?.username ?? null}
              passwordDone={data.member?.password_setup_completed !== false}
              profile={{
                display_name: data.profile.display_name,
                emergency_phone: data.profile.emergency_phone,
                gender: data.profile.gender,
                date_of_birth: data.profile.date_of_birth,
                username_changed_at: data.profile.username_changed_at,
              }}
              onSaved={refresh}
              onFlash={flash}
              onLogout={signOut}
            />
          </div>
        </div>
      )}

      {/* The header profile sheet. Same uploader, same hardware card, no
          duplication: the Health tab is the deep version of this sheet. */}
      {profileOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Your profile"
          onClick={() => setProfileOpen(false)}
        >
          <div
            className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-white/[0.08] bg-[#0A0B0D] p-4 sm:rounded-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-widest text-[#8A94A6]">
                Your Profile
              </p>
              <button
                onClick={() => setProfileOpen(false)}
                aria-label="Close profile"
                className={`rounded-xl border border-white/[0.08] bg-[#121417] p-2 text-[#8A94A6] hover:text-[#F5F7FA] ${TAP}`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className={`${CARD} flex items-center gap-4 p-4`}>
              <AvatarUploader
                memberId={memberId}
                tenantId={session?.tenantId ?? null}
                name={displayName}
                avatarUrl={avatarUrl}
                onFlash={flash}
                onChanged={setAvatarUrl}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-extrabold tracking-tight">{displayName}</p>
                <p className="truncate text-[11px] font-medium text-slate-500">
                  {handle ? `@${handle}` : 'Vyroniq member'}
                </p>
                <p className="mt-1.5 text-[11px] font-medium text-slate-500">
                  Tap the camera to add a photo, or the bin to remove it.
                </p>
              </div>
            </div>

            <div className="mt-3">
              <HardwareIdentityCard identity={hardware} />
            </div>

            <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
                <path d="M4 5L12 19L20 5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>Powered by Vyroniq</span>
            </div>
          </div>
        </div>
      )}

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.06] bg-[#0D0F12] pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto grid max-w-md grid-cols-5">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                onClick={() => setTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative flex flex-col items-center gap-1 py-2.5 ${TAP} ${
                  active ? 'text-[#F5F7FA]' : 'text-[#8A94A6]'
                }`}
              >
                {active && (
                  <span className="absolute top-0 h-0.5 w-7 rounded-full bg-[#10B981]" />
                )}
                <Icon className={`h-5 w-5 ${active ? 'text-[#10B981]' : 'text-[#8A94A6]'}`} />
                <span className="text-[11px] font-semibold">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

// =============================================================================
// Tab 1 — Home & Gate Pass
// =============================================================================

/** One paired floor visit from fn_member_sessions (Phase 22). */
interface FloorSession {
  session_id: string | null;
  date: string | null;
  checkin_at: string;
  checkout_at: string | null;
  duration_minutes: number | null;
  /** True while the member is still on the floor (no OUT punch yet). */
  open: boolean;
}

/** "6:42 PM" — the clock half of a session row. */
function fmtClock(value: string): string {
  return new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

interface HomeTabProps {
  pass: PassMember | null;
  data: CompanionData | null;
  /** Decided once in the parent so the QR and the notice cannot disagree. */
  lock: PassLock | null;
  qrToken: string | null;
  qrSeconds: number | null;
  /** True once a mint attempt came back empty (vs. the first load in flight). */
  qrError: boolean;
  insideNow: number;
  displayName: string;
  handle: string | null;
  /** Read-only gate credentials, shown under the QR (Modules 10 & 33). */
  hardware: HardwareIdentity | null;
  now: Date;
  onRefresh: () => Promise<void>;
  /** Re-attempts an immediate mint when the rotating pass failed to load. */
  onRetry: () => void;
}

function HomeTab({
  pass,
  data,
  lock,
  qrToken,
  qrSeconds,
  qrError,
  insideNow,
  displayName,
  handle,
  hardware,
  now,
  onRefresh,
  onRetry,
}: HomeTabProps) {
  // Phase 11: the gym's real weekly schedule (IST) instead of a hardcoded
  // 05:00-23:00 that was wrong for most gyms.
  const hours = gymOpenState(new Date(), data?.member?.operating_hours);
  const rush = rushLevel(insideNow);
  const countdown = expiryCountdown(pass?.membership_end ?? data?.member?.membership_end ?? null);
  const streak = data?.streak ?? EMPTY_STREAK;
  const flame = streakHeadline(streak);
  const announcements = data?.announcements.slice(0, 3) ?? [];

  // Phase 22: paired floor sessions (entry → exit + duration, stamped by the
  // exit gate). Loaded here rather than inside the companion bundle so a slow
  // ledger can never delay the rotating pass, and only the Home tab reads it.
  const memberId = data?.member?.id ?? null;
  const [sessions, setSessions] = useState<FloorSession[]>([]);
  useEffect(() => {
    if (!memberId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/member/sessions?member_id=${encodeURIComponent(memberId)}&limit=8`,
          { credentials: 'same-origin', cache: 'no-store' }
        );
        const json = (await res.json()) as { ok?: boolean; sessions?: FloorSession[] };
        if (cancelled) return;
        setSessions(res.ok && json.ok && Array.isArray(json.sessions) ? json.sessions : []);
      } catch {
        if (!cancelled) setSessions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [memberId]);

  return (
    <div className="space-y-5">
      {/* Greeting + Streak: single tight flat horizontal row */}
      <div className="flex items-center justify-between gap-3 px-0.5">
        <p className="truncate text-xs font-medium text-[#8A94A6] tabular-nums">
          <span className="font-semibold text-[#F5F7FA]">{displayName.split(' ')[0]}</span>
          <span className="mx-1.5 text-white/20">·</span>
          <span>{countdown.label}</span>
        </p>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/[0.08] bg-[#121417] px-2.5 py-1 text-[11px] font-semibold tabular-nums text-[#F5F7FA]">
          <span aria-hidden>🔥</span>
          <span>{flame.headline}</span>
        </span>
      </div>

      {/* Apple Wallet / Equinox-style Digital Gate Pass */}
      <section className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-gradient-to-br from-[#171A1F] via-[#121417] to-[#0E1013] p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8A94A6]">
              {pass?.tenant_name ?? 'Member Pass'}
            </p>
            <h2 className="mt-0.5 truncate text-base font-bold tracking-tight text-[#F5F7FA]">
              {displayName}
            </h2>
          </div>
          <span
            className={`shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] ${
              lock ? 'text-rose-400' : 'text-[#10B981]'
            }`}
          >
            {lock ? 'INACTIVE' : 'ACTIVE'}
          </span>
        </div>

        <div className="mt-5 flex flex-col items-center">
          {lock ? (
            <div className="w-full rounded-xl border border-white/[0.08] bg-[#181B1F] p-5 text-center">
              <Bell className="mx-auto mb-2 h-8 w-8 text-[#8A94A6]" />
              <h3 className="text-sm font-bold tracking-tight text-[#F5F7FA]">{lock.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-[#8A94A6]">{lock.message}</p>
            </div>
          ) : qrToken ? (
            <>
              <div className="rounded-xl bg-white p-3">
                <QRCodeSVG value={qrToken} size={184} level="M" />
              </div>
              <div className="mt-3 w-full max-w-[208px] space-y-1.5">
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-[#10B981] transition-all duration-1000"
                    style={{ width: `${Math.min(100, Math.max(0, Math.round(((qrSeconds ?? 0) / 30) * 100)))}%` }}
                  />
                </div>
                <p className="text-center text-[11px] font-medium tabular-nums text-[#8A94A6]">
                  Refreshes in <span className="text-[#F5F7FA]">{qrSeconds ?? 0}s</span>
                </p>
              </div>
            </>
          ) : (
            <div className="w-full rounded-xl border border-white/[0.08] bg-[#181B1F] p-5 text-center">
              <ShieldAlert className="mx-auto mb-2 h-8 w-8 text-amber-400" />
              <h3 className="text-sm font-bold tracking-tight text-[#F5F7FA]">
                {qrError ? "Couldn't load pass" : 'Preparing pass'}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#8A94A6]">
                {qrError
                  ? 'Tap retry to refresh your rotating pass.'
                  : 'Securing your rotating gate pass…'}
              </p>
              <button
                type="button"
                onClick={onRetry}
                className={`mt-3 px-4 py-2 text-xs ${PRIMARY}`}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Try again
              </button>
            </div>
          )}
        </div>

        {/* Clean 3-column metadata strip */}
        <div className="mt-5 grid grid-cols-3 divide-x divide-white/[0.06] border-t border-white/[0.06] pt-3.5 text-center">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
              Status
            </p>
            <p className={`mt-0.5 text-xs font-semibold ${hours.open ? 'text-[#10B981]' : 'text-amber-400'}`}>
              {hours.open ? 'Open' : 'Closed'}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
              Floor
            </p>
            <p className="mt-0.5 text-xs font-semibold tabular-nums text-[#F5F7FA]">
              {insideNow} in
            </p>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#8A94A6]">
              Biometric
            </p>
            <p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#F5F7FA]">
              {hardware?.biometric_linked
                ? slotDisplay(hardware)
                : hardware?.rfid_linked
                  ? rfidDisplay(hardware)
                  : '—'}
            </p>
          </div>
        </div>

        {pass?.upi_id && (
          <p className="mt-3 border-t border-white/[0.06] pt-2.5 text-center text-[11px] font-medium text-[#8A94A6]">
            Desk UPI: <span className="text-[#F5F7FA]">{pass.upi_id}</span>
          </p>
        )}
      </section>

      {/* Recent Sessions: clean hairline-separated rows directly on canvas */}
      <section className="px-0.5">
        <div className="flex items-center justify-between pb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8A94A6]">
            Recent Sessions
          </h3>
          <span className="text-[11px] tabular-nums text-[#8A94A6]">Entry → Exit</span>
        </div>

        {sessions.length === 0 ? (
          <p className="border-t border-white/[0.06] py-3 text-xs text-[#8A94A6]">
            Sessions appear here after your first scan-out.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {sessions.map((session) => (
              <li
                key={session.session_id ?? `open-${session.checkin_at}`}
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold tabular-nums text-[#F5F7FA]">
                    {new Date(session.date ?? session.checkin_at).toLocaleDateString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                    })}
                    <span className="ml-2 font-normal text-[#8A94A6]">
                      {fmtClock(session.checkin_at)}
                      {session.checkout_at ? ` → ${fmtClock(session.checkout_at)}` : ''}
                    </span>
                  </p>
                </div>
                <span
                  className={`shrink-0 text-xs font-semibold tabular-nums ${
                    session.open ? 'text-[#10B981]' : 'text-[#8A94A6]'
                  }`}
                >
                  {session.open ? 'On floor' : `${session.duration_minutes ?? 0} min`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Gym Notices: clean hairline-separated rows */}
      <section className="px-0.5">
        <div className="flex items-center justify-between pb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8A94A6]">
            Notices
          </h3>
          <button
            onClick={() => void onRefresh()}
            className={`inline-flex items-center gap-1 text-[11px] font-medium text-[#8A94A6] hover:text-[#F5F7FA] ${TAP}`}
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>

        {announcements.length === 0 ? (
          <p className="border-t border-white/[0.06] py-3 text-xs text-[#8A94A6]">
            No notices right now.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {announcements.map((notice) => (
              <li key={notice.id} className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#F5F7FA]">{notice.title}</p>
                  <span className="shrink-0 text-[10px] tabular-nums text-[#8A94A6]">
                    {timeAgo(notice.created_at)}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-[#8A94A6]">
                  {notice.body || notice.message}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Community links */}
      <div className="grid grid-cols-2 gap-3">
        <Link href="/member/leaderboard" className={`${CARD} flex flex-col gap-1.5 p-4 ${TAP}`}>
          <Trophy className="h-4 w-4 text-amber-400" />
          <span className="text-xs font-bold text-[#F5F7FA]">Leaderboard</span>
          <span className="text-[11px] text-[#8A94A6]">Monthly rank</span>
        </Link>

        <Link href="/member/challenges" className={`${CARD} flex flex-col gap-1.5 p-4 ${TAP}`}>
          <Target className="h-4 w-4 text-[#10B981]" />
          <span className="text-xs font-bold text-[#F5F7FA]">Challenges</span>
          <span className="text-[11px] text-[#8A94A6]">Gym goals</span>
        </Link>
      </div>
    </div>
  );
}

// =============================================================================
// Tab 2 — Health & Profile
// =============================================================================

/**
 * Extra slices the shell owns and hands down, so the header and this tab can
 * never show two different photos or two different badge counts.
 */
interface HealthExtras {
  avatarUrl: string | null;
  onAvatarChange: (url: string | null) => void;
  /** The member's gym, which is the first path segment of the photo. */
  tenantId: string | null;
  hardware: HardwareIdentity | null;
  badges: MemberBadge[];
  bestStreak: number;
  heaviestBenchKg: number;
  /** Opens the photo sheet (Edit Profile). */
  onOpenProfile: () => void;
  /** Opens Settings, where the @handle and security live. */
  onOpenSettings: () => void;
}

function HealthTab({
  data,
  onFlash,
  onSaved,
  avatarUrl,
  onAvatarChange,
  tenantId,
  hardware,
  badges,
  bestStreak,
  heaviestBenchKg,
  onOpenProfile,
  onOpenSettings,
}: TabProps & HealthExtras) {
  const [weight, setWeight] = useState('');
  const [saving, setSaving] = useState(false);

  const trend = weightTrend(data.weights);
  const spark = weightSparkPath(data.weights);
  const trainer = data.trainer;

  async function submitWeight(event: React.FormEvent) {
    event.preventDefault();
    if (!data.member) return;

    const value = Number(weight);
    if (!Number.isFinite(value) || value < 25 || value > 400) {
      onFlash('Enter a weight between 25 and 400 kg.', 'bad');
      return;
    }

    setSaving(true);
    const result = await logWeight(data.member.id, value);
    setSaving(false);

    if (!result.ok) {
      onFlash(result.error ?? 'Could not save that weigh-in.', 'bad');
      return;
    }

    setWeight('');
    onFlash('Weigh-in saved.', 'ok');
    await onSaved();
  }
  return (
    <div className="space-y-4">
      {/* Profile — identity only. The @handle EDITOR moved to Settings (Phase 11):
          a handle is an identifier with a 30-day cooldown, not something you
          retype on the front card every time you want a different one. */}
      <section className={`${CARD} p-5`}>
        <div className="flex items-start gap-4">
          <AvatarUploader
            memberId={data.member?.id ?? null}
            tenantId={tenantId}
            name={data.member?.full_name ?? 'Member'}
            avatarUrl={avatarUrl}
            onFlash={onFlash}
            onChanged={onAvatarChange}
          />
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
              My Profile
            </p>
            {/* The display name the member chose wins; the gym's roster name is
                the fallback so the card can never render blank. */}
            <h2 className="mt-1 truncate text-lg font-extrabold tracking-tight">
              {data.profile.display_name ?? data.member?.full_name ?? 'Member'}
            </h2>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-lg bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                @{data.member?.username ?? 'handle'}
              </span>
              {/* Active Member pill — the spec's status signal, derived from the
                  same fields the pass card already uses. */}
              {!data.member?.is_frozen &&
              (data.member?.membership_end ?? '') >= new Date().toISOString().slice(0, 10) ? (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                  Active Member
                </span>
              ) : (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                  {data.member?.is_frozen ? 'Frozen' : 'Expired'}
                </span>
              )}
            </div>

            <p className="mt-1.5 text-[11px] font-medium text-[#8A94A6]">
              {data.member?.phone ?? 'No number on file'}
            </p>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={onOpenProfile}
                className={`inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2 text-[11px] font-semibold text-[#F5F7FA] transition hover:bg-white/[0.08] ${TAP}`}
              >
                <Pencil className="h-3.5 w-3.5" /> Edit Profile
              </button>
              <button
                onClick={onOpenSettings}
                className={`inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#181B1F] px-3 py-2 text-[11px] font-semibold text-[#F5F7FA] transition hover:bg-white/[0.08] ${TAP}`}
              >
                <Settings className="h-3.5 w-3.5" /> Settings
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Hardware credentials — read only, assigned by the gate (Modules 10 & 33) */}
      <HardwareIdentityCard identity={hardware} />

      {/* Badges: earned ones in colour, locked ones greyed with a progress ring */}
      <BadgeShowcase
        badges={badges}
        bestStreak={bestStreak}
        heaviestBenchKg={heaviestBenchKg}
      />

      {/* Assigned trainer */}
      {trainer ? (
        <section className={`${CARD} p-5`}>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
            My Trainer
          </p>
          <div className="mt-2 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-teal-50 text-teal-700">
              <Dumbbell className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold">{trainer.name}</p>
              <p className="truncate text-[11px] font-medium text-slate-500">
                {trainer.specialization ?? 'Strength & conditioning'}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <a
              href={`https://wa.me/91${trainer.phone.replace(/[^0-9]/g, '').slice(-10)}`}
              target="_blank"
              rel="noreferrer"
              className={`py-2.5 text-xs ${PRIMARY} ${TAP}`}
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </a>
            <a
              href={`tel:${trainer.phone}`}
              className={`border border-white/[0.08] bg-[#181B1F] py-2.5 text-xs font-semibold text-[#F5F7FA] ${TAP} inline-flex items-center justify-center gap-2 rounded-xl`}
            >
              <Phone className="h-3.5 w-3.5" /> Call
            </a>
          </div>
        </section>
      ) : (
        <section className={`${CARD} p-5 text-center`}>
          <p className="text-xs font-semibold text-slate-500">
            No trainer assigned yet. Ask the front desk to pair you with one.
          </p>
        </section>
      )}

      {/* Weight tracker */}
      <section className={`${CARD} p-5`}>
        <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
          Weight Tracker
        </p>

        <div className="mt-3 flex items-end gap-3">
          <p className="text-3xl font-extrabold tabular-nums tracking-tight text-[#F5F7FA]">
            {trend.latest !== null ? trend.latest.toFixed(1) : '—'}
            <span className="ml-1 text-base font-bold text-[#8A94A6]">kg</span>
          </p>
          {trend.delta !== null && trend.delta !== 0 && (
            <span
              className={`mb-1 inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                trend.direction === 'up'
                  ? 'border-amber-200 bg-amber-50 text-amber-700'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
              }`}
            >
              {trend.direction === 'up' ? (
                <TrendingUp className="h-3 w-3" />
              ) : (
                <TrendingDown className="h-3 w-3" />
              )}
              {trend.delta > 0 ? '+' : ''}
              {trend.delta.toFixed(1)} kg
              <span className="font-medium text-slate-500">since last</span>
            </span>
          )}
        </div>

        {/* Sparkline: a fixed polyline in a 100x36 box, drawn from the readings. */}
        {spark ? (
          <svg
            viewBox="0 0 100 36"
            preserveAspectRatio="none"
            className="mt-3 h-16 w-full"
            role="img"
            aria-label="Weight trend"
          >
            <path
              d={spark}
              fill="none"
              stroke="#0D9488"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : (
          <p className="mt-3 text-[11px] font-medium text-slate-500">
            Log your first weigh-in to start the trend.
          </p>
        )}

        <form onSubmit={submitWeight} className="mt-4 flex gap-2">
          <input
            type="number"
            inputMode="decimal"
            step="0.1"
            min="25"
            max="400"
            value={weight}
            onChange={(event) => setWeight(event.target.value)}
            placeholder="Today's weight (kg)"
            className={INPUT}
          />
          <button
            type="submit"
            disabled={saving}
            className={`shrink-0 px-4 py-2.5 text-xs ${PRIMARY} ${TAP}`}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}
          </button>
        </form>

        {data.weights.length > 0 && (
          <ul className="mt-4 space-y-1.5">
            {data.weights.slice(0, 6).map((entry) => (
              <li
                key={entry.id}
                className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
              >
                <span className="font-bold tabular-nums text-slate-800">
                  {entry.weight_kg.toFixed(1)} kg
                </span>
                <span className="font-medium text-slate-500">{timeAgo(entry.logged_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// =============================================================================
// Tab 3 — Training & Workout
// =============================================================================

/** Rest timer lengths, in seconds. Two options only: the point is to start one
 *  between sets without thinking about it. */
const REST_PRESETS = [60, 90] as const;

function TrainingTab({ data, onFlash, onSaved }: TabProps) {
  const [split, setSplit] = useState<WorkoutSplit>('Push');
  const [exercise, setExercise] = useState('');
  const [reps, setReps] = useState('');
  const [load, setLoad] = useState('');
  const [sets, setSets] = useState('1');
  const [saving, setSaving] = useState(false);

  /**
   * Rest timer, modelled as a deadline plus a clock rather than a stored
   * countdown, so no component writes "seconds remaining" back into state on
   * every tick. The displayed value is derived and drops to null once the
   * deadline passes.
   */
  const [restUntil, setRestUntil] = useState(0);
  const resting = restUntil > 0;
  const restNow = useClock(resting, 250);

  const restLeft = !resting
    ? null
    : restNow >= restUntil
      ? null
      : Math.max(1, Math.ceil((restUntil - restNow) / 1000));

  const previous = lastPerformance(data.workouts, split, exercise);
  const suggestions = SPLIT_SUGGESTIONS[split];
  const volume = splitVolume(data.workouts, split);
  const recent = data.workouts.slice(0, 8);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!data.member) return;

    const repsValue = Number(reps);
    const loadValue = load.trim() === '' ? 0 : Number(load);
    const setsValue = Number(sets) || 1;

    if (!Number.isFinite(repsValue) || repsValue < 1) {
      onFlash('Enter how many reps you did.', 'bad');
      return;
    }
    if (!Number.isFinite(loadValue) || loadValue < 0) {
      onFlash('Enter the load in kilograms, or 0 for bodyweight.', 'bad');
      return;
    }

    setSaving(true);
    const result = await logWorkout({
      memberId: data.member.id,
      split,
      exercise,
      sets: setsValue,
      reps: repsValue,
      weightUsed: loadValue,
    });
    setSaving(false);

    if (!result.ok) {
      onFlash(result.error ?? 'Could not save that set.', 'bad');
      return;
    }

    // Clear only the numbers: keeping the exercise name lets a member log three
    // back-to-back sets of the same lift without retyping it each time.
    setReps('');
    setRestUntil(Date.now() + REST_PRESETS[0] * 1000);
    onFlash('Set logged.', 'ok');
    await onSaved();
  }

  return (
    <div className="space-y-4">
      {/* Split picker */}
      <section>
        <h3 className="mb-2 text-xs font-bold text-slate-600">Today&apos;s routine</h3>
        <div className="flex flex-wrap gap-2">
          {WORKOUT_SPLITS.map((option) => {
            const active = split === option;
            return (
              <button
                key={option}
                onClick={() => setSplit(option)}
                className={`rounded-xl border px-3.5 py-2 text-xs font-bold ${TAP} ${
                  active
                    ? 'border-teal-600 bg-teal-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {option}
              </button>
            );
          })}
        </div>
      </section>

      {/* Volume headline + running rest clock */}
      <div className={`${CARD} flex items-center justify-between p-4`}>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {split} volume
          </p>
          <p className="mt-0.5 text-2xl font-extrabold tabular-nums tracking-tight text-slate-900">
            {volume.toLocaleString('en-IN')}
            <span className="ml-1 text-xs font-bold text-slate-400">kg</span>
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-slate-500">
            Sets logged in the last two weeks
          </p>
        </div>
        {restLeft !== null ? (
          <div className="text-right">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Rest</p>
            <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-amber-600">{restLeft}</p>
            <p className="text-[10px] font-medium text-slate-400">seconds</p>
          </div>
        ) : (
          <div className="text-right">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Rest timer
            </p>
            <div className="mt-1 flex gap-1.5">
              {REST_PRESETS.map((seconds) => (
                <button
                  key={seconds}
                  type="button"
                  onClick={() => setRestUntil(Date.now() + seconds * 1000)}
                  className={`rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 ${TAP}`}
                >
                  {seconds}s
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Set logger */}
      <form onSubmit={submit} className={`${CARD} space-y-3 p-5`}>
        <div>
          <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Exercise
          </label>
          <input
            value={exercise}
            onChange={(event) => setExercise(event.target.value)}
            placeholder="Bench Press"
            maxLength={80}
            className={INPUT}
          />
          {/* "Last time" is the single most useful thing on a logging screen. */}
          {previous && (
            <p className="mt-1.5 text-[11px] font-medium text-slate-500">
              Last time: {previous.weight_used > 0 ? `${previous.weight_used} kg · ` : ''}
              {previous.reps} reps · {timeAgo(previous.logged_at)}
            </p>
          )}
          {!previous && suggestions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {suggestions.slice(0, 4).map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setExercise(name)}
                  className={`rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600 ${TAP}`}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Sets
            </label>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max="20"
              value={sets}
              onChange={(event) => setSets(event.target.value)}
              className={INPUT}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Reps
            </label>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max="500"
              value={reps}
              onChange={(event) => setReps(event.target.value)}
              placeholder="8"
              className={INPUT}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Load (kg)
            </label>
            <input
              type="number"
              inputMode="decimal"
              step="0.5"
              min="0"
              max="1000"
              value={load}
              onChange={(event) => setLoad(event.target.value)}
              placeholder="60"
              className={INPUT}
            />
          </div>
        </div>

        <button type="submit" disabled={saving} className={`w-full py-3 text-sm ${PRIMARY} ${TAP}`}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          Log Set
        </button>
      </form>

      {/* Recent sets */}
      <section className={`${CARD} p-5`}>
        <div className="flex items-center gap-2">
          <Timer className="h-4 w-4 text-teal-600" />
          <h3 className="text-sm font-bold tracking-tight">Recent Sets</h3>
        </div>
        {recent.length === 0 ? (
          <p className="mt-2 text-xs font-medium text-slate-500">
            Nothing logged yet. Your first set starts the history.
          </p>
        ) : (
          <ul className="mt-3 space-y-1.5">
            {recent.map((entry) => (
              <li
                key={entry.id}
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs"
              >
                <span className="min-w-0 truncate font-semibold text-slate-800">
                  {entry.exercise_name}
                </span>
                <span className="shrink-0 font-medium tabular-nums text-slate-500">
                  {entry.sets}×{entry.reps}
                  {entry.weight_used > 0 ? ` · ${entry.weight_used} kg` : ' · bodyweight'}
                </span>
                <span className="shrink-0 text-[10px] text-slate-400">
                  {timeAgo(entry.logged_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * A product thumbnail: the uploaded photo, or the category icon.
 *
 * The fallback is not only for products with no photo. A public bucket URL can
 * still 404 — the gym deleted the file, renamed it, or the till uploaded to a
 * path that was later overwritten — and a broken image icon in a store list
 * reads as "the gym's photos are broken". Swapping to the icon on `onError`
 * degrades quietly instead.
 *
 * `key` is derived from the URL so React remounts the <img> when the photo
 * changes; without it a re-render reuses the previous (already errored) node and
 * the fallback never comes back.
 */
function ProductThumb({ item, Icon }: { item: StoreItem; Icon: typeof Package }) {
  const [failed, setFailed] = useState(false);
  const url = item.image_url ?? null;

  /**
   * Clear the error when the URL changes — via the render-time adjustment
   * pattern rather than an effect. An effect would run AFTER the render that
   * still had the stale `failed=true`, so React would paint the fallback for a
   * frame and then correct itself.
   */
  const [syncedFrom, setSyncedFrom] = useState<string | null>(url);
  if (url !== syncedFrom) {
    setSyncedFrom(url);
    setFailed(false);
  }

  if (!url || failed) {
    return (
      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
        <Icon className="h-6 w-6" />
      </div>
    );
  }

  return (
    <img
      key={url}
      src={url}
      alt={item.name}
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-14 w-14 shrink-0 rounded-2xl object-cover ring-1 ring-slate-200"
    />
  );
}

// =============================================================================
// Tab 4 — Store & Supplements
// =============================================================================

function StoreTab({ data, onFlash, onSaved }: TabProps) {
  const tenantId = data.tenant_id;
  const [items, setItems] = useState<StoreItem[]>([]);
  const [category, setCategory] = useState<string>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadItems = useCallback(async () => {
    if (!tenantId) {
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(
        `/api/store?tenant_id=${encodeURIComponent(tenantId)}&orders=0`,
        { credentials: 'same-origin', cache: 'no-store' }
      );
      const json = (await res.json()) as { ok?: boolean; products?: StoreItem[] };
      if (res.ok && json.ok && Array.isArray(json.products)) {
        setItems(json.products);
      }
    } catch {
      /* keep empty */
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadItems();
  }, [loadItems]);

  const categories = useMemo(() => {
    const seen = new Set(items.map((item) => item.category));
    return ['all', ...Array.from(seen)];
  }, [items]);

  const visible = category === 'all' ? items : items.filter((item) => item.category === category);

  async function reserve(item: StoreItem) {
    if (!data.member) return;

    setBusyId(item.id);
    const result = await reserveProduct(data.member.id, item.id, 1);
    setBusyId(null);

    if (!result.ok) {
      onFlash(result.error ?? 'Could not reserve that item.', 'bad');
      return;
    }

    onFlash(
      result.merged
        ? `${item.name}: quantity added to your existing pickup.`
        : `${item.name} reserved. Collect it at the front desk.`,
      'ok'
    );
    await onSaved();
  }

  async function cancel(id: string, name: string) {
    if (!data.member) return;

    setBusyId(id);
    const result = await cancelReservation(data.member.id, id);
    setBusyId(null);

    if (!result.ok) {
      onFlash(result.error ?? 'Could not cancel that reservation.', 'bad');
      return;
    }

    onFlash(`Reservation for ${name} cancelled.`, 'ok');
    await onSaved();
  }

  const pending = data.reservations.filter((entry) => entry.status === 'pending');
  const history = data.reservations.filter((entry) => entry.status !== 'pending');

  return (
    <div className="space-y-4">
      {/* Active pickups */}
      <section className={`${CARD} p-5`}>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold tracking-tight">My Desk Pickups</h3>
          {pending.length > 0 && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
              {pending.length} waiting
            </span>
          )}
        </div>

        {data.reservations.length === 0 ? (
          <p className="mt-2 text-xs font-medium text-slate-500">
            Nothing reserved yet. Reserve a supplement below and collect it at the counter.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {[...pending, ...history].slice(0, 6).map((entry) => {
              const meta = RESERVATION_LABEL[entry.status] ?? RESERVATION_LABEL.pending;
              return (
                <li key={entry.id} className="rounded-xl border border-white/[0.07] bg-[#181B1F] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-[#F5F7FA]">
                        {entry.product_name}
                      </p>
                      <p className="mt-0.5 text-[11px] font-medium text-[#8A94A6]">
                        Qty {entry.quantity} · reserved {timeAgo(entry.created_at)}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${meta.tone}`}
                    >
                      {meta.label}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] font-medium text-slate-500">{meta.hint}</p>
                  {entry.status === 'pending' && (
                    <button
                      onClick={() => void cancel(entry.id, entry.product_name)}
                      disabled={busyId === entry.id}
                      className={`mt-2 text-[11px] font-semibold text-rose-600 ${TAP}`}
                    >
                      {busyId === entry.id ? 'Cancelling…' : 'Cancel reservation'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Category filter */}
      <section>
        <h3 className="mb-2 text-xs font-bold text-slate-600">Shop</h3>
        <div className="flex flex-wrap gap-2">
          {categories.map((option) => {
            const active = category === option;
            const meta = CATEGORY_META[option];
            return (
              <button
                key={option}
                onClick={() => setCategory(option)}
                className={`rounded-xl border px-3 py-1.5 text-[11px] font-bold ${TAP} ${
                  active
                    ? 'border-[#F5F7FA] bg-[#F5F7FA] text-[#0A0B0D]'
                    : 'border-white/[0.08] bg-[#121417] text-[#8A94A6]'
                }`}
              >
                {option === 'all' ? 'All' : meta?.label ?? option}
              </button>
            );
          })}
        </div>
      </section>

      {/* Catalogue */}
      {loading ? (
        <p className={`${CARD} p-5 text-center text-xs font-medium text-slate-500`}>
          Loading the store…
        </p>
      ) : visible.length === 0 ? (
        <p className={`${CARD} p-5 text-center text-xs font-medium text-slate-500`}>
          No products in this category yet.
        </p>
      ) : (
        <ul className="space-y-3">
          {visible.map((item) => {
            const meta = CATEGORY_META[item.category];
            const Icon = meta?.icon ?? Package;
            const soldOut = item.stock_quantity <= 0;
            const low = !soldOut && item.stock_quantity <= 5;

            return (
              <li key={item.id} className={`${CARD} flex items-center gap-3 p-4`}>
                <ProductThumb item={item} Icon={Icon} />

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-[#F5F7FA]">{item.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-[#10B981]/15 px-2 py-0.5 text-xs font-bold tabular-nums text-[#10B981]">
                      ₹{Number(item.selling_price).toLocaleString('en-IN')}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        soldOut
                          ? 'border-slate-200 bg-slate-100 text-slate-500'
                          : low
                            ? 'border-amber-200 bg-amber-50 text-amber-700'
                            : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {soldOut
                        ? 'Out of Stock'
                        : low
                          ? `Only ${item.stock_quantity} left`
                          : 'In Stock'}
                    </span>
                  </div>
                </div>

                <button
                  onClick={() => void reserve(item)}
                  disabled={soldOut || busyId === item.id}
                  className={`shrink-0 px-3 py-2 text-[11px] ${PRIMARY} ${TAP}`}
                >
                  {busyId === item.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  Reserve
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="px-1 text-center text-[11px] font-medium text-slate-400">
        Reservations are held at the front desk. Payment happens when you collect.
      </p>
    </div>
  );
}












