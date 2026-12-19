'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { ArrowLeft, ArrowRight, Lock, Mail, Phone, UserRound } from 'lucide-react';
import Link from 'next/link';

const INPUT =
  'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15';

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [sentTo, setSentTo] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    const value = identifier.trim();
    const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

    if (looksLikeEmail) {
      // Supabase Auth email-based reset — works for owners/staff who signed up
      // via Google (Supabase Auth) or any email-linked auth identity.
      const { error } = await supabase.auth.resetPasswordForEmail(value, {
        redirectTo: `${window.location.origin}/setup-password`,
      });

      if (error) {
        setError(error.message ?? 'Could not send the reset email.');
        setBusy(false);
        return;
      }

      setSent(true);
      setSentTo(value);
      setBusy(false);
      return;
    }

    // Gym number / @handle — these live in Postgres, not Supabase Auth, so the
    // desk must issue a temporary password. Point them at the right flow.
    setError(
      'Use the email address on your gym account. If you signed in with your gym number instead, ask the front desk to issue a temporary password.'
    );
    setBusy(false);
  }

  if (sent) {
    return (
      <main className="min-h-screen bg-[#060908] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl backdrop-blur-xl">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#00FF66]/15 border border-[#00FF66]/30 text-[#00FF66] mx-auto mb-4">
            <Mail className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold text-white">Reset link sent</h1>
          <p className="mt-2 text-sm text-slate-300">
            We sent a password-reset link to <strong>{sentTo}</strong>. Open it from the same device/browser you signed in with, then choose a new password.
          </p>
          <p className="mt-4 text-[11px] text-slate-400">
            Didn&apos;t receive it? Check your spam folder, or ask your gym front desk to issue a temporary password.
          </p>
          <button
            type="button"
            onClick={() => router.replace('/login')}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#00FF66] px-5 py-2.5 text-sm font-bold text-black transition hover:bg-[#1aff77]"
          >
            Back to sign in <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#060908] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl backdrop-blur-xl">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#00FF66]/15 border border-[#00FF66]/30 text-[#00FF66] mx-auto mb-4">
          <Lock className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-bold text-white">Forgot your password?</h1>
        <p className="mt-2 text-sm text-slate-400">
          Enter the email address on your gym account to receive a reset link.
        </p>

        <form onSubmit={submit} className="mt-6 space-y-3">
          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 focus-within:border-[#00FF66]/70 focus-within:ring-2 focus-within:ring-[#00FF66]/15">
            <UserRound className="h-4 w-4 text-slate-500 shrink-0" />
            <input
              id="forgot-email"
              type="email"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="name@email.com"
              autoComplete="email"
              className="w-full bg-transparent border-none outline-none text-sm text-white placeholder:text-slate-600"
            />
          </div>

          {error && (
            <p role="alert" className="mt-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 bg-[#00FF66] hover:bg-[#1aff77] text-black font-bold text-sm rounded-xl transition disabled:opacity-50"
          >
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </form>

        <div className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left">
          <p className="flex items-center gap-2 text-xs font-semibold text-white">
            <Phone className="h-3.5 w-3.5 text-[#00FF66]" />
            Sign in with Mobile Number?
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            Phone-only member accounts don&apos;t use email links. Ask your gym front desk to click <strong className="text-slate-200">Reset Password</strong> on your profile — they will share a one-time temporary password on WhatsApp.
          </p>
        </div>

        <Link
          href="/login"
          className="mt-5 inline-flex items-center gap-1.5 text-xs font-mono text-slate-400 hover:text-[#00FF66] transition"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to sign in
        </Link>
      </div>
    </main>
  );
}
