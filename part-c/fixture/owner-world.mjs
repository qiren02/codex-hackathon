import { fixtureInputs } from './inputs.mjs';
import { readHistory } from './timed-world.mjs';

export async function ownerWorld(client, {sparse = false} = {}) {
  const inputs = fixtureInputs(client);
  await inputs.start(sparse ? 'O1 fixture · insufficient evidence' : 'O1 fixture · seating constraints', true);
  const advance = time => inputs.write('/observations', {kind: 'heartbeat', playback: 'playing', video_time_s: time});
  const addParty = size => inputs.write('/host/parties', {size, status: 'waiting', source: 'fixture'});
  const removeParty = (party_id, size) => inputs.write('/host/parties', {party_id, size, status: 'left', source: 'fixture'});

  if (sparse) {
    await addParty(4);
    await advance(10);
  } else {
    await inputs.observe('tbl_01', 0, 'vacant', 'needs_clearing');
    await inputs.observe('tbl_02', 0, 'occupied', 'unknown');
    await inputs.observe('tbl_03', 0, 'occupied', 'unknown');
    await inputs.observe('tbl_04', 0, 'occupied', 'unknown');
    const reset = await addParty(2);
    await inputs.refresh(5);
    await inputs.observe('tbl_01', 6, 'vacant', 'ready');
    await advance(10);
    await removeParty(reset.party_id, 2);
    const occupied = await addParty(4);
    await inputs.refresh(14);
    await removeParty(occupied.party_id, 4);
    const largerParty = await addParty(6);
    await inputs.refresh(20);
    await removeParty(largerParty.party_id, 6);
    await advance(24);
  }
  const state = await client.state();
  return {state, events: await readHistory(client, state.session_id)};
}
