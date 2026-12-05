export class StateHttpError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} returned HTTP ${status}`);
    this.name = 'StateHttpError';
    this.status = status;
    this.body = body;
  }
}

export class StateClient {
  #baseUrl;
  #fetch;
  #timeoutMs;

  constructor(baseUrl, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
    this.#baseUrl = baseUrl;
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
  }

  state() {
    return this.#request('GET', '/state');
  }

  events(sessionId, after, limit = 100) {
    const query = new URLSearchParams({ session_id: sessionId, after, limit });
    return this.#request('GET', `/events?${query}`);
  }

  async history(sessionId) {
    const history = [];
    let cursor = 0;
    while (true) {
      const page = await this.events(sessionId, cursor);
      const events = Array.isArray(page) ? page : page.events;
      if (!events.length) return history;
      const nextCursor = events.at(-1).cursor;
      if (!Number.isSafeInteger(nextCursor) || nextCursor <= cursor) {
        throw new Error('State service history cursor did not advance.');
      }
      history.push(...events);
      if (events.length < 100) return history;
      cursor = nextCursor;
    }
  }

  evidence(id, { signal } = {}) {
    return this.#request('GET', `/evidence/${encodeURIComponent(id)}`, { signal });
  }

  write(path, body) {
    return this.#request('POST', path, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async #request(method, path, options) {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    const response = await this.#fetch(new URL(path, this.#baseUrl), { method, ...options, signal });
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch (error) {
        if (response.ok) throw error;
        body = text;
      }
    }
    if (!response.ok) throw new StateHttpError(method, path, response.status, body);
    return body;
  }
}
