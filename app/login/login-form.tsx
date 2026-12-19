'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  Download,
  Eye,
  EyeOff,
  Loader2,
  UserRound,
} from 'lucide-react';
import { writeSession, type GymSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { isLoggedOutLanding } from '@/lib/logout';

/**
 * Minimal architectural V-wing mark aligned with the Vyroniq brand asset
 * (`assets/icon.png`, mirrored at `public/vyroniq-logo.png`). Designed without
 * glow or box wrappers for crisp legibility on dark obsidian surfaces.
 */
function VyroniqMark({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 52"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M5 6h11.5L32 34.5 41.2 21.8l5.1 3.7L36.2 44.5c-1.1 1.6-2.5 2.5-4.2 2.5-1.7 0-3.1-.9-4.1-2.5L5 6Z"
        fill="#F4F4F5"
      />
      <path
        d="M36.5 23.2 47.4 6H60L42.3 28.4l-5.8-5.2Z"
        fill="#0EA5E9"
      />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function hasOAuthArtifacts(): boolean {
  const url = new URL(window.location.href);
  return (
    url.searchParams.has('code') ||
    url.searchParams.has('error') ||
    url.searchParams.get('error_description') !== null ||
    url.hash.includes('access_token') ||
    url.hash.includes('error')
  );
}

interface PortalPair {
  owner: GymSession;
  member: GymSession;
}

export function LoginForm() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [pin, setPin] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loggedOut = isLoggedOutLanding();

  const [portalChoice, setPortalChoice] = useState<PortalPair | null>(null);
  const [portalToken, setPortalToken] = useState<string | null>(null);

  const isDualRole = portalChoice !== null;

  const completingRef = useRef(false);

  function finish(session: GymSession) {
    writeSession(session);

    if (session.role === 'super_admin') {
      router.push('/super-admin');
    } else if (session.role === 'owner') {
      router.push('/admin');
    } else if (session.role === 'member') {
      router.push('/member/dashboard');
    } else {
      router.push('/scan');
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setErrorMsg('');

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ identifier, password: pin }),
      });

      const result = (await response.json()) as {
        ok?: boolean;
        reason?: string;
        session?: GymSession;
        portals?: PortalPair;
        portal_token?: string;
        requires_password_change?: boolean;
      };

      if (!result.ok) {
        setErrorMsg(result.reason || 'Sign-in failed. Please check your details.');
        setLoading(false);
        return;
      }

      if (result.portals) {
        setPortalChoice(result.portals);
        setPortalToken(result.portal_token ?? null);
        setLoading(false);
        return;
      }

      if (!result.session) {
        setErrorMsg('Sign-in failed: the server returned no account.');
        setLoading(false);
        return;
      }

      if (result.requires_password_change) {
        writeSession(result.session);
        router.push('/setup-password');
        return;
      }

      finish(result.session);
    } catch {
      setErrorMsg('Could not reach the server. Please try again.');
      setLoading(false);
    }
  }

  async function choosePortal(session: GymSession, choice: 'owner' | 'member') {
    if (portalToken) {
      try {
        const res = await fetch('/api/auth/select-portal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ portal_token: portalToken, choice }),
        });
        if (!res.ok) {
          setErrorMsg('Portal selection expired. Please sign in again.');
          setPortalChoice(null);
          setPortalToken(null);
          return;
        }
      } catch {
        setErrorMsg('Could not reach the server.');
        return;
      }
    }
    setPortalChoice(null);
    setPortalToken(null);
    finish(session);
  }

  async function completeGoogleLogin(accessToken: string) {
    if (completingRef.current) return;
    completingRef.current = true;
    setGoogleBusy(true);
    setErrorMsg('');

    try {
      const response = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ access_token: accessToken }),
      });

      const result = (await response.json()) as {
        ok?: boolean;
        session?: GymSession;
        reason?: string;
        error?: string;
      };

      if (!result.ok || !result.session) {
        setErrorMsg(result.reason || result.error || 'Google sign-in could not be completed.');
        try {
          await supabase.auth.signOut();
        } catch {
          /* best effort cleanup */
        }
        return;
      }

      finish(result.session);
    } catch {
      setErrorMsg('Google sign-in failed: could not reach the server.');
      try {
        await supabase.auth.signOut();
      } catch {
        /* best effort cleanup */
      }
    } finally {
      setGoogleBusy(false);
      completingRef.current = false;
    }
  }

  async function signInWithGoogle() {
    setErrorMsg('');
    setGoogleBusy(true);

    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/login`,
          queryParams: { access_type: 'offline', prompt: 'consent' },
        },
      });

      if (error) {
        setErrorMsg(`Google sign-in unavailable: ${error.message}`);
        setGoogleBusy(false);
      }
    } catch {
      setErrorMsg('Google sign-in unavailable: could not initialize OAuth.');
      setGoogleBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;

    if (isLoggedOutLanding()) {
      void supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      return;
    }

    if (hasOAuthArtifacts()) {
      try {
        void supabase.auth.getSession().then(({ data }: { data: { session: { access_token: string } | null } }) => {
          if (!cancelled && data.session) void completeGoogleLogin(data.session.access_token);
        });
      } catch {
        /* getSession failed — safe to ignore, the form is still usable */
      }
    }

    const { data: subscription } = supabase.auth.onAuthStateChange((event: any, session: any) => {
      if (cancelled) return;
      if (event === 'TOKEN_REFRESHED') return;
      if (session) void completeGoogleLogin(session.access_token);
    });

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
    };
  }, []);

  return (
    <main className="min-h-screen bg-[#0B0D0E] text-[#F4F4F5] antialiased flex flex-col lg:grid lg:grid-cols-12">
      {/* Desktop quiet brand column */}
      <aside className="hidden lg:flex lg:col-span-6 flex-col justify-between p-12 xl:p-16 border-r border-white/[0.06]">
        <div className="flex items-center gap-2.5">
          <VyroniqMark className="h-6 w-7" />
          <span className="text-[15px] font-semibold tracking-[0.06em] text-[#F4F4F5]">
            VYRONIQ
          </span>
        </div>

        <div className="max-w-md space-y-4">
          <h2 className="text-[32px] leading-[1.15] font-semibold tracking-[-0.03em] text-[#F4F4F5]">
            The operating system for modern gyms.
          </h2>
          <p className="text-[15px] leading-relaxed text-[#8A8F98]">
            Memberships, gate access, attendance, billing, and member communication in one calm, reliable workspace.
          </p>
        </div>

        <div className="flex items-center justify-between text-[12px] text-[#5E636A]">
          <span>© 2026 Vyroniq</span>
          <a
            href="/downloads/vyroniq-gym.apk"
            download
            className="inline-flex items-center gap-1.5 text-[#8A8F98] hover:text-[#F4F4F5] transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Download Android App
          </a>
        </div>
      </aside>

      {/* Sign-in column */}
      <section className="flex-1 lg:col-span-6 flex flex-col items-center justify-center px-6 py-12">
        <div className="w-full max-w-[360px] transition-all duration-300 ease-out">
          {/* Mobile brand mark */}
          <div className="mb-8 flex items-center justify-center gap-2.5 lg:hidden">
            <VyroniqMark className="h-6 w-7" />
            <span className="text-[15px] font-semibold tracking-[0.06em] text-[#F4F4F5]">
              VYRONIQ
            </span>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#111315] p-7">
            <header className="mb-6">
              <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#F4F4F5]">
                {isDualRole ? 'Choose workspace' : 'Sign in to Vyroniq'}
              </h1>
              <p className="mt-1.5 text-[13px] text-[#8A8F98]">
                {isDualRole
                  ? 'Select which portal you want to open.'
                  : 'Enter your account details to continue.'}
              </p>
            </header>

            {!isDualRole && loggedOut && (
              <p className="mb-4 rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[12px] text-[#9CA3AF]">
                You have been signed out of this device.
              </p>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-rose-500/25 bg-rose-500/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-rose-300"
              >
                {errorMsg}
              </div>
            )}

            {isDualRole && portalChoice ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => void choosePortal(portalChoice.owner, 'owner')}
                  className="w-full flex items-center gap-3 rounded-lg border border-[#23272A] bg-[#0D0F10] px-3.5 py-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.03] active:scale-[0.995]"
                >
                  <Building2 className="h-4 w-4 shrink-0 text-[#A1A1AA]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-[#F4F4F5]">
                      Owner console
                    </span>
                    <span className="block text-[12px] text-[#8A8F98]">
                      Roster, access control, store &amp; billing
                    </span>
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[#5E636A]" />
                </button>

                <button
                  type="button"
                  onClick={() => void choosePortal(portalChoice.member, 'member')}
                  className="w-full flex items-center gap-3 rounded-lg border border-[#23272A] bg-[#0D0F10] px-3.5 py-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.03] active:scale-[0.995]"
                >
                  <UserRound className="h-4 w-4 shrink-0 text-[#A1A1AA]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-[#F4F4F5]">
                      Member app
                    </span>
                    <span className="block text-[12px] text-[#8A8F98]">
                      Pass, workouts, streaks &amp; store
                    </span>
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[#5E636A]" />
                </button>

                <button
                  type="button"
                  onClick={() => setPortalChoice(null)}
                  className="w-full pt-2 text-[12px] text-[#8A8F98] hover:text-[#F4F4F5] transition-colors"
                >
                  Use a different account
                </button>
              </div>
            ) : (
              <>
                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label
                      htmlFor="login-identifier"
                      className="mb-1.5 block text-[12px] font-medium text-[#A1A1AA]"
                    >
                      Phone, handle, or email
                    </label>
                    <input
                      id="login-identifier"
                      required
                      autoFocus
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="9876543210 or name@gym.com"
                      className="h-11 w-full rounded-lg border border-[#23272A] bg-[#0D0F10] px-3.5 text-[14px] text-[#F4F4F5] placeholder:text-[#52525B] transition-colors focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/10"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="login-secret"
                        className="text-[12px] font-medium text-[#A1A1AA]"
                      >
                        Password
                      </label>
                      <Link
                        href="/forgot-password"
                        className="text-[12px] text-[#8A8F98] hover:text-[#F4F4F5] transition-colors"
                      >
                        Forgot password?
                      </Link>
                    </div>
                    <div className="relative">
                      <input
                        id="login-secret"
                        type={showSecret ? 'text' : 'password'}
                        maxLength={72}
                        required
                        autoComplete="current-password"
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                        placeholder="Enter password"
                        className="h-11 w-full rounded-lg border border-[#23272A] bg-[#0D0F10] pl-3.5 pr-11 text-[14px] text-[#F4F4F5] placeholder:text-[#52525B] transition-colors focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((shown) => !shown)}
                        aria-label={showSecret ? 'Hide password' : 'Show password'}
                        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-9 w-9 items-center justify-center rounded-md text-[#71717A] transition-colors hover:text-[#E4E4E7] focus:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
                      >
                        {showSecret ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || googleBusy}
                    className="h-11 w-full rounded-lg bg-[#F4F4F5] text-[13px] font-semibold text-[#09090B] transition-all hover:bg-white active:scale-[0.995] disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Signing in…
                      </>
                    ) : (
                      'Continue'
                    )}
                  </button>
                </form>

                <div className="my-5 flex items-center gap-3 text-[11px] text-[#5E636A]">
                  <span className="h-px flex-1 bg-white/[0.07]" />
                  <span>or</span>
                  <span className="h-px flex-1 bg-white/[0.07]" />
                </div>

                <button
                  type="button"
                  onClick={() => void signInWithGoogle()}
                  disabled={loading || googleBusy}
                  className="h-11 w-full rounded-lg border border-[#23272A] bg-[#0D0F10] text-[13px] font-medium text-[#E4E4E7] transition-colors hover:border-white/20 hover:bg-white/[0.03] active:scale-[0.995] disabled:opacity-50 inline-flex items-center justify-center gap-2.5"
                >
                  <GoogleIcon />
                  {googleBusy ? 'Opening Google…' : 'Continue with Google'}
                </button>
              </>
            )}
          </div>

          {/* Quiet secondary links below the card */}
          <div className="mt-5 flex items-center justify-between px-1 text-[12px] text-[#71717A]">
            <Link
              href="/member"
              className="hover:text-[#F4F4F5] transition-colors"
            >
              Open Direct Pass →
            </Link>
            <a
              href="/downloads/vyroniq-gym.apk"
              download
              className="inline-flex items-center gap-1 hover:text-[#F4F4F5] transition-colors lg:hidden"
            >
              <Download className="h-3.5 w-3.5" />
              Android App
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
