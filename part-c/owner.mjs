import { createHash } from 'node:crypto';

const TABLE_EVENT_TYPES = new Set(['table_state_changed', 'table_evidence_refreshed']);
const PARTY_EVENT_TYPE = 'waiting_party_changed';

function eventTime(event) {
  return Number(event.video_time_s ?? event.payload?.video_time_s);
}

function tableFromEvent(event) {
  const projection = event.payload?.table ?? event.payload;
  if (!projection?.table_id) return null;
  return {
    ...projection,
    evidence_id: projection.evidence_id ?? null,
    stale: projection.stale === true,
    provenance: projection.provenance ?? event.provenance ?? 'unknown',
    observed_at_video_s: Number(projection.last_reliable_video_s ?? eventTime(event)),
  };
}

function evidenceIds(tables) {
  return [...new Set(tables.map(table => table.evidence_id).filter(Boolean))].sort();
}

function classifyParty(size, tables, videoTimeS, feedStatus) {
  if (feedStatus !== 'playing' || tables.length === 0) return null;
  const fresh = tables.filter(table => !table.stale && table.evidence_id &&
    Number.isFinite(Number(table.capacity)) && videoTimeS - table.observed_at_video_s < 15);
  const suitable = fresh.filter(table => Number(table.capacity) >= size);
  const unknownSuitable = tables.some(table => Number(table.capacity) >= size &&
    (!fresh.includes(table) || table.occupancy === 'unknown' ||
      (table.occupancy === 'vacant' && !['ready', 'needs_clearing'].includes(table.readiness) &&
        table.operational_status !== 'clearing_underway')));
  if (fresh.length === tables.length && suitable.length === 0) {
    return {
      kind: 'table_mix_mismatch', evidence_ids: evidenceIds(fresh),
    };
  }

  const ready = suitable.filter(table => table.occupancy === 'vacant' && table.readiness === 'ready');
  if (ready.length > 0) {
    return { kind: 'ready_not_seated', evidence_ids: evidenceIds(ready) };
  }

  const resetting = suitable.filter(table => table.occupancy === 'vacant' &&
    (table.readiness === 'needs_clearing' || table.operational_status === 'clearing_underway'));
  if (resetting.length > 0 && !unknownSuitable) {
    return { kind: 'reset_delay', evidence_ids: evidenceIds(resetting) };
  }

  const occupied = suitable.filter(table => table.occupancy === 'occupied');
  if (suitable.length > 0 && occupied.length === suitable.length && !unknownSuitable) {
    return { kind: 'capacity_occupied', evidence_ids: evidenceIds(occupied) };
  }
  return null;
}

function clipEvents(events, sessionId) {
  return events
    .filter(event => (!sessionId || !event.session_id || event.session_id === sessionId) &&
      Number.isFinite(eventTime(event)))
    .map((event, index) => ({ event, index, time: eventTime(event) }))
    .sort((a, b) => a.time - b.time || Number(a.event.cursor ?? a.index) - Number(b.event.cursor ?? b.index) || a.index - b.index);
}

function stableId(body) {
  const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 20);
  return `own_${digest}`;
}

