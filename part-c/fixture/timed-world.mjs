import { fixtureInputs, world } from './inputs.mjs';

export async function startTimedWorld(client, label, {available = true, resetUnderway = false} = {}) {
  const inputs = fixtureInputs(client);
  const {table_id: tableId, start, cue, ready} = world.timed;
  await inputs.start(label);
  await inputs.staff(world.staff.aisha, available);
  if (resetUnderway) await inputs.observe(tableId, start.time, 'vacant', 'needs_clearing');
  else await inputs.observe(tableId, start.time, start.occupancy, start.readiness);
  return {
    inputs,
    cue: fields => inputs.cue(tableId, cue.time, fields),
    ready: () => inputs.observe(tableId, ready.time, ready.occupancy, ready.readiness),
  };
}

export async function readHistory(client, sessionId) {
  const history = [];
  let cursor = 0;
  while (true) {
    const {events} = await client.events(sessionId, cursor);
    history.push(...events);
    if (events.length < 100) return history;
    cursor = events.at(-1).cursor;
  }
}
