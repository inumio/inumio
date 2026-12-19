import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import { ENV_BACKED, SECTIONS, SETTINGS, SETTINGS_BY_ID, SettingsReader } from '../src/ai/settings.js';
import { buildChatRequest, resolveSampler, unknownParams } from '../src/ai/sampling.js';
import { splitReply, askEngine } from '../src/ai/engine.js';
import {
  SEARCH_ANSWER_NOW,
  SEARCH_TOOL_NAME,
  clampLoopCap,
  runSearchLoop,
  searchAvailable,
  searchBlock,
  searchContext,
  searchToolSpec,
  searchWeb,
  sourceList,
} from '../src/ai/search.js';
import { isAddressToken, isBotMentioned, messageAddressee, quietHoursAt, stripCode } from '../src/ai/gate.js';
import { roomMessages } from '../src/ai/context.js';
import {
  assistantReplyNames,
  assistantSystemPrompt,
  stripSpeakerPrefix,
} from '../src/ai/prompt.js';
import { allowRate, resetRateLimits } from '../src/ai/rate.js';
import { withEngineSlot } from '../src/ai/queue.js';
import { validateAiField } from '../src/ai/validate.js';
import { runtimeAiConfig } from '../src/ai/store.js';
import type { Message } from '../src/shared/types.js';

test('the settings surface keeps the app contract', async () => {
  assert.equal(SETTINGS.length, 48);
  assert.equal(SECTIONS.length, 9);
  assert.equal(SETTINGS_BY_ID.AI_Enabled?.defaultValue, false);
  assert.equal(SETTINGS_BY_ID.AI_Base_URL?.defaultValue, '');
  assert.equal(SETTINGS_BY_ID.AI_Image_Base_URL?.defaultValue, '');
  assert.equal(SETTINGS_BY_ID.AI_Model?.defaultValue, '');
  assert.equal(SETTINGS_BY_ID.AI_Bot_Display_Name?.defaultValue, 'Inumio');
  assert.equal(SETTINGS_BY_ID.AI_Reply_Mode, undefined);
  assert.equal(SETTINGS_BY_ID.AI_Debug, undefined);
  assert.equal(SETTINGS_BY_ID.AI_Avatar_Max_Bytes, undefined);
  assert.deepEqual(SETTINGS_BY_ID.AI_Search_Provider?.values, ['tavily']);
  assert.equal(SETTINGS_BY_ID.AI_Vision_Token_Allowance?.defaultValue, 1200);
  assert.deepEqual(Object.keys(ENV_BACKED).sort(), [
    'AI_API_Key',
    'AI_MCP_Token',
    'AI_Model',
    'AI_Search_API_Key',
  ]);
  assert.equal(ENV_BACKED.AI_API_Key, 'AI_ENGINE_KEY');
  const timezone = SETTINGS_BY_ID.AI_Timezone;
  assert.equal(timezone?.type, 'select');
  assert.ok(timezone?.values?.includes('UTC'));
  assert.ok(timezone?.values?.includes('America/Los_Angeles'));
  assert.ok((timezone?.values?.length ?? 0) > 400);

  const reader = new SettingsReader({
    get: (id) => (id === 'AI_API_Key' ? 'stored-key' : SETTINGS_BY_ID[id]?.defaultValue),
    env: (name) => (name === 'AI_ENGINE_KEY' ? 'env-key' : undefined),
  });
  assert.equal(await reader.getString('AI_API_Key'), 'env-key');
  assert.equal(await reader.getString('AI_Model'), '');
  const probes = await reader.describeEnvBacked();
  assert.equal(probes.find((probe) => probe.id === 'AI_API_Key')?.state, 'set');

  const sampler = await resolveSampler(reader);
  assert.deepEqual(sampler, {
    temperature: 1,
    top_p: 0.95,
    top_k: 20,
    min_p: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
  });
  const body = buildChatRequest({
    messages: [{ role: 'user', content: 'hi' }],
    model: 'test-model',
    sampler,
    maxTokens: 1,
    ceiling: 8192,
    reasoningEffort: 'default',
  });
  assert.equal(body.max_tokens, 512);
  assert.equal('reasoning_effort' in body, false);
  assert.deepEqual(unknownParams(body), []);
  assert.deepEqual(splitReply('one two three', 7), ['one two', 'three']);
});

async function mockEngine(reply = 'acme ready'): Promise<{
  baseUrl: string;
  requests: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        requests.push({ ...body, authorization: req.headers.authorization });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: reply }, finish_reason: 'stop' }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test('the AI ask lane talks to the engine and posts as the bot', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  await makeUser(context, 'root', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  const adminSession = await login(context, 'root');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const status = await request(context, '/api/ai/status', { cookie: session.cookie });
  assert.equal(status.status, 200);
  const statusBody = status.body as {
    status: {
      enabled: boolean;
      model: string;
      baseUrl?: string;
      imageBaseUrl?: string;
      engine: { reachable: boolean; models?: string[] };
    };
  };
  assert.equal(statusBody.status.enabled, true);
  assert.equal(statusBody.status.engine.reachable, true);
  assert.equal(statusBody.status.model, 'test-model');
  assert.equal(statusBody.status.engine.models, undefined);
  assert.equal(statusBody.status.baseUrl, undefined);
  assert.equal(statusBody.status.imageBaseUrl, undefined);

  const adminStatus = await request(context, '/api/admin/ai/status', {
    cookie: adminSession.cookie,
  });
  assert.equal(adminStatus.status, 200);
  const adminBody = adminStatus.body as {
    status: { baseUrl: string; imageBaseUrl: string; engine: { models: string[] } };
  };
  assert.equal(adminBody.status.baseUrl, engine.baseUrl);
  assert.equal(adminBody.status.imageBaseUrl, 'http://127.0.0.1:1');
  assert.deepEqual(adminBody.status.engine.models, ['test-model']);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'Reply with exactly: acme ready' },
  });
  assert.equal(asked.status, 200);
  const askedBody = asked.body as { model: string; messages: Message[] };
  assert.equal(askedBody.model, 'test-model');
  assert.equal(askedBody.messages.length, 2);
  assert.equal(askedBody.messages[0]?.author.username, 'alice');
  assert.equal(askedBody.messages[1]?.author.username, 'inumio');
  assert.equal(askedBody.messages[1]?.body, 'acme ready');
  assert.equal(JSON.stringify(asked.body).includes('test-key'), false);

  assert.equal(engine.requests.length, 1);
  const payload = engine.requests[0]!;
  assert.equal(payload.authorization, 'Bearer test-key');
  assert.equal(payload.model, 'test-model');
  assert.ok(Array.isArray(payload.messages));

  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  assert.equal(
    (history.body as { messages: Message[] }).messages.some(
      (message) => message.author.username === 'inumio' && message.body === 'acme ready',
    ),
    true,
  );
});

test('a reply is stored without the bot name when the engine prefixes it', async (t) => {
  const engine = await mockEngine('Inumio: inumio: acme ready');
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  // The mention lane is the conversational path; its reply must not repeat the name.
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio hello' },
  });
  assert.equal(posted.status, 201);
  const mentioned = await waitForBot(context, session.cookie, room.id);
  assert.ok(mentioned, 'the mention hook did not answer');
  assert.equal(mentioned.body, 'acme ready');

  // The /ai ask lane takes the same context and the same cleanup.
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'and again' },
  });
  assert.equal(asked.status, 200);
  const askedBody = asked.body as { messages: Message[] };
  assert.equal(askedBody.messages[1]?.body, 'acme ready');

  const system = (engine.requests[0]?.messages as Array<{ role: string; content: unknown }>).find(
    (turn) => turn.role === 'system',
  );
  assert.match(String(system?.content), /never start with your own name/);
});

