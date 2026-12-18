import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { authorizeTenant } from '@/lib/auth-session';

/**
 * /api/hardware/enrollment — the owner's "Tap on Terminal" flow (Phase 12).
 *
 *   GET  ?tenant_id=&device_id=   -> { ok, devices[] }   (enrollment state only)
 *   POST { tenant_id, device_id?, seconds?, purpose? } -> { ok, device }
 *
 * `purpose: "card"` is the RFID link modal's "Tap on Terminal": with no
 * device_id it arms a NON-biometric terminal (the card reader), never the
 * fingerprint unit — see the pick inside POST.
 *
 * hardware_devices is revoked from anon/authenticated (Phase 2): it holds
 * `api_key`, and the anon key ships inside every build, so the browser cannot
 * read this table. Everything goes through SECURITY DEFINER RPCs which return
 * only non-secret enrollment fields. `device_id` is optional on POST: when
 * omitted, the terminal most plausibly at the front desk is armed. For
 * `purpose: "card"` the pick is restricted to readers whose device_type is not
 * biometric_fingerprint.
 */

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const deviceId = url.searchParams.get('device_id');

  const { data, error } = await supabaseAdmin.rpc('fn_hardware_enrollment_state', {
    p_tenant_id: tenantId,
    p_device_id: isUuid(deviceId) ? deviceId : null,
  });

  if (error) {
    return databaseError(
      error,
      'Could not read terminal enrollment state. Is migration 0012 applied?'
    );
  }

  return NextResponse.json({ ok: true, devices: (data ?? []) as unknown[] });
}

export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const auth = await authorizeTenant(request, [body.tenant_id, body.tenantId]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const seconds = Number(body.seconds ?? 60);
  const window = Number.isFinite(seconds) ? Math.min(Math.max(seconds, 15), 300) : 60;

  // "card" = the RFID link modal's "Tap on Terminal". It must arm the card
  // reader, never the fingerprint unit — the pick below enforces it.
  const purpose = body.purpose === 'card' ? 'card' : null;

  let deviceId = isUuid(body.device_id) ? body.device_id : null;

  // No device chosen: arm the terminal that is most plausibly at the front desk.
  // "Online" is the 60-second heartbeat rule fn_hardware_list already uses, so
  // this picks the same device the owner's Hardware tab shows as live.
  if (!deviceId) {
    const { data: candidates, error: listError } = await supabaseAdmin.rpc(
      'fn_hardware_enrollment_state',
      { p_tenant_id: tenantId, p_device_id: null }
    );

    if (listError) {
      return databaseError(
        listError,
        'Could not list terminals. Is migration 0012 applied?'
      );
    }

    const devices = (candidates ?? []) as Array<{
      id: string;
      status?: string;
      enrollment_mode?: boolean;
      device_type?: string;
    }>;

    // CARD PURPOSE: a tap arrives on whichever terminal holds the key the
    // ESP32 was flashed with, and fn_hardware_capture_enrollment only writes
    // last_scanned_uid when the TAPPED device's own row is armed. The old pick
    // was name order — "Finger Print" sorts before "RFID" — so it armed the
    // R307, the RC522's tap hit an unarmed row, captured=false, nothing was
    // stored, and the modal timed out every time. So: exclude the biometric
    // unit outright, and rank a dedicated rfid_scanner above any other reader
    // type. A gym with ONLY a fingerprint unit gets an honest 404 instead of
    // a silent 60-second wait.
    let pool = devices;
    if (purpose === 'card') {
      const readers = devices.filter((d) => d.device_type !== 'biometric_fingerprint');
      pool = [
        ...readers.filter((d) => d.device_type === 'rfid_scanner'),
        ...readers.filter((d) => d.device_type !== 'rfid_scanner'),
      ];
    }

    const online = pool.filter((d) => d.status === 'online' && !d.enrollment_mode);
    const fallback = pool.filter((d) => !d.enrollment_mode);
    // For a card tap an already-armed reader also counts (a second click
    // refreshes its window instead of failing); other purposes keep the
    // original armed-excluded behaviour.
    const armed = purpose === 'card' ? pool.filter((d) => d.enrollment_mode) : [];

    // An online terminal wins, so a second click is a no-op rather than
    // re-arming a different reader and splitting the owner's attention.
    const chosen = online[0] ?? fallback[0] ?? armed[0];
    if (!chosen) {
      return badRequest(
        purpose === 'card'
          ? 'No card reader terminal is available. Register a reader whose device type is not biometric_fingerprint on the Hardware tab first.'
          : 'No terminal is available to enroll. Register a reader on the Hardware tab first.',
        404
      );
    }
    deviceId = chosen.id;
  }

  const { data, error } = await supabaseAdmin.rpc('fn_hardware_begin_enrollment', {
    p_tenant_id: tenantId,
    p_device_id: deviceId,
    p_seconds: window,
  });

  if (error) {
    return databaseError(error, 'Could not arm that terminal for enrollment.');
  }

  return NextResponse.json({ ok: true, device: data });
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;

  const deviceId = url.searchParams.get('device_id');
  if (!isUuid(deviceId)) return badRequest('device_id must be a valid UUID.');

  const { error } = await supabaseAdmin.rpc('fn_hardware_clear_enrollment_capture', {
    p_tenant_id: auth.tenantId,
    p_device_id: deviceId,
  });

  if (error) {
    return databaseError(error, 'Could not clear enrollment capture.');
  }

  return NextResponse.json({ ok: true });
}