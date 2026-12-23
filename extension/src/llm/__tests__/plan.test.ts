import { describe, expect, it } from 'vitest';
import { createModel, planRoles } from '@src/llm';
import { byPrice } from '@src/llm/plan';
import { planTurn } from '@src/llm/chatgpt';

describe('planRoles', () => {
  it('suggests the newest listed model of each family', () => {
    const listed = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-5.6-terra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna'];
    expect([...planRoles(listed)]).toEqual([
      ['gpt-6.1-terra', 'recommended'],
      ['gpt-6.2-sol', 'complex'],
      ['gpt-6-luna', 'simple'],
    ]);
    expect(planRoles(['gpt-6.9-terra', 'gpt-6.10-terra']).get('gpt-6.10-terra')).toBe('recommended');
  });

  it('suggests nothing the account does not list', () => {
    expect(planRoles(['gpt-6.3-astra', 'gpt-6-terra-preview']).size).toBe(0);
  });
});

it('lists the models from the cheapest family to the dearest', () => {
  const listed = ['gpt-6.3-astra', 'gpt-5.5', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna'];
  expect(byPrice(listed, name => name)).toEqual([
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6-sol',
    'gpt-6.3-astra',
    'gpt-5.5',
  ]);
});

it('makes no plan model without the helper transport', () => {
  expect(() => createModel({ kind: 'chatgpt', modelName: 'gpt-6.1-terra' })).toThrow('TabSprite Helper');
});

it("keeps the helper's tool namespace out of the conversation, and leaves the arguments alone", async () => {
  const args = JSON.stringify({ namespace: 'tabsprite' });
  const item = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'look', namespace: 'tabsprite' };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } },
    { type: 'response.output_item.done', output_index: 0, item: { ...item, arguments: args, status: 'completed' } },
    { type: 'response.completed', response: { status: 'completed' } },
  ];
  const { toolCalls } = await planTurn(
    'gpt-6.1-terra',
    async (_body, _signal, emit) => events.forEach(e => emit('data: ' + JSON.stringify(e) + '\n\n')),
    {
      system: '',
      messages: [{ role: 'user', content: 'x' }],
      tools: { look: { description: '', parameters: { type: 'object' } } },
    },
  );
  expect(toolCalls).toMatchObject([{ toolName: 'look', input: { namespace: 'tabsprite' } }]);
  expect(JSON.stringify(toolCalls[0].providerOptions ?? {})).not.toContain('namespace');
});
