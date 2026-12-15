import { describe, expect, it } from 'vitest';
import {
  INITIAL_DEPLOY_STATE,
  applyDeployPayload,
  countdownMinutes,
  derivePhase,
  isDeployAnnouncementPayload,
  markCountdownOver,
  secondsUntil,
} from '../deployAnnouncementModel';

const announced = (remaining: number, version = '1.2.3') => ({
  announcement: { remaining_seconds: remaining },
  version,
});
const none = (version = '1.2.3') => ({ announcement: null, version });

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
  it('derives the deadline from the seconds the server reports', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(180), 5_000, '1.2.3');
    expect(state.deadline).toBe(185_000);
    expect(derivePhase(state)).toBe('countdown');
  });

  it('withdrawing the announcement ends the countdown', () => {
    const counting = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(180), 0, '1.2.3');
    const withdrawn = applyDeployPayload(counting, none(), 1_000, '1.2.3');
    expect(derivePhase(withdrawn)).toBe('idle');
    expect(withdrawn.updateAvailable).toBe(false);
  });

  it('is updating once the server reports no time left', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0), 0, '1.2.3');
    expect(derivePhase(state)).toBe('updating');
  });

  it('is updated as soon as the server runs another build, even while still announced', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(0, '1.3.0'), 0, '1.2.3');
    expect(derivePhase(state)).toBe('updated');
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
  it('only applies to the deadline it was scheduled for', () => {
    const state = applyDeployPayload(INITIAL_DEPLOY_STATE, announced(60), 0, '1.2.3');
    expect(markCountdownOver(state, 60_000).over).toBe(true);
    expect(markCountdownOver(state, 1).over).toBe(false);
  });
});

describe('isDeployAnnouncementPayload', () => {
  it('accepts both shapes and rejects anything else', () => {
    expect(isDeployAnnouncementPayload(announced(5))).toBe(true);
    expect(isDeployAnnouncementPayload(none())).toBe(true);
    expect(isDeployAnnouncementPayload({ version: '1' })).toBe(false);
    expect(isDeployAnnouncementPayload({ announcement: { remaining_seconds: 'x' }, version: '1' })).toBe(false);
    expect(isDeployAnnouncementPayload(null)).toBe(false);
  });
});
