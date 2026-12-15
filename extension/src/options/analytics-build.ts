/**
 * Whether this build can send analytics: only one made with a PostHog key and host (see `.env.example`). TabSprite's own
 * builds have neither, so the analytics switches would do nothing and are hidden. A build that has them shows the
 * switches, so its users can turn analytics off.
 */
export function canSendAnalytics(
  env: { VITE_POSTHOG_API_KEY?: string; VITE_POSTHOG_HOST?: string } = import.meta.env,
): boolean {
  return !!env.VITE_POSTHOG_API_KEY && !!env.VITE_POSTHOG_HOST;
}
