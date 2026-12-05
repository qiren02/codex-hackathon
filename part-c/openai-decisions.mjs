const endpoint = 'https://api.openai.com/v1/decisions';
const supportedModel = 'gpt-6-luna';
const choiceToken = /^(?:[a-z]+(?:_[a-z]+)*|order:cnd_[a-z0-9_]+(?:,cnd_[a-z0-9_]+)*)$/;

function rankingChoices(options, {candidates = [], tables = []}) {
  const descriptions = new Map(candidates.map(candidate => {
    const table = tables.find(item => item.table_id === candidate.table_id);
    const seats = table ? `, ${table.capacity} seats` : '';
    const work = candidate.task_type === 'clear_table' ? 'clearing' : 'pending work';
    const age = Number.isFinite(candidate.created_video_s) ? `, pending since source second ${candidate.created_video_s}` : '';
    return [candidate.candidate_id, `${work} at ${candidate.table_id} (${candidate.candidate_id}${seats}${age})`];
  }));
  return options.map(value => {
    if (value === 'abstain') return {value, description: 'Do not publish a ranking when the supplied facts cannot support an order.'};
    const order = value.slice('order:'.length).split(',');
    const work = order.map(id => descriptions.get(id) ?? id).join(', then ');
    return {value, description: `Prioritize ${work}.`};
  });
}

function partySeating({waiting_parties = [], tables = []}) {
  const readyTables = tables.filter(table => table.occupancy === 'vacant' &&
    table.readiness === 'ready' && table.evidence_current);
  return waiting_parties.map(({size}) => ({
    size,
    ready_alternatives: readyTables.filter(table => table.capacity >= size)
      .map(({table_id, capacity}) => ({table_id, capacity})),
  }));
}

function decisionRequest(kind, options, facts) {
  if (kind === 'timed_check') {
    const {cue, table} = facts;
    const seatedRemaining = cue?.detections?.seated_remaining ?? cue?.detections?.seated_count;
    return {
      name: 'next_action',
      instructions: 'Request a neutral readiness check only when the usable cue supports all guests having left. Confidence measures how strongly the cue supports departure. Zero seated guests can also mean a brief absence. Wait when confidence makes departure uncertain, guests may return, or the table is already ready.',
      choices: options.map(value => ({
        value,
        description: value === 'check_readiness'
          ? 'Ask an eligible server to check readiness when the cue provides strong evidence of a complete departure.'
          : 'Make no request if complete departure is uncertain, even when zero guests are seated, or the table is already ready.',
      })),
      data: {
        cue: {
          visibility: cue?.visibility,
          confidence: cue?.confidence,
          complete_departure: cue?.detections?.complete_departure,
          seated_remaining: seatedRemaining,
        },
        table: {occupancy: table?.occupancy, readiness: table?.readiness},
      },
    };
  }
  if (kind !== 'ranking') throw new TypeError('Unsupported Part C decision kind.');
  return {
    name: 'ranking_order',
    instructions: 'Select an order for all pending work. Each waiting party has a ready_alternatives list of vacant, ready tables with current evidence and enough seats. Only a party with an empty list can increase the priority of clearing a table that fits it. If every waiting party has a ready alternative or nobody is waiting, put the oldest work first (lowest created_video_s), regardless of table capacity. Abstain if the facts cannot support an order.',
    choices: rankingChoices(options, facts),
    data: {
      candidates: (facts.candidates ?? []).map(({candidate_id, table_id, task_type, created_video_s}) =>
        ({candidate_id, table_id, task_type, created_video_s})),
      waiting_parties: partySeating(facts),
      tables: (facts.tables ?? []).map(({table_id, capacity, occupancy, readiness, evidence_current}) =>
        ({table_id, capacity, occupancy, readiness, evidence_current})),
      eligible_server_count: (facts.staff ?? []).filter(person => person.role === 'server' && person.eligible_for_new_task).length,
    },
  };
}

function reasonFor(kind, choice, data) {
  if (kind === 'ranking') {
    return choice === 'abstain'
      ? 'The ranking decision abstained on the supplied candidate, demand and capacity facts.'
      : 'Selected an order from the supplied pending work using waiting demand and ready table capacity.';
  }
  if (choice === 'wait') return 'Available table and departure facts did not support a readiness check.';
  return data.cue.seated_remaining === 0
    ? 'The departure cue reports zero seated guests. Check table readiness.'
    : 'The departure cue supports a neutral table readiness check.';
}

function invalidOutput(choice, apiKey) {
  const error = Object.assign(new Error('OpenAI Decisions returned an invalid named choice.'), {code: 'invalid_output'});
  if (typeof choice === 'string' && choice.length <= 128 && choiceToken.test(choice) &&
      !choice.startsWith('sk_') && !choice.includes(apiKey)) {
    error.rawResponse = {choice};
  }
  return error;
}

export function createModel({model = supportedModel, env = process.env, fetchImpl = fetch} = {}) {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error('Set OPENAI_API_KEY in the environment before using the Decisions adapter.');
  if (model !== supportedModel) throw new Error(`The Decisions adapter requires ${supportedModel}.`);

  return {
    source: 'openai_decisions',
    async choose({kind, options, facts, signal}) {
      signal?.throwIfAborted();
      if (kind === 'timed_check' && facts.mode === 'replay') {
        return {refusal: 'Replay readiness checks require an approved evidence crop integration.'};
      }

      const {name, instructions, choices, data} = decisionRequest(kind, options, facts);
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({
          model,
          input: [{role: 'user', content: [{type: 'input_json', data}]}],
          questions: [{type: 'choice', name, instructions, choices}],
        }),
        signal,
      });
      signal?.throwIfAborted();
      if (!response.ok) throw new Error(`OpenAI Decisions request failed (HTTP ${response.status}).`);

      let result;
      try {
        result = await response.json();
      } catch {
        signal?.throwIfAborted();
        throw invalidOutput();
      }
      signal?.throwIfAborted();
      const item = result?.answers?.length === 1 && Array.isArray(result.answers) ? result.answers[0] : null;
      if (item?.name === name && item.type === 'refusal') {
        return {refusal: 'OpenAI Decisions declined to answer the question.'};
      }
      if (item?.name !== name || item.type !== 'choice') {
        throw invalidOutput();
      }
      if (!options.includes(item.choice)) throw invalidOutput(item.choice, apiKey);
      return {choice: item.choice, reason: reasonFor(kind, item.choice, data)};
    },
  };
}
