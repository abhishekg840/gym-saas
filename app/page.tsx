import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth-session';

export const dynamic = 'force-dynamic';

/**
 * Root entry — routes authenticated users to their role portal and
 * unauthenticated visitors directly to /login.
 */
export default async function RootEntryPage() {
  const session = await getServerSession();

  if (!session) {
    redirect('/login');
  }

  if (session.role === 'super_admin') {
    redirect('/super-admin');
  }
  if (session.role === 'owner') {
    redirect('/admin');
  }
  if (session.role === 'member') {
    redirect('/member/dashboard');
  }
  if (session.role === 'receptionist') {
    redirect('/scan');
  }

  redirect('/login');
}
