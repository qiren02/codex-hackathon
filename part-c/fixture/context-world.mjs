import { fixtureInputs, world } from './inputs.mjs';

export async function contextWorld(client, {alternativeReady = false} = {}) {
  const inputs = fixtureInputs(client);
  const context = world.context;
  await inputs.start(alternativeReady ? 'F1b fixture · ready alternative' : 'F1 fixture · contextual operations', true);
  await inputs.staff(world.staff.aisha, true);
  await inputs.staff(world.staff.ben, false);
  for (const [tableId, [occupancy, readiness]] of Object.entries(context.initial)) {
    const alternative = alternativeReady && context.f1b_readiness[tableId];
    await inputs.observe(tableId, 0, occupancy, alternative || readiness);
  }

  const markClearing = async tableId => {
    const time = context.clearing[tableId];
    await inputs.refresh(time);
    await inputs.observe(tableId, time, 'vacant', 'needs_clearing');
  };
  const addDemand = async () => {
    await inputs.refresh(context.waiting_party.time);
    await inputs.write('/host/parties', {size: context.waiting_party.size, status: 'waiting', source: 'fixture'});
  };
  const release = async () => {
    await inputs.refresh(context.release_time);
    await inputs.write('/dispatch/hold', {hold: false, reason: 'Fixture operator released dispatch'});
  };
  const makeBenAvailable = async () => {
    await inputs.refresh(context.ben_available_time);
    await inputs.write(`/staff/${world.staff.ben.staff_id}/availability`, {available: true});
  };
  const observeReady = async tableId => inputs.observe(tableId, context.ready_time, 'vacant', 'ready');

  return {inputs, markClearing, addDemand, release, makeBenAvailable, observeReady};
}