export function buildOwnerSummary({ state, events, fromVideoS = 0, toVideoS = state.video_time_s }) {
  const from = Number(fromVideoS);
  const to = Number(toVideoS);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from) {
    throw new RangeError('Owner summary window must be a non-negative, increasing source-time interval');
  }

  // Snapshot facts are current at the end of the history. Use it for the stable
  // capacity inventory only; historical occupancy/readiness comes from events.
  const tableById = new Map((state.tables ?? []).map(table => [table.table_id, {
    table_id: table.table_id,
    capacity: table.capacity,
    occupancy: 'unknown',
    readiness: 'unknown',
    stale: true,
    evidence_id: null,
    provenance: 'unknown',
    observed_at_video_s: Number.NEGATIVE_INFINITY,
  }]));
  const parties = new Map();
  const counts = new Map();
  const categoryEvidence = new Map();
  const sourceSet = new Set();
  const sampledParties = new Set();
  let feedStatus = 'playing';
  const timeline = clipEvents(events ?? [], state.session_id);
  let cursor = 0;

  function apply(event) {
    if (TABLE_EVENT_TYPES.has(event.type)) {
      const projection = tableFromEvent(event);
      if (projection) {
        tableById.set(projection.table_id, projection);
        if (eventTime(event) >= from && eventTime(event) <= to && event.provenance) sourceSet.add(event.provenance);
      }
    } else if (event.type === 'feed_status_changed') {
      feedStatus = event.payload?.status ?? 'unknown';
    } else if (event.type === PARTY_EVENT_TYPE) {
      const party = event.payload;
      if (!party?.party_id || !Number.isFinite(Number(party.size))) return;
      if (eventTime(event) >= from && eventTime(event) <= to) {
        if (event.provenance) sourceSet.add(event.provenance);
        if (party.source) sourceSet.add(party.source);
      }
      if (party.status === 'waiting') {
        parties.set(party.party_id, {
          size: Number(party.size), source: party.source ?? event.provenance ?? 'unknown',
        });
      } else {
        parties.delete(party.party_id);
      }
    }
  }

  function measure(duration, videoTimeS) {
    if (duration <= 0) return;
    const supported = new Map();
    const supportedPartyIds = new Set();
    for (const [partyId, party] of parties) {
      const attribution = classifyParty(party.size, [...tableById.values()], videoTimeS, feedStatus);
      if (!attribution) continue;
      supportedPartyIds.add(partyId);
      const previous = supported.get(attribution.kind) ?? { evidence_ids: new Set(), sources: new Set() };
      for (const id of attribution.evidence_ids) previous.evidence_ids.add(id);
      previous.sources.add(String(party.source));
      for (const source of attribution.sources ?? []) previous.sources.add(String(source));
      supported.set(attribution.kind, previous);
    }

    // A source-time slice contributes once to measured coverage even if several
    // parties are waiting during it. Category durations remain per attributed slice.
    if (supported.size === 0) return;
    counts.set('known_s', (counts.get('known_s') ?? 0) + duration);
    if (supported.size > 1) counts.set('overlap_s', (counts.get('overlap_s') ?? 0) + duration);
    for (const partyId of supportedPartyIds) sampledParties.add(partyId);
    counts.set('sample_size', sampledParties.size);
    for (const [kind, values] of supported) {
      counts.set(kind, (counts.get(kind) ?? 0) + duration);
      const ids = categoryEvidence.get(kind) ?? new Set();
      for (const id of values.evidence_ids) ids.add(id);
      categoryEvidence.set(kind, ids);
      for (const source of values.sources) sourceSet.add(source);
    }
  }

  // Events before the window and events exactly at its start establish the first state.
  while (cursor < timeline.length && timeline[cursor].time <= from) apply(timeline[cursor++].event);
  const boundaries = new Set([to]);
  for (const entry of timeline) {
    if (entry.time > from && entry.time <= to) boundaries.add(entry.time);
    if (TABLE_EVENT_TYPES.has(entry.event.type)) {
      const projection = tableFromEvent(entry.event);
      const expiresAt = projection?.observed_at_video_s + 15;
      if (expiresAt > from && expiresAt <= to) boundaries.add(expiresAt);
    }
  }
  let position = from;
  for (const time of [...boundaries].sort((a, b) => a - b)) {
    measure(time - position, position);
    position = time;
    while (cursor < timeline.length && timeline[cursor].time === time) apply(timeline[cursor++].event);
  }

  const denominator = to - from;
  const known = Math.min(denominator, counts.get('known_s') ?? 0);
  const unknown = Math.max(0, denominator - known);
  const observedKinds = ['reset_delay', 'ready_not_seated', 'table_mix_mismatch', 'capacity_occupied'];
  const constraints = observedKinds
    .filter(kind => (counts.get(kind) ?? 0) > 0)
    .map(kind => ({
      kind,
      evidence_ids: [...(categoryEvidence.get(kind) ?? [])].sort(),
      observed_delay_s: counts.get(kind),
    }));
  const sampleSize = counts.get('sample_size') ?? 0;
  const sufficientlyCovered = sampleSize >= 3 && known > 0 &&
    known / Math.max(denominator, 1) >= 0.25 && constraints.length > 0;
  if (!sufficientlyCovered) {
    constraints.splice(0, constraints.length, { kind: 'insufficient_evidence', evidence_ids: [] });
  }
  const layoutEvidence = counts.get('table_mix_mismatch') ?? 0;
  const nextAction = sufficientlyCovered
    ? layoutEvidence > 0
      ? 'Collect more service periods with this party-size demand, then evaluate the table mix before changing the layout.'
      : 'Review the observed service constraint with the floor team and compare it across additional service periods.'
    : 'Observe additional service periods with fresh table evidence and recorded waiting-party changes before choosing an operational change.';
  const status = sufficientlyCovered ? 'available' : 'insufficient_evidence';
  const coverage = {
    denominator_s: denominator,
    known_s: known,
    // Seconds with two or more constraints. Category durations are not additive.
    overlap_s: counts.get('overlap_s') ?? 0,
    unknown_s: unknown,
    sample_size: sampleSize,
    unit: 'source_seconds',
    sources: [...sourceSet].sort(),
  };
  const summaryBody = {
    status,
    window: { from_video_s: from, to_video_s: to },
    coverage,
    constraints,
    next_action: nextAction,
  };
  const summaryId = stableId({ session_id: state.session_id, summary: summaryBody });
  return {
    session_id: state.session_id,
    command_id: `cmd_${summaryId}`,
    summary_id: summaryId,
    ...summaryBody,
  };
}

export function publishOwnerSummary(client, input) {
  const summary = buildOwnerSummary(input);
  return client.write('/owner/summary', summary);
}
