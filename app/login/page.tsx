import { Suspense } from 'react';
import { LoginForm } from './login-form';

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#0B0D0E] flex items-center justify-center text-[13px] text-[#8A8F98]">
          Loading…
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
