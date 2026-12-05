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

  constructor(baseUrl, { fetchImpl = fetch } = {}) {
    this.#baseUrl = baseUrl;
    this.#fetch = fetchImpl;
  }

  state() {
    return this.#request('GET', '/state');
  }

  events(sessionId, after, limit = 100) {
    const query = new URLSearchParams({ session_id: sessionId, after, limit });
    return this.#request('GET', `/events?${query}`);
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
    const response = await this.#fetch(new URL(path, this.#baseUrl), { method, ...options });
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
