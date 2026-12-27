import {writeFileSync} from 'node:fs';
import {makeNotes} from '../src/playerReleaseNotes.mjs';
const sha=process.env.VITE_SOURCE_SHA;
if (sha) {
  writeFileSync(new URL('../dist/release-notes.json',import.meta.url),makeNotes(sha));
  console.log('SNOOKER_PLAYER_NOTES_READY');
}
