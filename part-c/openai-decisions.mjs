const endpoint = 'https://api.openai.com/v1/decisions';
const supportedModel = 'gpt-6-luna';

function decisionRequest(kind, options, facts) {
  if (kind === 'timed_check') {
    const {cue, table} = facts;
    const seatedRemaining = cue?.detections?.seated_remaining ?? cue?.detections?.seated_count;
    return {
      name: 'next_action',
      instructions: 'Request a neutral readiness check only when the facts support a complete departure. Wait when the evidence is uncertain or the table is already ready.',
      choices: options.map(value => ({
        value,
        description: value === 'check_readiness'
          ? 'Ask an eligible server to check readiness after a supported departure.'
          : 'Make no request while the current facts do not support a readiness check.',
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
    instructions: 'Rank all pending candidates. Prioritize clearing a suitable table when a waiting party cannot use any ready alternative. Otherwise prefer older pending work. Choose abstain if the facts do not support a ranking.',
    choices: options.map(value => ({
      value,
      description: value === 'abstain' ? 'Do not publish a ranking.' : `Evaluate this order from highest to lowest priority: ${value.slice('order:'.length)}.`,
    })),
    data: {
      candidates: (facts.candidates ?? []).map(({candidate_id, table_id, task_type, created_video_s}) =>
        ({candidate_id, table_id, task_type, created_video_s})),
      waiting_party_sizes: (facts.waiting_parties ?? []).map(party => party.size),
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

function invalidOutput() {
  return Object.assign(new Error('OpenAI Decisions returned an invalid named choice.'), {code: 'invalid_output'});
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
      if (item?.name !== name || item.type !== 'choice' || !options.includes(item.choice)) {
        throw invalidOutput();
      }
      return {choice: item.choice, reason: reasonFor(kind, item.choice, data)};
    },
  };
}
