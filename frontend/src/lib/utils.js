import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export const LIVE_GUARD_HOURS = 2;
const FIVE_MIN_MS = 5 * 60 * 1000;
const LIVE_GUARD_MS = LIVE_GUARD_HOURS * 60 * 60 * 1000;

export function isFixtureLive(fx) {
  if (!fx) return false;
  if (fx.status !== 'IN_PLAY' && fx.status !== 'PAUSED') return false;
  if (typeof fx.is_live === 'boolean') return fx.is_live;
  const elapsed = Date.now() - new Date(fx.utc_kickoff).getTime();
  return elapsed >= -FIVE_MIN_MS && elapsed <= LIVE_GUARD_MS;
}

export function isFixtureAwaitingFt(fx) {
  if (!fx) return false;
  if (fx.status !== 'IN_PLAY' && fx.status !== 'PAUSED') return false;
  return !isFixtureLive(fx);
}

export function isFixtureInActiveWindow(fx) {
  if (!fx) return false;
  if (['FINISHED', 'AWARDED', 'POSTPONED', 'CANCELLED'].includes(fx.status)) return false;
  const elapsed = Date.now() - new Date(fx.utc_kickoff).getTime();
  return elapsed >= -FIVE_MIN_MS && elapsed <= LIVE_GUARD_MS + 30 * 60 * 1000;
}
