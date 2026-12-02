import {createHmac} from 'node:crypto';

const maxBytes = 64 * 1024;
export function analyticsEndpoint(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return new URL('/api/events', url);
  } catch { return null; }
}

export async function forwardAnalytics(req, res, endpoint, key) {
  const reply = (status, result) => {
    res.writeHead(status, {'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(result));
  };
  if (req.method !== 'POST') return reply(405, {error:'POST required'});
  if (!endpoint) return reply(503, {error:'Analytics unavailable'});
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return reply(415, {error:'JSON required'});
  if (req.headers['sec-fetch-site'] === 'cross-site') return reply(403, {error:'Same-origin requests only'});
  if (req.headers.origin) {
    try {
      const origin = new URL(req.headers.origin);
      if (origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)) return reply(403, {error:'Same-origin requests only'});
    } catch { return reply(403, {error:'Invalid origin'}); }
  }
  if (Number(req.headers['content-length']) > maxBytes) return reply(413, {error:'Batch too large'});
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) return reply(413, {error:'Batch too large'});
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return reply(400, {error:'Invalid JSON'}); }
  if (!Array.isArray(input?.events) || input.events.length < 1 || input.events.length > 50) return reply(422, {error:'Invalid event batch'});
  if (['internal', 'preview', 'review', 'test'].includes(input.traffic)) return reply(200, {accepted:0, duplicates:0, excluded:input.events.length});
  if (input.traffic !== 'public') return reply(422, {error:'Expected public reader events'});
  const headers = {'content-type':'application/json'};
  if (key) {
    headers['x-field-guide-proxy-key'] = key;
    headers['x-field-guide-client'] = createHmac('sha256', key).update(req.socket.remoteAddress || 'unknown').digest('hex');
  }
  try {
    const response = await fetch(endpoint, {method:'POST', headers, body:JSON.stringify({traffic:'public',events:input.events}),
      redirect:'error', signal:AbortSignal.timeout(7000)});
    if (!response.ok) {
      await response.body?.cancel();
      return reply(response.status, {error:'Collection request was not accepted'});
    }
    const counts = await response.json();
    if (![counts.accepted,counts.duplicates,counts.excluded].every(n => Number.isInteger(n) && n >= 0) ||
        counts.accepted + counts.duplicates + counts.excluded !== input.events.length)
      return reply(502, {error:'Invalid collection response'});
    return reply(200, {accepted:counts.accepted,duplicates:counts.duplicates,excluded:counts.excluded});
  } catch { return reply(503, {error:'Analytics temporarily unavailable'}); }
}
