import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeNotes, PLAYER_RELEASE_JOURNAL } from '../src/playerReleaseNotes.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const journal = 'src/player-release-journal.json';
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
const base=event.pull_request?.base?.sha;
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Exact pull request base required');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
const files=git('diff','--name-only',`${base}...HEAD`).trim().split('\n');
const sourceChange=files.some(p=>p.startsWith('src/') && p!==journal && !/\.test\.[jt]sx?$|\/AGENTS\.md$/.test(p) || p.startsWith('content/') || p.startsWith('public/'));
if (PLAYER_RELEASE_JOURNAL.length > 12) throw new Error('Keep at most 12 player notes');
makeNotes('a'.repeat(40));
let previous=[];
if(git('ls-tree','--name-only',base,'--',journal).trim()===journal) previous=JSON.parse(git('show',`${base}:${journal}`));
const known=new Map(previous.map(row=>[row.id,row]));
const newest=PLAYER_RELEASE_JOURNAL.filter(row=>!known.has(row.id));
for(const row of PLAYER_RELEASE_JOURNAL){const old=known.get(row.id);if(old && (row.text!==old.text||row.kind!==old.kind))throw new Error('Do not recycle existing player note IDs');}
const reason=String(event.pull_request?.body??'').match(/^Player notes: none - (\S[^\r\n]{11,})$/mi);
if(sourceChange&&!newest.length&&!reason)throw new Error('Add a new player-facing note or explain Player notes: none - <concrete reason> in the PR body');
console.log(`PLAYER_NOTES_DECISION ${newest.length?'new-note':sourceChange?'reviewed-exception':'not-player-facing'}`);

