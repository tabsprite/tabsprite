// Google's Antigravity plan as a provider. `agy` runs these tasks with its own agent loop, so its models are not called
// from here: the provider holds their names for the menus.

/** The plan's provider id and its kind. There is one, written by the worker once `agy` lists its models. */
export const AGY = 'antigravity';

/** Gemini's families from the cheapest to the dearest per token. Helium and Hydrogen cost the same. */
const BY_PRICE = [/helium/, /hydrogen/, /neon/, /carbon/];

/** The models from the cheapest to the dearest, as they all share one quota. Those of no known family come last. */
export function byPrice<M extends { name: string }>(models: M[]): M[] {
  const rank = ({ name }: M) => BY_PRICE.findIndex(family => family.test(name)) + 1 || BY_PRICE.length + 1;
  return [...models].sort((a, b) => rank(a) - rank(b));
}

const EFFORTS = ['low', 'medium', 'high'];

/**
 * The models to offer, from the ids `agy` lists, one for each effort: `gemini-helium-low` is `gemini-helium` at Low. An
 * orchestrator has no effort and starts agents of its own; models of other vendors have not been tried with TabSprite.
 */
export function agyModels(ids: string[]): string[] {
  const names = new Set(ids.flatMap(id => /^(gemini-.+)-low$/.exec(id)?.[1] ?? []));
  return [...names].filter(name => EFFORTS.every(effort => ids.includes(`${name}-${effort}`)));
}
