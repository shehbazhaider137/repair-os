import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverGetJson } from './server-get';

let server: Server;
let base = '';
let lastHeaders: IncomingHttpHeaders = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    lastHeaders = req.headers;
    if (req.url === '/json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: 1, s: 'é' }));
    if (req.url === '/404') return res.writeHead(404).end(JSON.stringify({ code: 'PUBLIC_LINK_NOT_FOUND' }));
    if (req.url === '/html') return res.writeHead(200).end('<html>');
    if (req.url === '/big') return res.writeHead(200).end(JSON.stringify({ pad: 'x'.repeat(5000) }));
    if (req.url === '/slow') return void setTimeout(() => res.writeHead(200).end('{}'), 500);
    res.writeHead(500).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

describe('serverGetJson (Sprint 9: the public page loader without fetch)', () => {
  it('returns the status and the parsed JSON, and sends only the given headers', async () => {
    expect(await serverGetJson(`${base}/json`, { Accept: 'application/json', 'X-Test': '1' }, { timeoutMs: 1000 })).toEqual({ status: 200, body: { ok: 1, s: 'é' } });
    expect(lastHeaders['x-test']).toBe('1');
    expect(lastHeaders.cookie).toBeUndefined();
    expect(await serverGetJson(`${base}/404`, {}, { timeoutMs: 1000 })).toEqual({ status: 404, body: { code: 'PUBLIC_LINK_NOT_FOUND' } });
  });

  it('a body that is not JSON, or too large, comes back as null', async () => {
    expect(await serverGetJson(`${base}/html`, {}, { timeoutMs: 1000 })).toEqual({ status: 200, body: null });
    expect(await serverGetJson(`${base}/big`, {}, { timeoutMs: 1000, maxBytes: 1000 })).toEqual({ status: 200, body: null });
  });

  it('rejects after the timeout, on a network error and for other protocols', async () => {
    await expect(serverGetJson(`${base}/slow`, {}, { timeoutMs: 50 })).rejects.toThrow();
    await expect(serverGetJson('http://127.0.0.1:1/x', {}, { timeoutMs: 1000 })).rejects.toThrow();
    await expect(serverGetJson('file:///etc/passwd', {}, { timeoutMs: 1000 })).rejects.toThrow('unsupported protocol');
  });
});