test('A6: messages written by an AI lane notify the room like a typed message', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'what is in the crate' },
  });
  assert.equal(asked.status, 200);

  async function recent(cookie: string): Promise<string[]> {
    const response = await request(context, '/api/notifications', { cookie });
    assert.equal(response.status, 200);
    const body = response.body as {
      recent: Array<{ authorName: string; excerpt: string; reason: string }>;
    };
    return body.recent.map((entry) => `${entry.authorName}: ${entry.excerpt}`).sort();
  }

  // The ask lane inserts two messages — the prompt and the bot reply — and both used to be
  // broadcast without ever reaching decideMessageNotification.
  assert.deepEqual(await recent(bobSession.cookie), [
    'Alice: what is in the crate',
    'Inumio: acme ready',
  ]);
  assert.deepEqual(
    await recent(aliceSession.cookie),
    ['Inumio: acme ready'],
    'the asker is told about the reply, never about their own prompt',
  );
});

test('an engine image-load rejection retries once without images and still answers', async () => {
  const bodies: Array<Record<string, any>> = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>;
    bodies.push(body);
    const hasImage = (body.messages as Array<{ content?: unknown }>).some(
      (message) => Array.isArray(message.content) && message.content.some((part: { type?: string }) => part.type === 'image_url'),
    );
    if (hasImage) {
      return jsonResponse(
        { error: { code: 400, message: 'Failed to load image or audio file', type: 'invalid_request_error' } },
        400,
      );
    }
    return jsonResponse(answerTurn('The image could not be loaded.'));
  };
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: '',
    searchEnabled: false,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  const answer = await askEngine(
    config,
    [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'admin: describe this' },
          { type: 'text', text: 'Image 1 — broken.webp' },
          { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAAA' } },
        ],
      },
    ],
    { fetchImpl: fakeFetch },
  );
  assert.equal(answer.content, 'The image could not be loaded.');
  assert.equal(bodies.length, 2, 'the image-load failure gets one retry');
  const second = JSON.stringify(bodies[1]);
  assert.equal(second.includes('image_url'), false);
  assert.equal(second.includes('Image 1'), false, 'the matching image label is dropped too');
});

