// The ChatGPT plan as a provider: its fixed id, and which of the account's models to suggest for browser tasks.

/** The plan's provider id and its kind. There is one plan provider, written by the worker once the account lists models. */
export const PLAN = 'chatgpt';

/** A plan request that failed, in words for the user. It is final: never retried, and no other model takes over. */
export class PlanError extends Error {}

export type PlanRole = 'recommended' | 'complex' | 'simple';

/**
 * The model families by what they suit: OpenAI describes Terra as the one for visual understanding and computer use,
 * Sol as the go-to model for everyday work, and Luna as the affordable one for easier tasks.
 */
const FAMILIES: Array<[PlanRole, RegExp]> = [
  ['recommended', /^gpt-(\d+)(?:\.(\d+))?-terra$/],
  ['complex', /^gpt-(\d+)(?:\.(\d+))?-sol$/],
  ['simple', /^gpt-(\d+)(?:\.(\d+))?-luna$/],
];

/** The newest listed model of each family, by role. A family the account does not list has none. */
export function planRoles(models: string[]): Map<string, PlanRole> {
  const roles = new Map<string, PlanRole>();
  for (const [role, family] of FAMILIES) {
    const newest = models
      .flatMap(name => {
        const v = family.exec(name);
        return v ? [{ name, version: Number(v[1]) * 1000 + Number(v[2] ?? 0) }] : [];
      })
      .sort((a, b) => b.version - a.version)[0];
    if (newest) roles.set(newest.name, role);
  }
  return roles;
}
