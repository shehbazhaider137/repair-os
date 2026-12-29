/**
 * A plain GET of a JSON document from the API, for server components only (Sprint 9, public status page CPU).
 *
 * The public page made its one API call with `fetch`. In `next start` that is Next's patched fetch (cache bookkeeping
 * and a trace span around undici, whose HTTP parser runs in WebAssembly), and it was the largest single cost the page
 * itself added to a render. Node's own http client on a keep-alive agent does the same request for much less CPU. Only
 * the status and parsed body come back; nothing is cached here (every call is a real request).
 */
import http from 'node:http';
import https from 'node:https';

export interface ServerGetResult {
  status: number;
  /** Parsed JSON, or null when the body was not JSON or was larger than `maxBytes`. */
  body: unknown;
}

// One keep-alive pool per protocol for the process (the API is one host): no TCP/TLS handshake per page.
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 64 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 64 }),
} as const;

/** GETs `url`; rejects on a network error or after `timeoutMs` (the caller decides what a failure means). */
export function serverGetJson(url: string, headers: Record<string, string>, opts: { timeoutMs: number; maxBytes?: number }): Promise<ServerGetResult> {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new Error(`unsupported protocol ${u.protocol}`));
  const client = u.protocol === 'https:' ? https : http;
  const maxBytes = opts.maxBytes ?? 1_000_000;
  return new Promise((resolve, reject) => {
    const req = client.get(u, { agent: agents[u.protocol as 'http:' | 'https:'], headers, timeout: opts.timeoutMs }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) tooBig = true;
        else parts.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(deadline);
        let body: unknown = null;
        if (!tooBig) {
          try {
            body = JSON.parse(Buffer.concat(parts).toString('utf8'));
          } catch {
            body = null;
          }
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
      res.on('error', (e) => {
        clearTimeout(deadline);
        reject(e);
      });
    });
    // `timeout` above is socket idleness; this caps the whole request, like AbortSignal.timeout did.
    const deadline = setTimeout(() => req.destroy(new Error('timeout')), opts.timeoutMs);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => {
      clearTimeout(deadline);
      reject(e);
    });
  });
}
