import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupRequestResponse, SetupStatusResponse } from '../../src/shared/auth-api.ts';
import { AuthClientError, formatAuthError, pollSetupStatus, requestSetupCode } from '../../src/web/auth.ts';
import { createSetupFlow, type SetupFlowState } from '../../src/web/lib/setup-flow.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reverse-pairing web auth client', () => {
  it('requestSetupCode and pollSetupStatus POST JSON to /auth/setup/*', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'AB23-CD45', expiresAt: 10_000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ state: 'pending', expiresAt: 10_000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const req = await requestSetupCode();
    expect(req).toEqual({ code: 'AB23-CD45', expiresAt: 10_000 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/auth/setup/request',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    );

    const st = await pollSetupStatus();
    expect(st).toEqual({ state: 'pending', expiresAt: 10_000 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/auth/setup/status',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    );
  });

  it('maps setup_not_approved to a French error message', () => {
    const err = new AuthClientError('setup_not_approved', 'Code not approved or expired.');
    expect(formatAuthError(err)).toBe('Code not approved or expired.');
  });

  it('maps 429 capacity_reached to its own message, distinct from rate_limited', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'capacity_reached' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'rate_limited' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
    );

    await expect(requestSetupCode()).rejects.toMatchObject({
      code: 'capacity_reached',
      message: 'Too many pending requests. Try again in a few minutes.',
    });
    await expect(requestSetupCode()).rejects.toMatchObject({
      code: 'rate_limited',
      message: 'Too many attempts. Please wait a few minutes.',
    });
  });
});

describe('SetupView reverse-pairing flow', () => {
  it('requests code -> waits -> polls pending then approved -> confirms passkey -> calls onSuccess', async () => {
    vi.useFakeTimers();
    const states: SetupFlowState[] = [];
    const onSuccess = vi.fn();

    const requestCode = vi.fn<() => Promise<SetupRequestResponse>>().mockResolvedValue({
      code: 'K7M2-P9Q4',
      expiresAt: 600_000,
    });
    const pollStatus = vi
      .fn<() => Promise<SetupStatusResponse>>()
      .mockResolvedValueOnce({ state: 'pending', expiresAt: 600_000 })
      .mockResolvedValueOnce({ state: 'approved', expiresAt: 900_000 });
    const register = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    const flow = createSetupFlow({
      requestCode,
      pollStatus,
      register,
      onState: (s) => states.push(s),
      onSuccess,
      pollIntervalMs: 2000,
    });

    await flow.start();
    expect(states.at(-1)).toEqual({ phase: 'waiting', code: 'K7M2-P9Q4', expiresAt: 600_000 });

    // First poll: still pending
    await vi.advanceTimersByTimeAsync(2000);
    expect(pollStatus).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({ phase: 'waiting', code: 'K7M2-P9Q4', expiresAt: 600_000 });

    // Second poll: approved -> polling stops
    await vi.advanceTimersByTimeAsync(2000);
    expect(pollStatus).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toEqual({
      phase: 'approved',
      code: 'K7M2-P9Q4',
      expiresAt: 900_000,
      busy: false,
      error: null,
    });

    // No further polling after approval
    await vi.advanceTimersByTimeAsync(6000);
    expect(pollStatus).toHaveBeenCalledTimes(2);

    // Owner clicks Face ID button
    await flow.confirmPasskey();
    expect(register).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);

    flow.dispose();
  });

  it('transitions to expired when poll returns expired and allows requesting a new code', async () => {
    vi.useFakeTimers();
    const states: SetupFlowState[] = [];

    const requestCode = vi
      .fn<() => Promise<SetupRequestResponse>>()
      .mockResolvedValueOnce({ code: 'AAAA-2222', expiresAt: 600_000 })
      .mockResolvedValueOnce({ code: 'BBBB-3333', expiresAt: 1_200_000 });
    const pollStatus = vi.fn<() => Promise<SetupStatusResponse>>().mockResolvedValueOnce({ state: 'expired' });
    const register = vi.fn<() => Promise<void>>();

    const flow = createSetupFlow({
      requestCode,
      pollStatus,
      register,
      onState: (s) => states.push(s),
      onSuccess: vi.fn(),
      pollIntervalMs: 2000,
    });

    await flow.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(states.at(-1)).toEqual({ phase: 'expired' });

    // "Nouveau code" restarts cleanly
    await flow.start();
    expect(states.at(-1)).toEqual({ phase: 'waiting', code: 'BBBB-3333', expiresAt: 1_200_000 });

    flow.dispose();
  });

  it('keeps approved state on Face ID cancellation so owner can retry, and switches to expired if approval lapsed', async () => {
    vi.useFakeTimers();
    const states: SetupFlowState[] = [];
    const onSuccess = vi.fn();

    const cancelErr = new Error('cancelled');
    cancelErr.name = 'NotAllowedError';

    const register = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(cancelErr)
      .mockRejectedValueOnce(new AuthClientError('setup_not_approved', 'Code not approved or expired.'));

    const flow = createSetupFlow({
      requestCode: vi.fn().mockResolvedValue({ code: 'CCCC-4444', expiresAt: 600_000 }),
      pollStatus: vi.fn().mockResolvedValue({ state: 'approved', expiresAt: 900_000 }),
      register,
      onState: (s) => states.push(s),
      onSuccess,
      pollIntervalMs: 2000,
    });

    await flow.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(states.at(-1)?.phase).toBe('approved');

    // User cancels Face ID -> stays approved with French error, can retry
    await flow.confirmPasskey();
    expect(states.at(-1)).toEqual({
      phase: 'approved',
      code: 'CCCC-4444',
      expiresAt: 900_000,
      busy: false,
      error: 'Operation cancelled.',
    });
    expect(onSuccess).not.toHaveBeenCalled();

    // Retry after approval expired on server -> transitions to expired
    await flow.confirmPasskey();
    expect(states.at(-1)).toEqual({ phase: 'expired' });

    flow.dispose();
  });

  it('stops polling and ignores late callbacks after dispose()', async () => {
    vi.useFakeTimers();
    const states: SetupFlowState[] = [];
    const pollStatus = vi
      .fn<() => Promise<SetupStatusResponse>>()
      .mockResolvedValue({ state: 'pending', expiresAt: 10 });

    const flow = createSetupFlow({
      requestCode: vi.fn().mockResolvedValue({ code: 'DDDD-5555', expiresAt: 600_000 }),
      pollStatus,
      register: vi.fn(),
      onState: (s) => states.push(s),
      onSuccess: vi.fn(),
      pollIntervalMs: 2000,
    });

    await flow.start();
    const countBeforeDispose = states.length;
    flow.dispose();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(pollStatus).not.toHaveBeenCalled();
    expect(states.length).toBe(countBeforeDispose);
  });
});
