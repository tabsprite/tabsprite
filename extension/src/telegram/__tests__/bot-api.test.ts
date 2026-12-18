import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TelegramError,
  call,
  editMessage,
  getUpdates,
  isToken,
  redact,
  sendMessage,
  sendPhoto,
  setBotPhoto,
} from '../bot-api';
import { TOKEN } from './fakes';

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('the Bot API client', () => {
  it('posts JSON to the method of the bot', async () => {
    const fetch = vi.fn(async () => answer({ ok: true, result: [] }));
    vi.stubGlobal('fetch', fetch);
    await getUpdates(TOKEN, 7, 25);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/getUpdates`);
    expect(JSON.parse(init.body as string)).toEqual({
      offset: 7,
      timeout: 25,
      allowed_updates: ['message', 'callback_query'],
    });
    expect(init.credentials).toBe('omit');
  });

  it('leaves the offset out when there is none', async () => {
    const fetch = vi.fn(async () => answer({ ok: true, result: [] }));
    vi.stubGlobal('fetch', fetch);
    await getUpdates(TOKEN, 0, 0);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('offset');
  });

  it('sends formatting beside the text, and the text alone when Telegram refuses it', async () => {
    const answers = [
      answer({ ok: false, error_code: 400, description: "can't parse entities" }, 400),
      answer({ ok: true, result: { message_id: 5 } }),
    ];
    const fetch = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    const entities = [{ type: 'bold' as const, offset: 0, length: 2 }];
    expect((await sendMessage(TOKEN, 42, { text: 'hi', entities })).message_id).toBe(5);
    const [first, second] = (fetch.mock.calls as unknown as Array<[string, RequestInit]>).map(([, init]) =>
      JSON.parse(init.body as string),
    );
    expect(first).toMatchObject({ text: 'hi', entities });
    expect(first).not.toHaveProperty('parse_mode');
    expect(second).toMatchObject({ text: 'hi' });
    expect(second).not.toHaveProperty('entities');
  });

  it('uploads a picture as a form', async () => {
    const fetch = vi.fn(async () => answer({ ok: true, result: {} }));
    vi.stubGlobal('fetch', fetch);
    await sendPhoto(TOKEN, 42, new Blob(['x'], { type: 'image/jpeg' }), '<b>Title</b>');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const form = init.body as FormData;
    expect(url).toMatch(/\/sendPhoto$/);
    expect(init.headers).toBeUndefined();
    expect([form.get('chat_id'), form.get('caption'), form.get('parse_mode')]).toEqual(['42', '<b>Title</b>', null]);
    expect((form.get('photo') as File).type).toBe('image/jpeg');
  });

  it('uploads the profile photo of the bot as a new file', async () => {
    const fetch = vi.fn(async () => answer({ ok: true, result: true }));
    vi.stubGlobal('fetch', fetch);
    await setBotPhoto(TOKEN, new Blob(['x'], { type: 'image/jpeg' }));
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const form = init.body as FormData;
    expect(url).toMatch(/\/setMyProfilePhoto$/);
    expect(JSON.parse(form.get('photo') as string)).toEqual({ type: 'static', photo: 'attach://avatar' });
    expect((form.get('avatar') as File).type).toBe('image/jpeg');
  });

  it('never shows the token in an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(`cannot load https://api.telegram.org/bot${TOKEN}/getMe`);
      }),
    );
    const failed = (await call(TOKEN, 'getMe').catch(e => e)) as TelegramError;
    expect(failed).toBeInstanceOf(TelegramError);
    expect(failed.code).toBe(0);
    expect(String(failed.stack)).not.toContain(TOKEN);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer({ ok: false, error_code: 400, description: `bad ${TOKEN}` }, 400)),
    );
    expect(String(await call(TOKEN, 'getMe').catch(e => e))).not.toContain(TOKEN);
    expect(redact(`x ${TOKEN} y`)).toBe('x <token> y');
  });

  it('sends plain text, waits as long as a 429 says, and gives up on a refusal', async () => {
    const answers = [
      answer({ ok: false, error_code: 429, description: 'slow', parameters: { retry_after: 3 } }, 429),
      answer({ ok: true, result: {} }),
      answer({ ok: false, error_code: 403, description: 'blocked' }, 403),
    ];
    const fetch = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    const wait = vi.fn(async () => undefined);
    await sendMessage(TOKEN, 42, '<b>hi</b>', [], wait);
    expect(wait.mock.calls).toEqual([[3000]]);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      chat_id: 42,
      text: '<b>hi</b>',
      link_preview_options: { is_disabled: true },
    });
    await expect(sendMessage(TOKEN, 42, 'hi', [], wait)).rejects.toMatchObject({ code: 403 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('puts buttons under a message, and replaces or takes them away with an edit', async () => {
    const fetch = vi.fn(async () => answer({ ok: true, result: { message_id: 5 } }));
    vi.stubGlobal('fetch', fetch);
    expect((await sendMessage(TOKEN, 42, 'Send?', [{ text: 'Allow', data: 'allow:p' }])).message_id).toBe(5);
    await editMessage(TOKEN, 42, 5, 'Allowed');
    await editMessage(TOKEN, 42, 5, 'Pick', undefined, [
      [{ text: 'M1', data: 'model:00000001' }],
      [{ text: 'High', data: 'effort:high' }],
    ]);
    const bodies = (fetch.mock.calls as unknown as [string, RequestInit][]).map(([, i]) =>
      JSON.parse(i.body as string),
    );
    expect(bodies[0].reply_markup).toEqual({ inline_keyboard: [[{ text: 'Allow', callback_data: 'allow:p' }]] });
    expect(bodies[1]).toMatchObject({ chat_id: 42, message_id: 5, text: 'Allowed' });
    expect(bodies[1]).not.toHaveProperty('reply_markup');
    expect(bodies[2].reply_markup).toEqual({
      inline_keyboard: [
        [{ text: 'M1', callback_data: 'model:00000001' }],
        [{ text: 'High', callback_data: 'effort:high' }],
      ],
    });
  });

  it('sends messages and pictures into a thread, and falls back when the thread is gone', async () => {
    const answers = [
      answer({ ok: false, error_code: 400, description: "can't parse entities" }, 400),
      answer({ ok: true, result: { message_id: 5 } }),
      answer({ ok: false, error_code: 400, description: 'Bad Request: message thread not found' }, 400),
      answer({ ok: true, result: { message_id: 6 } }),
      answer({ ok: false, error_code: 400, description: 'Bad Request: message thread not found' }, 400),
      answer({ ok: true, result: {} }),
    ];
    const fetch = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    const entities = [{ type: 'bold' as const, offset: 0, length: 2 }];
    expect((await sendMessage(TOKEN, 42, { text: 'hi', entities }, [], undefined, 81)).message_id).toBe(5);
    expect((await sendMessage(TOKEN, 42, { text: 'hi', entities }, [], undefined, 99)).message_id).toBe(6);
    await sendPhoto(TOKEN, 42, new Blob(['x'], { type: 'image/jpeg' }), 'cap', undefined, 99);
    const calls = fetch.mock.calls as unknown as Array<[string, RequestInit]>;
    const json = (i: number) => JSON.parse(calls[i][1].body as string);
    // Refused formatting keeps the thread.
    expect(json(0)).toMatchObject({ message_thread_id: 81, entities });
    expect(json(1)).toMatchObject({ message_thread_id: 81 });
    expect(json(1)).not.toHaveProperty('entities');
    // A deleted thread falls back to the main chat, keeping formatting.
    expect(json(2)).toMatchObject({ message_thread_id: 99, entities });
    expect(json(3)).toMatchObject({ entities });
    expect(json(3)).not.toHaveProperty('message_thread_id');
    expect((calls[4][1].body as FormData).get('message_thread_id')).toBe('99');
    expect((calls[5][1].body as FormData).get('message_thread_id')).toBeNull();
  });

  it('knows the form of a token', () => {
    expect(isToken(TOKEN)).toBe(true);
    for (const wrong of ['', 'hello', '123456', `${TOKEN}/../x`, `123:${'A'.repeat(10)}`])
      expect(isToken(wrong)).toBe(false);
  });
});
