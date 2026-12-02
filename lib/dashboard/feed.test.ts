jest.mock('expo-secure-store', () => ({}));

import { FEED_URL, fetchFeed, postDone } from './feed';

function fakeFetch(status: number, body = '', headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fn = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    return { status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, text: async () => body };
  };
  return { fn, calls };
}

describe('fetchFeed', () => {
  it('does not hit the network without a token', async () => {
    const f = fakeFetch(200);
    expect(await fetchFeed(null, null, f.fn)).toEqual({ status: 'no-token' });
    expect(f.calls).toHaveLength(0);
  });

  it('sends the bearer token and ETag', async () => {
    const f = fakeFetch(304);
    expect(await fetchFeed('tok', '"e1"', f.fn)).toEqual({ status: 'unchanged' });
    expect(f.calls[0]).toEqual({ url: FEED_URL, headers: { Authorization: 'Bearer tok', 'If-None-Match': '"e1"' } });
  });

  it('returns body, etag and upload time on 200', async () => {
    const f = fakeFetch(200, '{"x":1}', { etag: '"e2"', 'x-uploaded-at': '2026-12-02T21:41:08+00:00' });
    expect(await fetchFeed('tok', null, f.fn)).toEqual({
      status: 'ok', text: '{"x":1}', etag: '"e2"', uploadedAt: '2026-12-02T21:41:08+00:00',
    });
    expect(f.calls[0].headers['If-None-Match']).toBeUndefined();
  });

  it.each([
    [401, { status: 'unauthorized' }],
    [404, { status: 'missing' }],
    [502, { status: 'error', error: 'Feed HTTP 502' }],
  ])('maps HTTP %i', async (code, want) => {
    expect(await fetchFeed('tok', null, fakeFetch(code).fn)).toEqual(want);
  });

  it('reports network failures instead of throwing', async () => {
    const boom = async () => { throw new Error('offline'); };
    expect(await fetchFeed('tok', null, boom)).toEqual({ status: 'error', error: 'Network: offline' });
  });
});

describe('postDone', () => {
  const post = (status: number | Error) => {
    const calls: unknown[] = [];
    const fn = async (url: string, init: unknown) => {
      calls.push({ url, init });
      if (status instanceof Error) throw status;
      return { status };
    };
    return { fn, calls };
  };

  it('posts id + title with the token and succeeds only on 200', async () => {
    const p = post(200);
    expect(await postDone('tok', 'abc', 'Call Ada', p.fn)).toBe(true);
    expect(p.calls[0]).toEqual({
      url: `${FEED_URL}done`,
      init: {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'abc', title: 'Call Ada' }),
      },
    });
  });

  it.each([429, 401, 500])('reports %i as not sent so the outbox retries', async (code) => {
    expect(await postDone('tok', 'abc', '', post(code).fn)).toBe(false);
  });

  it('reports offline as not sent', async () => {
    expect(await postDone('tok', 'abc', '', post(new Error('offline')).fn)).toBe(false);
  });
});
