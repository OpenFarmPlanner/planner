import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPECTED_DURATION_SECONDS,
  INITIAL_DEPLOY_STATE,
  applyDeployPayload,
  countdownMinutes,
  derivePhase,
  isDeployAnnouncementPayload,
  markCountdownOver,
  secondsUntil,
} from '../deployAnnouncementModel';

const announced = (
  remaining: number,
  version = '1.2.3',
  extra: {
    maintenance_locked?: boolean;
    expected_duration_seconds?: number;
    update_remaining_seconds?: number | null;
  } = {},
) => ({
  announcement: { remaining_seconds: remaining },
  version,
  ...extra,
});
const none = (
  version = '1.2.3',
  extra: {
    maintenance_locked?: boolean;
    expected_duration_seconds?: number;
    update_remaining_seconds?: number | null;
  } = {},
) => ({ announcement: null, version, ...extra });

describe('countdown arithmetic', () => {
  it('names whole minutes rounded up, so the last minute reads 1', () => {
    expect([300, 299, 241, 240, 61, 60, 59, 1, 0].map(countdownMinutes))
      .toEqual([5, 5, 5, 4, 2, 1, 1, 1, 1]);
  });

  it('counts down on the monotonic clock and never goes negative', () => {
    expect(secondsUntil(10_500, 10_000)).toBe(1);
    expect(secondsUntil(10_000, 12_000)).toBe(0);
  });
});

describe('applyDeployPayload', () => {
  it('derives the deadline and expected duration from the server', () => {
    const state = applyDeployPayload(
      INITIAL_DEPLOY_STATE,
      announced(180, '1.2.3', { expected_duration_seconds: 300, maintenance_locked: false }),
      5_000,
      '1.2.3',
    );
    expect(state.deadline).toBe(185_000);
    expect(state.expectedDurationMs).toBe(300_000);
    expect(derivePhase(state)).toBe('countdown');
  });

  it('withdrawing the announcement ends the countdown when unlocked', () => {
    const counting = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(180), 0, '1.2.3');
    const withdrawn = applyDeployPayload(counting, none(), 1_000, '1.2.3');
    expect(derivePhase(withdrawn)).toBe('idle');
    expect(withdrawn.updateAvailable).toBe(false);
  });

  it('is updating once the server reports no time left', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0), 0, '1.2.3');
    expect(derivePhase(state)).toBe('updating');
    expect(state.updateDeadline).toBe(DEFAULT_EXPECTED_DURATION_SECONDS * 1000);
  });

  it('stays updating while locked even when the server already runs another build', () => {
    const locked = applyDeployPayload(
      INITIAL_DEPLOY_STATE,
      announced(0, '1.3.0', {
        maintenance_locked: true,
        expected_duration_seconds: 240,
        update_remaining_seconds: 90,
      }),
      10_000,
      '1.2.3',
    );
    expect(derivePhase(locked)).toBe('updating');
    expect(locked.updateAvailable).toBe(false);
    expect(locked.updateDeadline).toBe(100_000);

    const unlocked = applyDeployPayload(
      locked,
      none('1.3.0', { maintenance_locked: false, expected_duration_seconds: 240, update_remaining_seconds: null }),
      20_000,
      '1.2.3',
    );
    expect(derivePhase(unlocked)).toBe('updated');
    expect(unlocked.updateAvailable).toBe(true);
  });

  it('shows updating for a lock without any announcement', () => {
    const locked = applyDeployPayload(
      INITIAL_DEPLOY_STATE,
      none('1.2.3', {
        maintenance_locked: true,
        expected_duration_seconds: 240,
        update_remaining_seconds: 150,
      }),
      5_000,
      '1.2.3',
    );
    expect(derivePhase(locked)).toBe('updating');
    expect(locked.updateDeadline).toBe(155_000);
  });

  it('stays updating when a lock outlasts the announcement', () => {
    const locked = applyDeployPayload(
      INITIAL_DEPLOY_STATE,
      none('1.3.0', {
        maintenance_locked: true,
        expected_duration_seconds: 240,
        update_remaining_seconds: 0,
      }),
      5_000,
      '1.2.3',
    );
    expect(derivePhase(locked)).toBe('updating');
    expect(locked.updateDeadline).toBe(5_000);
  });

  it('treats an older backend payload without lock fields as unlocked', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0, '1.3.0'), 0, '1.2.3');
    expect(state.maintenanceLocked).toBe(false);
    expect(derivePhase(state)).toBe('updated');
    expect(state.expectedDurationMs).toBe(DEFAULT_EXPECTED_DURATION_SECONDS * 1000);
  });

  it('stays updated afterwards, also when the announcement is withdrawn', () => {
    const updated = applyDeployPayload(INITIAL_DEPLOY_STATE, none('1.3.0'), 0, '1.2.3');
    const later = applyDeployPayload(updated, none('1.3.0'), 1_000, '1.2.3');
    expect(derivePhase(later)).toBe('updated');
  });

  it('does not call an unchanged version an update', () => {
    const counting = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0), 0, '1.2.3');
    const finished = applyDeployPayload(counting, none('1.2.3'), 10_000, '1.2.3');
    expect(derivePhase(finished)).toBe('idle');
  });

  it('a build that does not know its version treats the end of the lock period as the update', () => {
    const running = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0), 0, 'unknown');
    const finished = applyDeployPayload(running, none('1.3.0'), 10_000, 'unknown');
    expect(derivePhase(finished)).toBe('updated');
  });

  it('a build that does not know its version ignores a withdrawal during the countdown', () => {
    const counting = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(200), 0, 'unknown');
    const withdrawn = applyDeployPayload(counting, none('1.3.0'), 10_000, 'unknown');
    expect(derivePhase(withdrawn)).toBe('idle');
  });
});

describe('markCountdownOver', () => {
  it('only applies to the deadline it was scheduled for and sets updateDeadline', () => {
    const state = applyDeployPayload(
      INITIAL_DEPLOY_STATE,
      announced(60, '1.2.3', { expected_duration_seconds: 180 }),
      0,
      '1.2.3',
    );
    const over = markCountdownOver(state, 60_000);
    expect(over.over).toBe(true);
    expect(over.updateDeadline).toBe(240_000);
    expect(markCountdownOver(state, 1).over).toBe(false);
  });
});

describe('isDeployAnnouncementPayload', () => {
  it('accepts old and new shapes and rejects malformed payloads', () => {
    expect(isDeployAnnouncementPayload(announced(5))).toBe(true);
    expect(isDeployAnnouncementPayload(none())).toBe(true);
    expect(isDeployAnnouncementPayload(none('1.2.3', {
      maintenance_locked: true,
      expected_duration_seconds: 240,
      update_remaining_seconds: 120,
    }))).toBe(true);
    expect(isDeployAnnouncementPayload(none('1.2.3', {
      maintenance_locked: false,
      expected_duration_seconds: 240,
      update_remaining_seconds: null,
    }))).toBe(true);
    expect(isDeployAnnouncementPayload({ version: '1' })).toBe(false);
    expect(isDeployAnnouncementPayload({ announcement: { remaining_seconds: 'x' }, version: '1' })).toBe(false);
    expect(isDeployAnnouncementPayload({ announcement: null, version: '1', maintenance_locked: 'yes' })).toBe(false);
    expect(isDeployAnnouncementPayload({ announcement: null, version: '1', expected_duration_seconds: 0 })).toBe(false);
    expect(isDeployAnnouncementPayload({ announcement: null, version: '1', update_remaining_seconds: -5 })).toBe(false);
    expect(isDeployAnnouncementPayload(null)).toBe(false);
  });
});
