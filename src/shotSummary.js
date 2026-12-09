// Return the first *physical* object-ball collision for the cue, if any.
// Aim previews are deliberately excluded: cushions and intervening balls can
// invalidate them before the solver resolves the real shot.
export function firstCueContactId(events = []) {
  if (!Array.isArray(events)) throw new TypeError('Shot events must be an array');
  const contact = events.find((event) => event?.type === 'contact' &&
    (event.a === 0 || event.b === 0));
  if (!contact) return null;
  const id = contact.a === 0 ? contact.b : contact.a;
  return Number.isInteger(id) && id >= 1 && id <= 15 ? id : null;
}

function ballFamily(id) {
  if (id === 8) return 'negra';
  return id < 8 ? 'sólida' : 'rayada';
}

// A compact, factual result for the shot that has just stopped. Keep this
// separate from Matthias's flavour text: the result must reflect only the
// physics events, including a scratch that happened alongside a pot.
export function describeShotSummary({ pottedIds = [], scratch = false, firstObjectId = null } = {}) {
  if (!Array.isArray(pottedIds) || typeof scratch !== 'boolean' ||
      (firstObjectId !== null && (!Number.isInteger(firstObjectId) || firstObjectId < 1 || firstObjectId > 15)))
    throw new TypeError('Invalid shot summary');
  const unique = new Set(pottedIds);
  if (unique.size !== pottedIds.length ||
      pottedIds.some((id) => !Number.isInteger(id) || id < 1 || id > 15))
    throw new TypeError('Shot summaries require unique pool-ball ids');

  const count = unique.size;
  const first = firstObjectId === null ? '' : ' · TOQUE ' + firstObjectId;
  const contactDetail = firstObjectId === null
    ? ''
    : ' · primero: bola ' + firstObjectId + ' (' + ballFamily(firstObjectId) + ')';
  if (scratch)
    return {
      kind: 'scratch',
      label: count ? 'FALTA · blanca dentro · +' + count + first : 'FALTA · blanca dentro' + first,
      detail: (count ? count + ' embocada' + (count === 1 ? '' : 's') : 'sin embocadas') + contactDetail,
    };
  if (count > 1)
    return { kind: 'multi', label: 'DOBLETE · +' + count + first, detail: count + ' embocadas' + contactDetail };
  if (count === 1)
    return { kind: 'pot', label: 'EMBOCADA · +1' + first, detail: 'una bola dentro' + contactDetail };
  return { kind: 'miss', label: 'SIN EMBOCAR' + first, detail: 'ninguna bola dentro' + contactDetail };
}
