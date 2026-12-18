/**
 * Server-only environment variable validation (Phase 0A).
 *
 * Fails closed: throws immediately when any required secret is missing or empty.
 * Never import this file in Client Components (`'use client'`).
 */

if (typeof window !== 'undefined') {
  throw new Error('lib/env.ts must only be imported on the server.');
}

export const REQUIRED_SERVER_ENV_KEYS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'AUTH_SECRET',
  'CASHFREE_SECRET_KEY',
  'SUPER_ADMIN_PASSWORD',
] as const;

export type RequiredServerEnvKey = (typeof REQUIRED_SERVER_ENV_KEYS)[number];

export class MissingEnvError extends Error {
  readonly envKey: string;

  constructor(key: string) {
    super(`Missing required server environment variable: ${key}`);
    this.name = 'MissingEnvError';
    this.envKey = key;
  }
}

/**
 * Reads a required server environment variable and throws `MissingEnvError`
 * immediately if it is undefined or blank.
 */
export function requireEnv(key: RequiredServerEnvKey | 'NEXT_PUBLIC_SUPABASE_URL' | 'NEXT_PUBLIC_SUPABASE_ANON_KEY' | 'CASHFREE_APP_ID'): string {
  const raw = process.env[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    throw new MissingEnvError(key);
  }
  return value;
}

export interface ServerEnv {
  SUPABASE_SERVICE_ROLE_KEY: string;
  AUTH_SECRET: string;
  CASHFREE_SECRET_KEY: string;
  SUPER_ADMIN_PASSWORD: string;
}

/**
 * Validates and returns all critical server secrets. Throws immediately on the
 * first missing variable so callers fail closed.
 */
export function getServerEnv(): ServerEnv {
  const missing = REQUIRED_SERVER_ENV_KEYS.filter((key) => {
    const raw = process.env[key];
    return typeof raw !== 'string' || raw.trim() === '';
  });

  if (missing.length > 0) {
    throw new MissingEnvError(missing.join(', '));
  }

  return {
    SUPABASE_SERVICE_ROLE_KEY: requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
    AUTH_SECRET: requireEnv('AUTH_SECRET'),
    CASHFREE_SECRET_KEY: requireEnv('CASHFREE_SECRET_KEY'),
    SUPER_ADMIN_PASSWORD: requireEnv('SUPER_ADMIN_PASSWORD'),
  };
}
