// Reviewed player-facing copy. Newest first; never recycle IDs.
import journal from './player-release-journal.json' with { type: 'json' };
export const PLAYER_RELEASE_JOURNAL = Object.freeze(journal);
export const MAX_NOTES_BYTES = 4096;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const kinds = new Set(['new','improvement','fix']);
const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).length === keys.length && keys.every(k => Object.hasOwn(object,k));
export function validateNotes(value, sha) {
  if (!SHA.test(sha) || !exact(value,['schema','source_sha','entries']) || value.schema !== 1 || value.source_sha !== sha || !Array.isArray(value.entries) || value.entries.length > 12) throw new Error('Invalid player release notes');
  const seen = new Set();
  for (const row of value.entries) {
    if (!exact(row,['id','kind','text']) || typeof row.id !== 'string' || !ID.test(row.id) || seen.has(row.id) || !kinds.has(row.kind) || typeof row.text !== 'string' || [...row.text].length < 1 || [...row.text].length > 160 || row.text.trim() !== row.text || /[<>\p{C}]|:\/\//u.test(row.text)) throw new Error('Invalid player release notes');
    seen.add(row.id);
  }
  return value.entries;
}
export function makeNotes(sha) {
  const data = { schema: 1, source_sha: sha, entries: PLAYER_RELEASE_JOURNAL.slice(0,12) };
  validateNotes(data,sha);
  const raw = JSON.stringify(data);
  if (new TextEncoder().encode(raw).length > MAX_NOTES_BYTES) throw new Error('Invalid player release notes');
  return raw;
}
export async function fetchPlayerNotes(receipt, sha, url, signal, knownIds = PLAYER_RELEASE_JOURNAL.map(row=>row.id)) {
  if (!exact(receipt,['sha256','bytes']) || !DIGEST.test(receipt.sha256) || !Number.isInteger(receipt.bytes) || receipt.bytes < 1 || receipt.bytes > MAX_NOTES_BYTES || !globalThis.crypto?.subtle) return [];
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) return [];
  signal.addEventListener('abort',abort,{once:true});
  const timeout = setTimeout(abort,8000);
  try {
    const response = await fetch(url,{ cache:'no-store', credentials:'same-origin', redirect:'error', headers:{accept:'application/json'}, signal:controller.signal });
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body) return [];
    const reader = response.body.getReader();
    const bytes = new Uint8Array(receipt.bytes); let offset = 0;
    try {
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        if (offset+value.length>bytes.length) { void reader.cancel().catch(()=>{}); return []; }
        bytes.set(value,offset); offset+=value.length;
      }
    } finally { reader.releaseLock(); }
    if(offset !== bytes.length || controller.signal.aborted) return [];
    const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(digest!==receipt.sha256 || controller.signal.aborted) return [];
    const entries=validateNotes(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),sha);
    const known=new Set(knownIds);
    return entries.filter(row=>!known.has(row.id));
  } catch { return []; } finally { clearTimeout(timeout); signal.removeEventListener('abort',abort); }
}

