// Choosing a model and reasoning effort from Telegram (`/model`), following the same rules as the side panel's picker.
import { isPlan, makePair, planRoles } from '@src/llm';
import type { PlanRole, ReasoningEffort, ReasoningSupport } from '@src/llm';
import { capabilityOf, usableModel } from '@src/store/settings';
import type { ProviderConfig, Settings } from '@src/store/settings';
import type { LivePair, ModelRef } from '@src/store/types';
import { t } from '@src/ui/i18n';
import type { Button } from './bot-api';
import { plain } from './render';

export interface ListedModel {
  ref: ModelRef;
  key: string;
  name: string;
  label: string;
  capability?: ReasoningSupport;
  /** What a ChatGPT plan model is suggested for. */
  role?: PlanRole;
}

export type ModelPress = { kind: 'model'; key: string } | { kind: 'effort'; effort: ReasoningEffort };

const EFFORTS: readonly ReasoningEffort[] = ['none', 'low', 'medium', 'high'];
const MAX_SHOWN = 10;

/** Short deterministic key for `callback_data` (64-byte limit), independent of list order. */
export function modelKey(ref: ModelRef): string {
  const input = `${ref.providerId}:${ref.model}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Configured models that can run the agent, named with their provider when more than one provider has models. */
export function listModels(providers: ProviderConfig[]): ListedModel[] {
  const activeProviders = providers.filter(p => p.models.some(m => !m.noToolCalling));
  const withProvider = activeProviders.length > 1;
  return activeProviders.flatMap(p => {
    const roles = isPlan(p.id) ? planRoles(p.models.map(m => m.name)) : undefined;
    return p.models
      .filter(m => !m.noToolCalling)
      .map(m => {
        const ref: ModelRef = { providerId: p.id, model: m.name };
        return {
          ref,
          key: modelKey(ref),
          name: m.name,
          label: withProvider ? `${p.name} · ${m.name}` : m.name,
          capability: capabilityOf(providers, ref),
          role: roles?.get(m.name),
        };
      });
  });
}

/** The effort pills a model offers, matching the side panel's `effortRow`. */
export function effortChoices(
  capability: ReasoningSupport | undefined,
  value: ReasoningEffort,
): { pills: ReasoningEffort[]; shown: ReasoningEffort } | null {
  if (capability === 'none') return null;
  const pills = capability === 'always' ? EFFORTS.slice(1) : [...EFFORTS];
  return { pills, shown: pills.includes(value) ? value : 'low' };
}

/** The active model and effort of a conversation or thread, falling back to settings as `livePair` does. */
export function currentPair(
  providers: ProviderConfig[],
  settings: Pick<Settings, 'defaultModel' | 'reasoning'>,
  live?: LivePair | null,
): LivePair | null {
  const model = usableModel(providers, live?.model, settings.defaultModel);
  if (!model) return null;
  if (live && live.model.providerId === model.providerId && live.model.model === model.model)
    return { model, reasoning: live.reasoning };
  return makePair(model, live?.reasoning ?? settings.reasoning, capabilityOf(providers, model));
}

export function readModelPress(data: string | undefined): ModelPress | null {
  const match = /^(model|effort):([\w-]+)$/.exec(data ?? '');
  if (!match) return null;
  if (match[1] === 'model' && /^[0-9a-f]{8}$/.test(match[2])) return { kind: 'model', key: match[2] };
  if (match[1] === 'effort' && (EFFORTS as readonly string[]).includes(match[2]))
    return { kind: 'effort', effort: match[2] as ReasoningEffort };
  return null;
}

/** Applies a press on a `/model` button, or null when that model or effort is no longer available. */
export function applyModelPress(
  providers: ProviderConfig[],
  settings: Pick<Settings, 'defaultModel' | 'reasoning'>,
  live: LivePair | null | undefined,
  press: ModelPress,
): { pair: LivePair; label: string } | null {
  const models = listModels(providers);
  const current = currentPair(providers, settings, live);
  if (press.kind === 'model') {
    const found = models.find(m => m.key === press.key);
    if (!found) return null;
    const pair = makePair(found.ref, current?.reasoning ?? settings.reasoning, found.capability);
    return { pair, label: found.label };
  }
  if (!current) return null;
  const found = models.find(m => m.key === modelKey(current.model));
  const row = effortChoices(found?.capability ?? capabilityOf(providers, current.model), press.effort);
  if (!row || !row.pills.includes(press.effort)) return null;
  const pair: LivePair = { model: current.model, reasoning: press.effort };
  return { pair, label: `${found?.label ?? current.model.model} · ${t(`reasoning.${press.effort}`)}` };
}

/** Renders the `/model` message and its rows of buttons. */
export function modelCard(
  providers: ProviderConfig[],
  settings: Pick<Settings, 'defaultModel' | 'reasoning'>,
  live: LivePair | null | undefined,
  running: boolean,
  subset?: ListedModel[],
): { text: string; buttons: Button[][] } {
  const all = listModels(providers);
  const pair = currentPair(providers, settings, live);
  if (!all.length || !pair) return { text: t('telegram.model.none'), buttons: [] };
  const chosenKey = modelKey(pair.model);
  const chosen = all.find(m => m.key === chosenKey);
  const pool = subset ?? all;
  let shown = pool.slice(0, MAX_SHOWN);
  if (chosen && pool.some(m => m.key === chosenKey) && !shown.some(m => m.key === chosenKey))
    shown = [chosen, ...shown.slice(0, MAX_SHOWN - 1)];
  const effort = effortChoices(chosen?.capability ?? capabilityOf(providers, pair.model), pair.reasoning);
  const lines = [
    t('telegram.model.current', { model: plain(chosen?.label ?? pair.model.model, 120) }),
    effort && t('telegram.model.reasoning', { effort: t(`reasoning.${effort.shown}`) }),
    running && '',
    running && t('telegram.model.nextRun'),
    shown.length < pool.length && '',
    shown.length < pool.length && t('telegram.model.more', { shown: shown.length, total: pool.length }),
  ].filter(line => typeof line === 'string');
  const buttons: Button[][] = shown.map(m => [
    {
      text: `${m.key === chosenKey ? '✓ ' : ''}${plain(m.label, 48)}${m.role ? ` · ${t(`chatgpt.role.${m.role}`)}` : ''}`,
      data: `model:${m.key}`,
    },
  ]);
  if (effort) {
    buttons.push(
      effort.pills.map(level => ({
        text: `${level === effort.shown ? '✓ ' : ''}${t(`reasoning.${level}`)}`,
        data: `effort:${level}`,
      })),
    );
  }
  return { text: lines.join('\n'), buttons };
}

const EFFORT_WORDS: Record<string, ReasoningEffort> = {
  none: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  无: 'none',
  無: 'none',
  低: 'low',
  中: 'medium',
  高: 'high',
};

function parseEffort(word: string): ReasoningEffort | undefined {
  return EFFORT_WORDS[word.trim().toLowerCase()];
}

/** Handles `/model` with an optional text query (model name, effort, or both). */
export function resolveModelCommand(
  providers: ProviderConfig[],
  settings: Pick<Settings, 'defaultModel' | 'reasoning'>,
  live: LivePair | null | undefined,
  rawQuery: string | undefined,
  running: boolean,
): { changed?: { pair: LivePair; label: string }; card: { text: string; buttons: Button[][] } } {
  const query = rawQuery?.trim() ?? '';
  if (!query) return { card: modelCard(providers, settings, live, running) };
  const all = listModels(providers);
  if (!all.length) return { card: modelCard(providers, settings, live, running) };

  const effortOnly = parseEffort(query);
  if (effortOnly) {
    const changed = applyModelPress(providers, settings, live, { kind: 'effort', effort: effortOnly });
    if (changed) return { changed, card: modelCard(providers, settings, changed.pair, running) };
  }

  const parts = query.split(/\s+/);
  const trailingEffort = parts.length > 1 ? parseEffort(parts.at(-1)!) : undefined;
  const modelQuery = (trailingEffort ? parts.slice(0, -1).join(' ') : query).toLowerCase();
  const exact = all.filter(m => m.name.toLowerCase() === modelQuery || m.label.toLowerCase() === modelQuery);
  const matches = exact.length
    ? exact
    : all.filter(m => m.name.toLowerCase().includes(modelQuery) || m.label.toLowerCase().includes(modelQuery));

  if (matches.length === 1) {
    const found = matches[0];
    const current = currentPair(providers, settings, live);
    const wantedEffort = trailingEffort ?? current?.reasoning ?? settings.reasoning;
    const base = makePair(found.ref, wantedEffort, found.capability);
    const row = effortChoices(found.capability, trailingEffort ?? base.reasoning);
    const pair: LivePair =
      trailingEffort && row?.pills.includes(trailingEffort) ? { model: found.ref, reasoning: trailingEffort } : base;
    const changed = { pair, label: found.label };
    return { changed, card: modelCard(providers, settings, pair, running) };
  }
  if (matches.length > 1) return { card: modelCard(providers, settings, live, running, matches) };

  const card = modelCard(providers, settings, live, running);
  return {
    card: {
      text: `${t('telegram.model.notFound', { query: plain(query, 80) })}\n\n${card.text}`,
      buttons: card.buttons,
    },
  };
}
