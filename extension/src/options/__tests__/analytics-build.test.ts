import { describe, expect, it } from 'vitest';
import { canSendAnalytics } from '../analytics-build';

const HOST = 'https://us.i.posthog.com';

describe('canSendAnalytics', () => {
  it('is false without a key, as in TabSprite’s own builds, so the switches are hidden', () => {
    expect(canSendAnalytics({})).toBe(false);
    expect(canSendAnalytics({ VITE_POSTHOG_API_KEY: '', VITE_POSTHOG_HOST: HOST })).toBe(false);
  });

  it('is true with a key and a host, so users of that build can turn analytics off', () => {
    expect(canSendAnalytics({ VITE_POSTHOG_API_KEY: 'phc_x', VITE_POSTHOG_HOST: HOST })).toBe(true);
  });
});
