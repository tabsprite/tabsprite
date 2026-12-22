// The ChatGPT plan as a provider: its fixed id, and which of a plan's models to suggest for browser tasks.
import { AGY } from './antigravity';

/** The plan's provider id and its kind. There is one plan provider, written by the worker once the account lists models. */
export const PLAN = 'chatgpt';

/** Whether a provider is a plan the user signed in to. Its models are never replaced by others: that changes who pays. */
export const isPlan = (id: string | undefined): id is typeof PLAN | typeof AGY => id === PLAN || id === AGY;

/** A plan request that failed, in words for the user. It is final: never retried, and no other model takes over. */
export class PlanError extends Error {}

export type PlanRole = 'recommended' | 'complex' | 'simple';

/**
 * The model families by what they suit: OpenAI describes Terra as the one for visual understanding and computer use,
 * Sol as the go-to model for everyday work, and Luna as the affordable one for easier tasks. In our own runs on `agy`
 * Gemini Helium did as well as the larger ones for less quota, and Neon is Google's model for hard tasks.
 */
const FAMILIES: Array<[PlanRole, RegExp]> = [
  ['recommended', /^gpt-(\d+)(?:\.(\d+))?-terra$/],
  ['complex', /^gpt-(\d+)(?:\.(\d+))?-sol$/],
  ['simple', /^gpt-(\d+)(?:\.(\d+))?-luna$/],
  ['recommended', /^gemini-(?:(\d+)(?:\.(\d+))?-)?helium$/],
  ['complex', /^gemini-(?:(\d+)(?:\.(\d+))?-)?neon$/],
];

/** The newest listed model of each family, by role. A family the account does not list has none. */
export function planRoles(models: string[]): Map<string, PlanRole> {
  const roles = new Map<string, PlanRole>();
  for (const [role, family] of FAMILIES) {
    const newest = models
      .flatMap(name => {
        const v = family.exec(name);
        return v ? [{ name, version: Number(v[1] ?? 0) * 1000 + Number(v[2] ?? 0) }] : [];
      })
      .sort((a, b) => b.version - a.version)[0];
    if (newest) roles.set(newest.name, role);
  }
  return roles;
}