test('the AI ask lane refuses while the master switch is off', async (t) => {
  const context = await createTestApp({
    ai: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:1',
      apiKey: '',
      model: '',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(() => destroyTestApp(context));
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(asked.status, 503);
});


test('the Tavily adapter sends the key and never returns it', async () => {
  let authorization = '';
  let body: Record<string, unknown> = {};
  const fakeFetch: typeof fetch = async (_url, init) => {
    authorization = String((init?.headers as Record<string, string>)?.Authorization ?? '');
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        results: [
          { title: 'Acme', url: 'https://example.test/acme', content: 'A chat app.' },
          { title: 'No URL', content: 'ignored' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  const config = {
    enabled: true,
    baseUrl: 'http://127.0.0.1:1/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: 'tavily-test-key',
    searchEnabled: true,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  const found = await searchWeb(config, 'acme', 5, fakeFetch);
  assert.equal(authorization, 'Bearer tavily-test-key');
  assert.equal(body.query, 'acme');
  assert.equal(found.results.length, 1);
  assert.equal(JSON.stringify(found).includes('tavily-test-key'), false);
  assert.match(searchContext(found.results), /https:\/\/example.test\/acme/);
  assert.match(sourceList(found.results), /\[Acme\]\(https:\/\/example.test\/acme\)/);
});

/** The shape a tool-call turn arrives in, as the live engine sends it. */
function toolCallTurn(query: string): Record<string, unknown> {
  return {
    choices: [
      {
        message: {
          content: '',
          tool_calls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: SEARCH_TOOL_NAME, arguments: JSON.stringify({ query }) },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
  };
}

function answerTurn(content: string): Record<string, unknown> {
  return { choices: [{ message: { content }, finish_reason: 'stop' }] };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('a tool-call turn is not an empty answer, and the request carries the declaration', async () => {
  const bodies: Array<Record<string, any>> = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, any>);
    return jsonResponse(toolCallTurn('acme'));
  };
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: 'tavily-test-key',
    searchEnabled: true,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  const answer = await askEngine(config, [{ role: 'user', content: 'look it up' }], {
    tools: searchToolSpec(),
    fetchImpl: fakeFetch,
  });
  assert.equal(bodies[0]?.tools?.[0]?.function?.name, SEARCH_TOOL_NAME);
  assert.equal(answer.content, '');
  assert.deepEqual(answer.toolCalls, [
    { id: 'call-1', name: SEARCH_TOOL_NAME, arguments: '{"query":"acme"}' },
  ]);
  assert.equal(searchAvailable(config), true);
  assert.equal(searchAvailable({ ...config, searchKey: '' }), false);
  assert.equal(clampLoopCap(0), 1);
  assert.equal(clampLoopCap(100), 5);
});

test('the search loop searches once, hands the model a fenced result, and answers', async () => {
  const engineBodies: Array<Record<string, any>> = [];
  const searchBodies: Array<Record<string, any>> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.tavily.com/search') {
      searchBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, any>);
      return jsonResponse({
        results: [{ title: 'Acme', url: 'https://example.test/acme', content: 'A chat app.' }],
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>;
    engineBodies.push(body);
    const sawToolResult = (body.messages as Array<{ role: string }>).some(
      (message) => message.role === 'tool',
    );
    return jsonResponse(
      sawToolResult
        ? answerTurn('Acme is a chat workspace [1](https://example.test/acme).')
        : toolCallTurn('what is acme'),
    );
  };
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: 'tavily-test-key',
    searchEnabled: true,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  const result = await runSearchLoop(config, [{ role: 'user', content: 'what is acme?' }], {
    fetchImpl: fakeFetch,
  });

  assert.equal(result.searches, 1);
  assert.equal(result.results, 1);
  assert.equal(result.stopped, 'searched');
  assert.match(result.content, /example\.test\/acme/);
  assert.equal(searchBodies.length, 1);
  assert.equal(searchBodies[0]?.query, 'what is acme');
  assert.equal(engineBodies.length, 2);
  assert.equal(engineBodies[0]?.tools?.[0]?.function?.name, SEARCH_TOOL_NAME);
  const second = engineBodies[1]?.messages as Array<Record<string, any>>;
  const assistant = second.find((message) => message.role === 'assistant');
  const tool = second.find((message) => message.role === 'tool');
  assert.equal(assistant?.tool_calls?.[0]?.id, 'call-1');
  assert.equal(tool?.tool_call_id, 'call-1');
  assert.match(String(tool?.content), /begin search results/);
  assert.match(String(tool?.content), /https:\/\/example\.test\/acme/);
  assert.equal(JSON.stringify(engineBodies).includes('tavily-test-key'), false);
  // The system turn says the tool exists without claiming a search already happened.
  const system = second.find((message) => message.role === 'system');
  assert.match(String(system?.content), /web_search tool/);
  assert.match(searchBlock([{ title: 't', url: 'u', content: 'c' }]), /begin search results/);
});

test('the search loop stops at the cap and answers with the tool dropped', async () => {
  const engineBodies: Array<Record<string, any>> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.tavily.com/search') {
      return jsonResponse({
        results: [{ title: 'Acme', url: 'https://example.test/acme', content: 'A chat app.' }],
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>;
    engineBodies.push(body);
    return jsonResponse(body.tools ? toolCallTurn('acme again') : answerTurn('Done searching.'));
  };
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: 'tavily-test-key',
    searchEnabled: true,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  const result = await runSearchLoop(config, [{ role: 'user', content: 'tell me' }], {
    loopCap: 2,
    fetchImpl: fakeFetch,
  });

  assert.equal(result.searches, 2);
  assert.equal(result.stopped, 'cap');
  assert.equal(result.content, 'Done searching.');
  assert.equal(engineBodies.length, 3);
  assert.ok(engineBodies[0]?.tools);
  assert.ok(engineBodies[1]?.tools);
  assert.equal(engineBodies[2]?.tools, undefined);
  const lastTurns = engineBodies[2]?.messages as Array<{ role: string; content: unknown }>;
  assert.equal(
    lastTurns.some((turn) => turn.content === SEARCH_ANSWER_NOW),
    true,
  );
});

test('a search that fails with nothing in hand ends the loop instead of inventing an answer', async () => {
  let completions = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.tavily.com/search') return jsonResponse({ error: 'down' }, 500);
    completions += 1;
    return jsonResponse(toolCallTurn('acme'));
  };
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'engine-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: 'tavily-test-key',
    searchEnabled: true,
    imageBaseUrl: 'http://127.0.0.1:1',
    imageEnabled: false,
    mcpToken: '',
  };
  await assert.rejects(
    () =>
      runSearchLoop(config, [{ role: 'user', content: 'what is new?' }], {
        fetchImpl: fakeFetch,
      }),
    /web search failed: search HTTP 500/,
  );
  assert.equal(completions, 1);
});

async function mockToolEngine(): Promise<{
  baseUrl: string;
  requests: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, any>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>;
        requests.push(body);
        const sawToolResult = (body.messages as Array<{ role: string }>).some(
          (message) => message.role === 'tool',
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            sawToolResult || !body.tools
              ? answerTurn('Acme is a chat workspace [1](https://example.test/acme).')
              : toolCallTurn('what is acme'),
          ),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test('the ask and mention lanes expose web_search and post the searched answer', async (t) => {
  const engine = await mockToolEngine();
  // The reported setup: the environment has no search lane, and the operator
  // turns it on and saves the key from Admin → AI. Both lanes must read it back.
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice', { role: 'admin' });
  const askRoom = makeRoom(context, 'ask-tool', 'Ask Tool', [alice]);
  const mentionRoom = makeRoom(context, 'mention-tool', 'Mention Tool', [alice]);
  const session = await login(context, 'alice');
  const realFetch = globalThis.fetch;
  const searchAuthorizations: string[] = [];
  t.after(async () => {
    globalThis.fetch = realFetch;
    await destroyTestApp(context);
    await engine.close();
  });
  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Web_Search_Enabled: true, AI_Search_API_Key: 'tavily-lane-key' } },
  });
  assert.equal(saved.status, 200);
  assert.equal(JSON.stringify(saved.body).includes('tavily-lane-key'), false);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.tavily.com/search') {
      searchAuthorizations.push(new Headers(init?.headers).get('authorization') ?? '');
      return jsonResponse({
        results: [{ title: 'Acme', url: 'https://example.test/acme', content: 'A chat app.' }],
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: askRoom.id, prompt: 'what is acme?' },
  });
  assert.equal(asked.status, 200);
  const askedMessages = (asked.body as { messages: Message[] }).messages;
  assert.match(askedMessages.at(-1)?.body ?? '', /example\.test\/acme/);
  assert.equal(searchAuthorizations[0], 'Bearer tavily-lane-key');
  assert.equal(engine.requests[0]?.tools?.[0]?.function?.name, SEARCH_TOOL_NAME);

  const posted = await request(context, `/api/rooms/${mentionRoom.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio what is acme?' },
  });
  assert.equal(posted.status, 201);
  const reply = await waitForBot(context, session.cookie, mentionRoom.id);
  assert.ok(reply, 'the bot did not answer the mention');
  assert.match(reply.body, /example\.test\/acme/);
  assert.equal(searchAuthorizations.length, 2);
  assert.equal(
    engine.requests.slice(1).some((body) => Array.isArray(body.tools) && body.tools.length > 0),
    true,
  );
  assert.equal(JSON.stringify(engine.requests).includes('tavily-lane-key'), false);
});


async function mockComfy(): Promise<{
  baseUrl: string;
  prompts: Array<Record<string, any>>;
  close: () => Promise<void>;
}> {
  const prompts: Array<Record<string, any>> = [];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==',
    'base64',
  );
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/prompt') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>;
        prompts.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'job-1' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/history/job-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            'job-1': {
              status: { status_str: 'success' },
              outputs: { '8': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
            },
          }),
        );
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/view')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    prompts,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test('the image lane queues the pinned workflow and attaches the PNG', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: comfy.baseUrl,
      imageEnabled: true,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });

  const posted = await request(context, '/api/ai/image', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'a lighthouse on a rocky island' },
  });
  assert.equal(posted.status, 200);
  const body = posted.body as { seed: number; messages: Message[]; attachment: { id: string; url: string } };
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[1]?.author.username, 'inumio');
  assert.ok(body.messages[1]?.attachment);
  assert.equal(body.messages[1]?.attachment?.mime, 'image/png');

  assert.equal(comfy.prompts.length, 1);
  const graph = comfy.prompts[0]?.prompt as Record<string, any>;
  assert.equal(graph['3'].inputs.text, 'a lighthouse on a rocky island');
  assert.equal(typeof graph['6'].inputs.seed, 'number');
  assert.ok(graph['6'].inputs.seed >= 0 && graph['6'].inputs.seed <= 2147483647);

  const file = await fetch(`${context.baseUrl}${body.attachment.url}`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});


test('the image lane follows AI_Image_Enabled and AI_Image_Base_URL saved in Admin → AI', async (t) => {
  const comfy = await mockComfy();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      // The env-facing config is off and points nowhere; only the settings page can
      // turn this lane on, which is the reported bug.
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });

  const off = await request(context, '/api/ai/image', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'a red apple' },
  });
  assert.equal(off.status, 503);

  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Image_Enabled: true, AI_Image_Base_URL: comfy.baseUrl } },
  });
  assert.equal(saved.status, 200);

  const status = await request(context, '/api/ai/status', { cookie: session.cookie });
  assert.equal((status.body as { status: { imageEnabled: boolean } }).status.imageEnabled, true);

  const posted = await request(context, '/api/ai/image', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'a red apple' },
  });
  assert.equal(posted.status, 200);
  assert.equal(comfy.prompts.length, 1);
  const body = posted.body as { messages: Message[] };
  assert.equal(body.messages[1]?.attachment?.mime, 'image/png');
});


test('a room @mention gets a bot reply, and a plain message does not', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio reply with L3-MENTION-OK' },
  });
  assert.equal(posted.status, 201);
  let botMessage: Message | undefined;
  for (let attempt = 0; attempt < 40 && !botMessage; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const history = await request(context, `/api/rooms/${room.id}/messages`, {
      cookie: session.cookie,
    });
    botMessage = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio',
    );
  }
  assert.ok(botMessage, 'the bot did not answer the mention');
  assert.equal(botMessage.body, 'acme ready');
  assert.equal(engine.requests.length, 1);

  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'just a normal room message' },
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(engine.requests.length, 1);
});


test('a leading @mention of another person silences the bot even in a gateless room', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const gateless = await request(context, `/api/rooms/${room.id}/ai`, {
    method: 'PATCH',
    cookie: session.cookie,
    body: { enabled: true, gating: 'gateless' },
  });
  assert.equal(gateless.status, 200);

  // Both shapes must stay quiet: a later @inumio and a bare name after the other person.
  for (const body of [
    '@bob tell me the address',
    '@bob ask @inumio what the time is',
    '@bob Inumio, what is the time?',
  ]) {
    const posted = await request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie: session.cookie,
      body: { body },
    });
    assert.equal(posted.status, 201);
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(engine.requests.length, 0);
  const quietHistory = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  assert.equal(
    (quietHistory.body as { messages: Message[] }).messages.some(
      (message) => message.author.username === 'inumio',
    ),
    false,
    'the bot answered a conversation addressed to Bob',
  );

  // The same room still answers when the leading mention is the bot itself.
  const direct = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio what is the time?' },
  });
  assert.equal(direct.status, 201);
  const reply = await waitForBot(context, session.cookie, room.id);
  assert.ok(reply, 'the bot did not answer its own leading mention');
  assert.equal(engine.requests.length, 1);
  assert.match(JSON.stringify(engine.requests[0]?.messages), /what is the time\?/);
});

test('a bare bot name begins a session, and the AI is a real mention target', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  // The composer's typeahead source: room members plus the AI.
  const mentionable = await request(context, `/api/rooms/${room.id}/mentionable`, {
    cookie: aliceSession.cookie,
  });
  assert.equal(mentionable.status, 200);
  const candidates = (mentionable.body as { users: Array<{ username: string }> }).users;
  assert.deepEqual(candidates.map((user) => user.username).sort(), ['bob', 'inumio']);
  assert.equal(typeof (mentionable.body as { botId: string | null }).botId, 'string');

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'Inumio, tell me the dates of the French Revolution' },
  });
  assert.equal(posted.status, 201);
  const reply = await waitForBot(context, aliceSession.cookie, room.id);
  assert.ok(reply, 'the bot did not answer its bare name');
  assert.equal(reply.body, 'acme ready');
  assert.equal(engine.requests.length, 1);

  // @inumio is a stored mention, not only a text match, so the client can highlight it.
  const mentioned = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '@inumio and what about the Bastille?' },
  });
  assert.equal(mentioned.status, 201);
  assert.deepEqual(
    (mentioned.body as { message: Message }).message.mentions.map((mention) => mention.username),
    ['inumio'],
  );
  for (let attempt = 0; attempt < 40 && engine.requests.length < 2; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(engine.requests.length, 2);

  // The same sentence with the name inside prose must not wake it.
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'I think Inumio is neat' },
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(engine.requests.length, 2);
});

test('an @mention in the first message creates the bot row so it highlights', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const room = makeRoom(context, 'general', 'General', [alice]);
  const session = await login(context, 'alice');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  // Nothing has created the bot yet. The message route must do it before the insert,
  // because `message_mentions.user_id` is a foreign key.
  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio first message in this room' },
  });
  assert.equal(posted.status, 201);
  assert.deepEqual(
    (posted.body as { message: Message }).message.mentions.map((mention) => mention.username),
    ['inumio'],
  );
  const reply = await waitForBot(context, session.cookie, room.id);
  assert.ok(reply);
});


test('admin AI settings persist and feed the sampler and token budget', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const before = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  assert.equal(before.status, 200);
  const schema = before.body as {
    settings: Array<{ id: string; type: string; values?: string[] }>;
    values: Record<string, unknown>;
    secrets: Record<string, boolean>;
  };
  assert.equal(schema.settings.length, 48);
  assert.equal(schema.values.AI_Max_Tokens_Out, 4096);
  assert.equal('AI_API_Key' in schema.values, false);
  assert.equal(typeof schema.secrets.AI_API_Key, 'boolean');
  const timezoneField = schema.settings.find((setting) => setting.id === 'AI_Timezone');
  assert.equal(timezoneField?.type, 'select');
  assert.ok(timezoneField?.values?.includes('UTC'));
  assert.ok(timezoneField?.values?.includes('America/Los_Angeles'));

  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Sampling_Preset: 'instruct', AI_Max_Tokens_Out: 1024 } },
  });
  assert.equal(saved.status, 200);

  const invalid = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Sampling_Preset: 'nonsense' } },
  });
  assert.equal(invalid.status, 400);

  const badTemperature = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Temperature: 'hot' } },
  });
  assert.equal(badTemperature.status, 400);

  const badBudget = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Max_Tokens_Out: 999999 } },
  });
  assert.equal(badBudget.status, 400);

  const badTimezone = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Timezone: 'Not/AZone' } },
  });
  assert.equal(badTimezone.status, 400);

  const validFormats = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Temperature: '0.7', AI_Quiet_Hours: '09:00-17:00' } },
  });
  assert.equal(validFormats.status, 200);

  // A legacy alias saved before the control became a dropdown is still a real zone.
  const legacyZone = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Timezone: 'US/Pacific' } },
  });
  assert.equal(legacyZone.status, 200);

  const secret = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_MCP_Token: 'should-not-be-stored' } },
  });
  assert.equal(secret.status, 200);
  assert.deepEqual((secret.body as { ignoredSecrets: string[] }).ignoredSecrets, ['AI_MCP_Token']);
  assert.equal(JSON.stringify(secret.body).includes('should-not-be-stored'), false);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(asked.status, 200);
  const payload = engine.requests[0]!;
  assert.equal(payload.temperature, 0.7);
  assert.equal(payload.max_tokens, 1024);

  await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Rate_Limit_Per_Min: 1, AI_Rate_Limit_Per_Room_Per_Min: 1 } },
  });
  const limited = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'again' },
  });
  assert.equal(limited.status, 429);
});


test('a saved engine key is stored, masked, validated and used by the engine lanes', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'environment-fallback-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const initial = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  const initialBody = initial.body as {
    secrets: Record<string, boolean>;
    secretSources: Record<string, string>;
    secretStored: Record<string, boolean>;
  };
  assert.equal(initialBody.secrets.AI_API_Key, true);
  assert.equal(initialBody.secretSources.AI_API_Key, 'env');
  assert.equal(initialBody.secretStored.AI_API_Key, false);

  const storedKey = 'engine-stored-test-key';
  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_API_Key: storedKey } },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((saved.body as { ignoredSecrets: string[] }).ignoredSecrets, []);
  assert.equal(JSON.stringify(saved.body).includes(storedKey), false);

  const read = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  const payload = read.body as {
    values: Record<string, unknown>;
    secrets: Record<string, boolean>;
    secretSources: Record<string, string>;
    secretStored: Record<string, boolean>;
  };
  assert.equal('AI_API_Key' in payload.values, false);
  assert.equal(payload.secrets.AI_API_Key, true);
  assert.equal(payload.secretSources.AI_API_Key, 'stored');
  assert.equal(payload.secretStored.AI_API_Key, true);
  assert.equal(JSON.stringify(read.body).includes(storedKey), false);

  // The admin-saved key wins over the environment, so rotation needs no shell.
  const resolved = runtimeAiConfig(context.app.db, {
    ...context.app.config.ai,
    apiKey: 'environment-fallback-key',
  });
  assert.equal(resolved.apiKey, storedKey);

  // A blank field checks the key in force (the stored one) and never echoes it.
  const checked = await request(context, '/api/admin/ai/validate', {
    method: 'POST',
    cookie: session.cookie,
    body: { field: 'AI_API_Key' },
  });
  assert.equal(checked.status, 200);
  const check = (checked.body as { check: { verdict: string } }).check;
  assert.equal(check.verdict, 'valid');
  assert.equal(JSON.stringify(checked.body).includes(storedKey), false);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(asked.status, 200);
  assert.equal(engine.requests[0]?.authorization, `Bearer ${storedKey}`);

  // A malformed key is refused before it can reach the bearer header and leaves the
  // previously saved key untouched.
  const malformed = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_API_Key: 'not a key with spaces' } },
  });
  assert.equal(malformed.status, 400);
  assert.equal(JSON.stringify(malformed.body).includes('not a key with spaces'), false);
  assert.equal(runtimeAiConfig(context.app.db, context.app.config.ai).apiKey, storedKey);

  // Removing the saved key falls back to the environment and reports the new source.
  const cleared = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_API_Key: '' } },
  });
  assert.equal(cleared.status, 200);
  const after = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  const afterBody = after.body as {
    secrets: Record<string, boolean>;
    secretSources: Record<string, string>;
    secretStored: Record<string, boolean>;
  };
  assert.equal(afterBody.secrets.AI_API_Key, true);
  assert.equal(afterBody.secretSources.AI_API_Key, 'env');
  assert.equal(afterBody.secretStored.AI_API_Key, false);
  assert.equal(runtimeAiConfig(context.app.db, context.app.config.ai).apiKey, 'environment-fallback-key');
});


test('a saved web-search key is stored, masked, and used by the search lane', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await destroyTestApp(context);
    await engine.close();
  });
  // No key and no switch yet: the lane refuses before touching the provider.
  const off = await request(context, '/api/ai/search', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what is acme' },
  });
  assert.equal(off.status, 503);

  const savedKey = 'tavily-stored-test-key';
  const saved = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Web_Search_Enabled: true, AI_Search_API_Key: savedKey } },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((saved.body as { ignoredSecrets: string[] }).ignoredSecrets, []);
  assert.equal(JSON.stringify(saved.body).includes(savedKey), false);

  const read = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  assert.equal(read.status, 200);
  const payload = read.body as {
    values: Record<string, unknown>;
    secrets: Record<string, boolean>;
    secretSources: Record<string, string>;
    secretStored: Record<string, boolean>;
  };
  assert.equal('AI_Search_API_Key' in payload.values, false);
  assert.equal(payload.secrets.AI_Search_API_Key, true);
  assert.equal(payload.secretSources.AI_Search_API_Key, 'stored');
  assert.equal(payload.secretStored.AI_Search_API_Key, true);
  assert.equal(JSON.stringify(read.body).includes(savedKey), false);

  // The environment key wins over the saved fallback; the saved switch still applies.
  const envConfig = {
    ...context.app.config.ai,
    searchKey: 'environment-key-wins',
    searchEnabled: false,
    imageEnabled: false,
  };
  const resolved = runtimeAiConfig(context.app.db, envConfig);
  assert.equal(resolved.searchKey, 'environment-key-wins');
  assert.equal(resolved.searchEnabled, true);
  assert.equal(resolved.imageEnabled, false);

  // Intercept only the provider call; the engine and the test app stay local. The
  // request proves the stored fallback is what the Tavily adapter sends.
  const authorizations: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.tavily.com/search') {
      authorizations.push(new Headers(init?.headers).get('authorization') ?? '');
      return new Response(
        JSON.stringify({
          results: [{ title: 'Acme', url: 'https://example.test/acme', content: 'A chat app.' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const searched = await request(context, '/api/ai/search', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what is acme' },
  });
  assert.equal(searched.status, 200);
  assert.equal(authorizations.length, 1);
  assert.equal(authorizations[0], `Bearer ${savedKey}`);
  assert.deepEqual(
    (searched.body as { sources: Array<{ url: string }> }).sources.map((source) => source.url),
    ['https://example.test/acme'],
  );

  const cleared = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Search_API_Key: '' } },
  });
  assert.equal(cleared.status, 200);
  const after = await request(context, '/api/admin/ai/settings', { cookie: session.cookie });
  const afterPayload = after.body as {
    secrets: Record<string, boolean>;
    secretSources: Record<string, string>;
    secretStored: Record<string, boolean>;
  };
  assert.equal(afterPayload.secrets.AI_Search_API_Key, false);
  assert.equal(afterPayload.secretSources.AI_Search_API_Key, 'none');
  assert.equal(afterPayload.secretStored.AI_Search_API_Key, false);
});


async function waitForBot(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  roomId: string,
  timeoutMs = 3000,
): Promise<Message | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const history = await request(context, `/api/rooms/${roomId}/messages`, { cookie });
    const found = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'inumio',
    );
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

test('the room gate refuses a disabled room and applies gateless allowlist, temp and effort', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const alice = await makeUser(context, 'alice');
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [alice, bob]);
  const aliceSession = await login(context, 'alice');
  const bobSession = await login(context, 'bob');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const bobView = await request(context, `/api/rooms/${room.id}/ai`, {
    cookie: bobSession.cookie,
  });
  assert.equal(bobView.status, 200);
  assert.equal((bobView.body as { canEdit: boolean }).canEdit, false);
  assert.deepEqual((bobView.body as { members: unknown[] }).members, []);

  const forbidden = await request(context, `/api/rooms/${room.id}/ai`, {
    method: 'PATCH',
    cookie: bobSession.cookie,
    body: { enabled: false },
  });
  assert.equal(forbidden.status, 403);

  const disabled = await request(context, `/api/rooms/${room.id}/ai`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { enabled: false, gating: 'gated', allowed: [], effort: 'default', temp: null },
  });
  assert.equal(disabled.status, 200);
  assert.equal((disabled.body as { state: { enabled: boolean } }).state.enabled, false);

  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: '@inumio are you there?' },
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(engine.requests.length, 0);
  assert.equal(await waitForBot(context, aliceSession.cookie, room.id, 300), undefined);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(asked.status, 403);

  const gateless = await request(context, `/api/rooms/${room.id}/ai`, {
    method: 'PATCH',
    cookie: aliceSession.cookie,
    body: { enabled: true, gating: 'gateless', allowed: ['bob'], effort: 'high', temp: 0.5 },
  });
  assert.equal(gateless.status, 200);

  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: aliceSession.cookie,
    body: { body: 'alice is not on the allowlist' },
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(engine.requests.length, 0);

  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: 'bob is on the allowlist' },
  });
  const reply = await waitForBot(context, bobSession.cookie, room.id);
  assert.ok(reply);
  assert.equal(engine.requests.length, 1);
  const payload = engine.requests[0]!;
  assert.equal(payload.temperature, 0.5);
  assert.equal(payload.reasoning_effort, 'high');
});

test('the bot hears its bare name as well as an @mention, but not prose or code', () => {
  const bot = {
    id: 'bot',
    username: 'mybot',
    displayName: 'MyBot',
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };

  // The operator's two examples, plus the shapes that read as a vocative.
  assert.equal(isBotMentioned('MyBot, tell me the dates of the French Revolution', bot, ''), true);
  assert.equal(isBotMentioned('@MyBot tell me the dates of the French Revolution', bot, ''), true);
  assert.equal(isBotMentioned('@mybot what changed?', bot, ''), true, 'matching is case-insensitive');

  // A message that opens by addressing someone else belongs to that conversation. The bot
  // stays out of it even when it is named later, and even in a room that answers plain text.
  assert.equal(isBotMentioned('@Nora tell MyBot the address', bot, ''), false);
  assert.equal(isBotMentioned('@Nora @MyBot what is the time?', bot, ''), false);
  assert.equal(isBotMentioned('@Nora, MyBot, what is the time?', bot, ''), false);
  assert.equal(isBotMentioned('@MyBot @Nora what is the time?', bot, ''), true, 'the bot is first');
  assert.equal(messageAddressee('@Nora tell MyBot the address', bot, ''), 'other');
  assert.equal(messageAddressee('@MyBot what is the time?', bot, ''), 'bot');
  assert.equal(messageAddressee('hello @Nora', bot, ''), 'none');
  assert.equal(isBotMentioned('hey MyBot, are you there?', bot, ''), true);
  assert.equal(isBotMentioned('tell me, MyBot, the dates', bot, ''), true);
  assert.equal(isBotMentioned('MyBot', bot, ''), true, 'the whole message is the name');

  // A bare display name with a space still works, because the match is anchored.
  const spaced = { ...bot, displayName: 'My Bot' };
  assert.equal(isBotMentioned('My Bot, what is up?', spaced, ''), true);

  // Configured aliases and the name the bot speaks as are heard the same way.
  assert.equal(isBotMentioned('Assistant, summarise this', bot, 'Assistant'), true);
  assert.equal(isBotMentioned('Assistant: summarise this', bot, 'Assistant'), true);

  // The false positives that made a bare-name rule dangerous: a sentence that contains
  // the name, a name in code, and a URL.
  assert.equal(isBotMentioned('I think MyBot is neat', bot, ''), false);
  assert.equal(isBotMentioned('I am MyBot, really', bot, ''), false);
  assert.equal(isBotMentioned('MyBot tell me the dates', bot, ''), false, 'a bare name needs a vocative mark');
  assert.equal(isBotMentioned('Assistant, tell me the dates', bot, ''), false, 'a different name is not the bot');
  assert.equal(isBotMentioned('`MyBot, tell me the dates`', bot, ''), false, 'code is an example, not a prompt');
  assert.equal(isBotMentioned('https://MyBot.example/admin', bot, ''), false, 'a URL is not an address');
  assert.equal(stripCode('in`x`umio'), 'in umio', 'stripping inserts a space, not a join');
  assert.equal(isAddressToken('MyBot.example'), true);
  assert.equal(isAddressToken('MyBot,'), false, 'sentence punctuation is trimmed, so prose stays prose');
});

test('quiet hours handle same-day and overnight ranges', () => {
  const at = (iso: string): Date => new Date(iso);
  assert.equal(quietHoursAt('09:00-17:00', 'UTC', at('2026-12-13T10:00:00Z')), true);
  assert.equal(quietHoursAt('09:00-17:00', 'UTC', at('2026-12-13T18:00:00Z')), false);
  assert.equal(quietHoursAt('22:00-06:00', 'UTC', at('2026-12-13T23:00:00Z')), true);
  assert.equal(quietHoursAt('22:00-06:00', 'UTC', at('2026-12-13T05:30:00Z')), true);
  assert.equal(quietHoursAt('22:00-06:00', 'UTC', at('2026-12-13T12:00:00Z')), false);
  assert.equal(quietHoursAt('', 'UTC', at('2026-12-13T12:00:00Z')), false);
});


test('context keeps the newest messages that fit the budget', () => {
  const bot = {
    id: 'bot',
    username: 'inumio',
    displayName: 'Inumio',
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };
  const messages = Array.from({ length: 8 }, (_, index) => ({
    id: String(index),
    roomId: 'r',
    body: `message-${index} ` + 'x'.repeat(400),
    createdAt: new Date().toISOString(),
    editedAt: null,
    author: { ...bot, id: `u${index}`, username: `u${index}`, displayName: `User ${index}` },
    mentions: [],
    attachment: null,
  })) as unknown as Message[];
  const selected = roomMessages(messages, bot, 700, 100);
  assert.ok(selected.length > 0);
  const lastContent = selected[selected.length - 1]?.content;
  assert.ok(typeof lastContent === 'string' && lastContent.includes('message-7'));
  assert.ok(selected.length < messages.length);
});

test('the vision token allowance prices images in the context budget', () => {
  const bot = {
    id: 'bot',
    username: 'inumio',
    displayName: 'Inumio',
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };
  const messages = ['one', 'two'].map((body, index) => ({
    id: String(index),
    roomId: 'r',
    body,
    createdAt: new Date().toISOString(),
    editedAt: null,
    author: { ...bot, id: `u${index}`, username: `u${index}`, displayName: 'User' },
    mentions: [],
    attachment: null,
  })) as unknown as Message[];
  const images = new Map([
    ['0', [{ source: 'one.png', dataUrl: 'data:image/png;base64,AA==' }]],
    ['1', [{ source: 'two.png', dataUrl: 'data:image/png;base64,AA==' }]],
  ]);

  assert.equal(roomMessages(messages, bot, 1000, 0, images, '', 100).length, 2);
  assert.equal(roomMessages(messages, bot, 1000, 0, images, '', 800).length, 1);
});

test('room context labels people but never the assistant, including legacy self-prefixes', () => {
  const bot = {
    id: 'bot',
    username: 'inumio',
    displayName: 'Inumio',
    role: 'member' as const,
    avatarColor: '#1D74F5',
  };
  const alice = {
    ...bot,
    id: 'alice',
    username: 'alice',
    displayName: 'Alice',
  };
  const messages = [
    {
      id: '1',
      roomId: 'r',
      body: '@inumio what happened?',
      createdAt: new Date().toISOString(),
      editedAt: null,
      author: alice,
      mentions: [],
      attachment: null,
    },
    {
      id: '2',
      roomId: 'r',
      body: 'Inumio: Inumio: I am here.',
      createdAt: new Date().toISOString(),
      editedAt: null,
      author: bot,
      mentions: [],
      attachment: null,
    },
    {
      id: '3',
      roomId: 'r',
      body: 'Helper Bot: One more legacy label.',
      createdAt: new Date().toISOString(),
      editedAt: null,
      author: bot,
      mentions: [],
      attachment: null,
    },
  ] as unknown as Message[];

  const context = roomMessages(messages, bot, 4000, 100, undefined, 'Helper Bot');
  assert.equal(context[0]?.role, 'user');
  assert.equal(context[0]?.content, 'Alice: @inumio what happened?');
  assert.equal(context[1]?.role, 'assistant');
  assert.equal(context[1]?.content, 'I am here.');
  assert.equal(context[2]?.content, 'One more legacy label.');
});

test('assistant replies lose repeated speaker labels without touching ordinary prose', () => {
  const names = ['Inumio', 'inumio', 'Assistant', 'assistant', 'Helper Bot', 'Inumio Intelligence'];
  assert.equal(
    stripSpeakerPrefix('Inumio: Inumio: Alex just dropped the link.', names),
    'Alex just dropped the link.',
  );
  assert.equal(stripSpeakerPrefix('**Inumio:** **bold** text', names), '**bold** text');
  assert.equal(stripSpeakerPrefix('Inumio: **bold** text', names), '**bold** text');
  assert.equal(stripSpeakerPrefix('Inumio:: hi', names), 'hi');
  assert.equal(stripSpeakerPrefix('inumio:\nInumio Intelligence: hi', names), 'hi');
  assert.equal(stripSpeakerPrefix('Assistant: legacy label', names), 'legacy label');
  assert.equal(stripSpeakerPrefix('Inumio is neat', names), 'Inumio is neat');
  assert.equal(stripSpeakerPrefix('Alex: hi', names), 'Alex: hi');
  assert.equal(
    stripSpeakerPrefix('Helper Bot: I can help.', assistantReplyNames(
      {
        id: 'bot',
        username: 'inumio',
        displayName: 'Inumio',
        role: 'member',
        avatarColor: '#1D74F5',
      },
      'Helper Bot',
    )),
    'I can help.',
  );
  assert.match(assistantSystemPrompt('Inumio', 'Tuesday'), /never start with your own name/);
});

test('the rate limiter takes no slot when either bucket is full', () => {
  resetRateLimits();
  assert.equal(allowRate('user-a', 'room-a', 1, 1, 1000), true);
  assert.equal(allowRate('user-a', 'room-a', 1, 1, 1001), false);
  resetRateLimits();
  assert.equal(allowRate('user-b', 'room-b', 0, 0, 1000), true);
  assert.equal(allowRate('user-b', 'room-b', 0, 0, 1001), true);
  resetRateLimits();
});


test('engine slots cap concurrency and refuse a waiter that times out', async () => {
  let active = 0;
  let peak = 0;
  const task = (): Promise<void> =>
    withEngineSlot(1, 2000, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
    });
  await Promise.all([task(), task(), task()]);
  assert.equal(peak, 1);

  const slow = withEngineSlot(1, 5000, async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  const timedOut = withEngineSlot(1, 20, async () => undefined);
  await assert.rejects(timedOut, /queue wait/);
  await slow;
});


test('the stored AI_Enabled switch works when the env force-on is absent', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: false,
      baseUrl: engine.baseUrl,
      apiKey: '',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const off = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(off.status, 503);

  await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Enabled: true } },
  });
  const on = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(on.status, 200);
  assert.equal(engine.requests.length, 1);

  await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Enabled: false } },
  });
  const offAgain = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(offAgain.status, 503);
});


test('field validation reports valid, invalid and empty with measured detail', async () => {
  const config = {
    enabled: true,
    baseUrl: 'http://engine.test/v1',
    apiKey: 'env-key',
    model: 'test-model',
    searchProvider: 'tavily',
    searchKey: '',
    searchEnabled: false,
    imageBaseUrl: 'http://comfy.test',
    imageEnabled: false,
    mcpToken: '',
  };
  const fakeFetch: typeof fetch = async (url) => {
    const text = String(url);
    if (text.includes('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'test-model' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (text.includes('/health')) {
      return new Response(JSON.stringify({ model: 'test-model' }), { status: 200 });
    }
    if (text.includes('/system_stats')) return new Response('{}', { status: 200 });
    return new Response('', { status: 404 });
  };

  const base = await validateAiField(config, { field: 'AI_Base_URL', value: 'http://engine.test/v1' }, fakeFetch);
  assert.equal(base.verdict, 'valid');
  assert.match(base.detail, /health|models/);
  const key = await validateAiField(config, { field: 'AI_API_Key' }, fakeFetch);
  assert.equal(key.verdict, 'valid');
  assert.equal(JSON.stringify(key).includes('env-key'), false);
  const model = await validateAiField(config, { field: 'AI_Model', value: 'test-model' }, fakeFetch);
  assert.equal(model.verdict, 'valid');
  const image = await validateAiField(config, { field: 'AI_Image_Base_URL', value: 'http://comfy.test' }, fakeFetch);
  assert.equal(image.verdict, 'valid');
  const empty = await validateAiField(config, { field: 'AI_Base_URL', value: '' }, fakeFetch);
  assert.equal(empty.verdict, 'empty');

  const rejected: typeof fetch = async () => new Response('{}', { status: 401 });
  const badKey = await validateAiField(config, { field: 'AI_API_Key', value: 'bad' }, rejected);
  assert.equal(badKey.verdict, 'invalid');
  assert.match(badKey.detail, /401/);
});


test('the admin model picker overrides the configured model and can clear', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'other-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const chosen = await request(context, '/api/admin/ai/models', {
    method: 'POST',
    cookie: session.cookie,
    body: { model: 'test-model' },
  });
  assert.equal(chosen.status, 200);
  assert.equal((chosen.body as { selection: string }).selection, 'test-model');

  await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(engine.requests[0]?.model, 'test-model');

  await request(context, '/api/admin/ai/models', {
    method: 'POST',
    cookie: session.cookie,
    body: { model: '' },
  });
  await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'again' },
  });
  assert.equal(engine.requests[1]?.model, 'other-model');
});


test('compaction summarizes old messages, reuses the summary, and /ai clear drops it', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  for (let index = 0; index < 20; index += 1) {
    await request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie: session.cookie,
      body: { body: `message-${index} ${'x'.repeat(400)}` },
    });
  }
  const settings = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: {
      values: {
        AI_Context_Max_Tokens: 1000,
        AI_Compaction_Enabled: true,
        AI_Compaction_Keep_Recent: 2,
        AI_Compaction_Summary_Max_Chars: 500,
        AI_Compaction_Ttl_Hours: 1,
      },
    },
  });
  assert.equal(settings.status, 200);

  const first = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'first' },
  });
  assert.equal(first.status, 200);
  assert.equal(engine.requests.length, 2);
  assert.match(
    JSON.stringify(engine.requests[0]?.messages),
    /compact summary|Summarize the earlier conversation/,
  );

  const second = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'second' },
  });
  assert.equal(second.status, 200);
  assert.equal(engine.requests.length, 3);

  const beforeClear = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const historyBefore = (beforeClear.body as { messages: Message[] }).messages;

  const cleared = await request(context, '/api/ai/clear', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id },
  });
  assert.equal(cleared.status, 200);
  const clearBody = cleared.body as {
    removed: boolean;
    messagesForgotten: number;
    message: string;
  };
  assert.equal(clearBody.removed, true);
  assert.equal(clearBody.messagesForgotten, 24);
  assert.match(clearBody.message, /Context cleared/);
  assert.match(clearBody.message, /removed the stored summary/);

  // The room's own history is untouched; only the AI's memory is.
  const afterClear = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  assert.deepEqual(
    (afterClear.body as { messages: Message[] }).messages.map((message) => message.id),
    historyBefore.map((message) => message.id),
  );

  const third = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'third' },
  });
  assert.equal(third.status, 200);
  // No old turns survive the clear, so the next ask is not compacted again.
  assert.equal(engine.requests.length, 4);
  const thirdRequest = JSON.stringify(engine.requests[3]?.messages);
  assert.match(thirdRequest, /third/);
  assert.doesNotMatch(thirdRequest, /message-0|message-19|first|second/);
});

test('clearing an unsummarized room forgets the ask and mention lanes', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  for (const body of ['old-1', 'old-2']) {
    await request(context, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      cookie: session.cookie,
      body: { body },
    });
  }

  const firstClear = await request(context, '/api/ai/clear', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id },
  });
  assert.equal(firstClear.status, 200);
  const firstBody = firstClear.body as {
    removed: boolean;
    messagesForgotten: number;
    message: string;
  };
  assert.equal(firstBody.removed, false);
  assert.equal(firstBody.messagesForgotten, 2);
  assert.match(firstBody.message, /Context cleared/);
  assert.match(firstBody.message, /no stored summary/);
  assert.doesNotMatch(firstBody.message, /No stored room summary to clear/);

  const mentioned = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: '@inumio fresh mention' },
  });
  assert.equal(mentioned.status, 201);
  const reply = await waitForBot(context, session.cookie, room.id);
  assert.ok(reply, 'the mention lane did not answer');
  assert.equal(engine.requests.length, 1);
  const mentionRequest = JSON.stringify(engine.requests[0]?.messages);
  assert.match(mentionRequest, /fresh mention/);
  assert.doesNotMatch(mentionRequest, /old-1|old-2/);

  const secondClear = await request(context, '/api/ai/clear', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id },
  });
  assert.equal(secondClear.status, 200);
  assert.equal((secondClear.body as { messagesForgotten: number }).messagesForgotten, 2);

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'fresh ask' },
  });
  assert.equal(asked.status, 200);
  assert.equal(engine.requests.length, 2);
  const askRequest = JSON.stringify(engine.requests[1]?.messages);
  assert.match(askRequest, /fresh ask/);
  assert.doesNotMatch(askRequest, /old-1|old-2|fresh mention/);

  // Everything the people wrote is still in the room's history.
  const history = await request(context, `/api/rooms/${room.id}/messages`, {
    cookie: session.cookie,
  });
  const bodies = (history.body as { messages: Message[] }).messages.map((message) => message.body);
  assert.ok(bodies.includes('old-1'));
  assert.ok(bodies.includes('old-2'));
  assert.ok(bodies.some((body) => body.includes('fresh mention')));
  assert.ok(bodies.includes('fresh ask'));
});


test('vision forwards each room image as a labeled part in order within the cap', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });

  const limited = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Vision_Max_Images: 3 } },
  });
  assert.equal(limited.status, 200);

  const uploadIds: string[] = [];
  const filenames = [
    'vision-one.png',
    'vision-two.png',
    'vision-three.png',
    'vision-four.png',
    'vision-five.png',
  ];
  for (const filename of filenames) {
    const uploaded = await fetch(`${context.baseUrl}/api/rooms/${room.id}/uploads`, {
      method: 'POST',
      headers: {
        Cookie: session.cookie,
        'Content-Type': 'image/png',
        'X-File-Name': filename,
      },
      body: new Uint8Array([137, 80, 78, 71]) as unknown as BodyInit,
    });
    assert.equal(uploaded.status, 201);
    const upload = (await uploaded.json()) as { upload: { id: string } };
    uploadIds.push(upload.upload.id);
  }
  await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: session.cookie,
    body: { body: 'look at these', uploadIds },
  });

  // The test app's AI config is replaced by the mock; point vision at the test uploads dir.
  const ai = (context.app as unknown as { config: { ai: { uploadsDir: string } } }).config.ai;
  ai.uploadsDir = context.dir + '/uploads';

  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'what is in the images?' },
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const payload = engine.requests[0] as { messages: Array<{ content: unknown }> };
  const content = payload.messages.map((message) => message.content);
  const batch = content.find(Array.isArray) as Array<
    { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
  >;
  assert.ok(batch, 'the multi-image message is one content array');
  assert.equal(batch.filter((part) => part.type === 'image_url').length, 3, 'the cap is enforced');
  assert.deepEqual(
    batch.map((part) => (part.type === 'text' ? part.text : '[image]')),
    [
      'admin: look at these',
      'Image 1 — vision-one.png',
      '[image]',
      'Image 2 — vision-two.png',
      '[image]',
      'Image 3 — vision-three.png',
      '[image]',
    ],
    'each forwarded image is labeled in upload order and the fourth/fifth are omitted',
  );
  const imageParts = batch.filter((part) => part.type === 'image_url');
  assert.ok(imageParts.every((part) => part.image_url.url.startsWith('data:image/png;base64,')));
});


test('the MCP endpoint is token-gated and exposes the status tool without spending a completion', async (t) => {
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: 'mcp-test-token',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const session = await login(context, 'admin');
  t.after(() => destroyTestApp(context));
  await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_MCP_Enabled: true } },
  });

  const post = (body: unknown, token: string): Promise<Response> =>
    fetch(`${context.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const denied = await post({ jsonrpc: '2.0', id: 1, method: 'initialize' }, 'wrong');
  assert.equal(denied.status, 401);

  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, 'mcp-test-token');
  assert.equal(init.status, 200);
  const initBody = (await init.json()) as { result: { protocolVersion: string } };
  assert.equal(initBody.result.protocolVersion, '2024-11-05');

  const tools = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'mcp-test-token');
  assert.equal(tools.status, 200);
  const toolsBody = (await tools.json()) as { result: { tools: Array<{ name: string }> } };
  assert.deepEqual(toolsBody.result.tools.map((tool) => tool.name), ['ai_status']);

  const call = await post(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ai_status', arguments: {} } },
    'mcp-test-token',
  );
  assert.equal(call.status, 200);
  const callBody = (await call.json()) as { result: { content: Array<{ text: string }> } };
  assert.match(callBody.result.content[0]?.text ?? '', /"model":"test-model"/);
});


test('AI_Bot_Alias is carried on the bot reply without changing the bot account', async (t) => {
  const engine = await mockEngine();
  const context = await createTestApp({
    ai: {
      enabled: true,
      baseUrl: engine.baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const session = await login(context, 'admin');
  t.after(async () => {
    await destroyTestApp(context);
    await engine.close();
  });
  await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: session.cookie,
    body: { values: { AI_Bot_Alias: 'Acme', AI_Bot_Avatar_Url: 'https://example.test/avatar.png' } },
  });
  const asked = await request(context, '/api/ai/ask', {
    method: 'POST',
    cookie: session.cookie,
    body: { roomId: room.id, prompt: 'hello' },
  });
  assert.equal(asked.status, 200);
  const messages = (asked.body as { messages: Message[] }).messages;
  assert.equal(messages[1]?.author.username, 'inumio');
  assert.equal(messages[1]?.alias, 'Acme');
  assert.equal(messages[1]?.avatarUrl, 'https://example.test/avatar.png');
});
