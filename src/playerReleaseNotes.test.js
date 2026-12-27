import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeNotes, validateNotes, fetchPlayerNotes } from './playerReleaseNotes.mjs';
const sha='a'.repeat(40);
const rows=[{id:'one',kind:'new',text:'Nueva misión'},{id:'two',kind:'fix',text:'Mejoras al guardar'}];
const value={schema:1,source_sha:sha,entries:rows};
const raw=JSON.stringify(value);
const receipt={sha256:createHash('sha256').update(raw).digest('hex'),bytes:Buffer.byteLength(raw)};
test('canonical schema rejects stale SHA, duplicate ID, HTML and oversized text',()=>{
 assert.ok(makeNotes(sha));assert.deepEqual(validateNotes(value,sha),rows);
 for(const v of [{...value,source_sha:'b'.repeat(40)},{...value,entries:[rows[0],rows[0]]},{...value,entries:[{...rows[0],text:'<b>HTML</b>'}]},{...value,entries:[{...rows[0],text:'a'.repeat(161)}]}]) assert.throws(()=>validateNotes(v,sha));
});
test('exact receipt filters installed IDs and ignores errors or wrong bytes',async()=>{
 const old=globalThis.fetch; const signal=new AbortController().signal;
 try {
  globalThis.fetch=async()=>new Response(raw,{headers:{'content-type':'application/json'}});
  assert.deepEqual(await fetchPlayerNotes(receipt,sha,'https://example.invalid/notes',signal,['one']),[rows[1]]);
  assert.deepEqual(await fetchPlayerNotes({...receipt,sha256:'f'.repeat(64)},sha,'https://example.invalid/notes',signal),[]);
  assert.deepEqual(await fetchPlayerNotes({...receipt,bytes:2},sha,'https://example.invalid/notes',signal),[]);
  assert.deepEqual(await fetchPlayerNotes(receipt,'b'.repeat(40),'https://example.invalid/notes',signal),[]);
  globalThis.fetch=async()=>new Response('',{status:401});
  assert.deepEqual(await fetchPlayerNotes(receipt,sha,'https://example.invalid/notes',signal),[]);
 } finally {globalThis.fetch=old;}
});

