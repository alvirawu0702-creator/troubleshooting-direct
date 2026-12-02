// Each pending record has its own key so tabs can retry without overwriting one another.
const prefix = 'field-guide:event:';
const seqPrefix = 'field-guide:seq:';
const maxPending = 300;
const maxAge = 7 * 86400000;
const batchBytes = 56000;

export function internalTraffic(search) {
  const params = new URLSearchParams(search);
  const flags = ['preview','review','internal','test'];
  return flags.includes(params.get('traffic')) || flags.some(flag => params.has(flag) && !['0','false'].includes(params.get(flag)));
}

export function createReaderEvents(env = window) {
  if (env.document.documentElement.dataset.analytics !== 'enabled' || internalTraffic(env.location.search) ||
      typeof env.crypto?.randomUUID !== 'function') return null;
  const id = () => env.crypto.randomUUID();
  const memory = new Map();
  const sequence = new Map();
  let pending, session;
  try { pending = env.localStorage; } catch {}
  try { session = env.sessionStorage; } catch {}
  let timer, sending = false, delay = 600, single = false;

  function remove(event) {
    memory.delete(event.event_id);
    try { pending?.removeItem(prefix + event.event_id); } catch {}
  }
  function list() {
    const events = new Map(memory);
    try {
      const keys = Object.keys(pending || {}).filter(key => key.startsWith(prefix));
      for (const key of keys) {
        let item;
        try { item = JSON.parse(pending.getItem(key)); } catch {}
        if (item?.event_id === key.slice(prefix.length)) events.set(item.event_id,item);
        else pending.removeItem(key);
      }
    } catch {}
    const ordered = [...events.values()].sort((a,b) => a.time.localeCompare(b.time) || a.seq-b.seq);
    const now = Date.now();
    return ordered.filter((item,i) => {
      if (now-Date.parse(item.time) <= maxAge && i >= ordered.length-maxPending) return true;
      remove(item);
      return false;
    });
  }
  function batch(items,limit) {
    const selected = [];
    let bytes = 32;
    for (const event of items) {
      const eventBytes = new TextEncoder().encode(JSON.stringify(event)).length+1;
      if (eventBytes+32 > batchBytes) { remove(event); continue; }
      if (bytes+eventBytes > batchBytes || selected.length >= limit) break;
      selected.push(event);
      bytes += eventBytes;
    }
    return selected;
  }
  function schedule(ms) {
    if (timer !== undefined) return;
    timer = env.setTimeout(() => { timer = undefined; flush(); }, ms);
  }
  function payload(events) { return JSON.stringify({traffic:'public',events}); }
  async function flush() {
    if (sending) return;
    const selected = batch(list(),single ? 1 : 12);
    if (!selected.length) return;
    sending = true;
    try {
      const response = await env.fetch('/api/events',{method:'POST',headers:{'Content-Type':'application/json'},
        credentials:'omit',redirect:'error',keepalive:true,body:payload(selected),signal:AbortSignal.timeout(10000)});
      if (response.ok) {
        const result = await response.json();
        if (result.accepted + result.duplicates + result.excluded !== selected.length) throw Error();
        selected.forEach(remove);
        delay = 100; single = false;
      } else if ([400,404,410,413,422].includes(response.status)) {
        // Isolate a rejected record so it cannot discard the other clicks in its batch.
        if (selected.length === 1) { remove(selected[0]); single = false; }
        else single = true;
        delay = 100;
      } else throw Error();
    } catch { delay = Math.min(60000,Math.max(1000,delay*2)); }
    finally { sending = false; schedule(delay); }
  }
  function sendOnExit() {
    const selected = batch(list(),12);
    if (!selected.length) return;
    // A beacon has no acknowledgement. Retain the same IDs for the next visit.
    try { env.navigator.sendBeacon('/api/events',new Blob([payload(selected)],{type:'application/json'})); } catch {}
  }
  env.addEventListener('online',() => { delay = 100; flush(); });
  env.addEventListener('pagehide',sendOnExit);
  env.document.addEventListener('visibilitychange',() => { if (env.document.hidden) sendOnExit(); });
  schedule(100);
  return {
    newId:id,
    emit(name,state,details = {}) {
      const attempt = state.analytics?.attempt;
      if (!attempt || !state.flowId || !state.releaseId) return;
      let seq = sequence.get(attempt) || 0;
      try { seq = Math.max(seq, Number(session?.getItem(seqPrefix+attempt)) || 0); } catch {}
      seq++;
      sequence.set(attempt,seq);
      try { session?.setItem(seqPrefix+attempt,String(seq)); } catch {}
      const event = {event_id:id(), name, time:new Date().toISOString(), flow_id:state.flowId, release_id:state.releaseId,
        session_id:attempt,attempt_id:attempt,seq, ...details};
      memory.set(event.event_id,event);
      try {
        pending?.setItem(prefix+event.event_id,JSON.stringify(event));
        if (pending) memory.delete(event.event_id);
      } catch {}
      schedule(75);
      return event.event_id;
    }
  };
}
