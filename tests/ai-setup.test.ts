import assert from 'node:assert/strict';
import http from 'node:http';
import test, { type TestContext } from 'node:test';
import {
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
} from './helpers.js';
import {
  agentHandleFromName,
  validateAgentIdentity,
  type AiSetupConnectionCheck,
  type AiSetupSnapshot,
  type AiSetupTestResult,
} from '../src/shared/ai-agent.js';
import type { Message } from '../src/shared/types.js';

const acceptedKeys = new Set(['test-key', 'env-key', 'good-key', 'wizard-key']);

async function mockEngine(options: { visionReject?: boolean } = {}): Promise<{
  baseUrl: string;
  requests: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = req.url ?? '';
      const authorization = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      if (url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', model: 'test-model' }));
        return;
      }
      if (url === '/v1/models') {
        if (!acceptedKeys.has(authorization)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test-model' }, { id: 'other-model' }] }));
        return;
      }
      if (url === '/v1/chat/completions') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        requests.push({ ...body, authorization });
        const hasImage = JSON.stringify(body.messages ?? []).includes('"image_url"');
        if (hasImage && options.visionReject) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Failed to load image or audio file' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: { content: hasImage ? 'blue' : 'hello from the agent' },
                finish_reason: 'stop',
              },
            ],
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

async function setupContext(t: TestContext, engine: { baseUrl: string }) {
  const context = await createTestApp({
    ai: {
      enabled: false,
      baseUrl: engine.baseUrl,
      apiKey: 'env-key',
      model: 'test-model',
      searchProvider: 'tavily',
      searchKey: '',
      searchEnabled: false,
      imageBaseUrl: 'http://127.0.0.1:1',
      imageEnabled: false,
      mcpToken: '',
    },
  });
  t.after(async () => {
    await destroyTestApp(context);
  });
  return context;
}

test('the agent handle follows the chosen name', () => {
  assert.equal(agentHandleFromName('Milo'), 'milo');
  assert.equal(agentHandleFromName('  Milo   Helper '), 'milo-helper');
  assert.equal(agentHandleFromName("Milo's Bot"), 'milos-bot');
  assert.equal(agentHandleFromName('José 2.0'), 'jose-2.0');
  assert.equal(agentHandleFromName('Inumio Intelligence'), 'inumio-intelligence');
  assert.equal(agentHandleFromName('x'.repeat(80)).length, 32);

  const valid = validateAgentIdentity({ displayName: 'Milo Helper', aliases: 'helper' });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.value.username, 'milo-helper');

  const tooShort = validateAgentIdentity({ displayName: 'A', aliases: '' });
  assert.equal(tooShort.ok, false);
  if (!tooShort.ok) assert.ok(tooShort.errors['agent.displayName']);
});

test('the AI agent setup snapshot is admin-only and starts from the saved configuration', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Admin' });
  const member = await makeUser(context, 'member', { displayName: 'Member' });
  const adminSession = await login(context, admin.username);
  const memberSession = await login(context, member.username);

  const memberRead = await request(context, '/api/admin/ai/setup', {
    cookie: memberSession.cookie,
  });
  assert.equal(memberRead.status, 403);

  const read = await request(context, '/api/admin/ai/setup', { cookie: adminSession.cookie });
  assert.equal(read.status, 200);
  const snapshot = read.body as AiSetupSnapshot;
  assert.equal(snapshot.timezone, 'UTC');
  assert.equal(snapshot.engine.baseUrl, engine.baseUrl);
  assert.equal(snapshot.engine.apiKeySource, 'env');
  assert.equal(snapshot.engine.enabled, false);
  assert.equal(snapshot.engine.visionEnabled, true);
  assert.equal(snapshot.engine.visionMaxImages, 4);
  assert.equal(snapshot.engine.modelConfigured, 'test-model');
  assert.equal(snapshot.agent.exists, false);
  assert.equal(snapshot.agent.username, 'inumio');
  assert.equal(snapshot.agent.displayName, 'Inumio');
  assert.equal(snapshot.ready, false);

  const room = makeRoom(context, 'general', 'General', [admin]);
  const roomAi = await request(context, `/api/rooms/${room.id}/ai`, {
    cookie: adminSession.cookie,
  });
  const roomAgent = (roomAi.body as { agent: { exists: boolean; username: string; displayName: string } })
    .agent;
  assert.equal(roomAgent.exists, false);
  assert.equal(roomAgent.username, 'inumio');
  assert.equal(roomAgent.displayName, 'Inumio');

  const pageUnauthenticated = await fetch(`${context.baseUrl}/ai-setup`, { redirect: 'manual' });
  assert.equal(pageUnauthenticated.status, 303);
  assert.equal(pageUnauthenticated.headers.get('location'), '/login');
  const pageMember = await fetch(`${context.baseUrl}/ai-setup`, {
    headers: { Cookie: memberSession.cookie },
    redirect: 'manual',
  });
  assert.equal(pageMember.status, 303);
  assert.equal(pageMember.headers.get('location'), '/');
  const pageAdmin = await fetch(`${context.baseUrl}/ai-setup`, {
    headers: { Cookie: adminSession.cookie },
  });
  assert.equal(pageAdmin.status, 200);
  assert.match(await pageAdmin.text(), /AI Agent Setup/);
});

test('a human @inumio account is not commandeered by the default agent', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const human = await makeUser(context, 'inumio', {
    role: 'admin',
    displayName: 'Human Inumio',
  });
  const session = await login(context, human.username);

  const read = await request(context, '/api/admin/ai/setup', { cookie: session.cookie });
  assert.equal(read.status, 200);
  const snapshot = read.body as AiSetupSnapshot;
  assert.equal(snapshot.agent.exists, false);
  assert.equal(snapshot.agent.displayName, 'Inumio 2');
  assert.equal(snapshot.agent.username, 'inumio-2');

  const collision = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: session.cookie,
    body: { displayName: 'Inumio', aliases: '' },
  });
  assert.equal(collision.status, 400);
  assert.match(
    (collision.body as { fields?: Record<string, string> }).fields?.['agent.displayName'] ?? '',
    /@inumio is already used/,
  );

  const row = context.app.db
    .prepare('SELECT is_bot FROM users WHERE id = ?')
    .get(human.id) as { is_bot: number };
  assert.equal(row.is_bot, 0, 'the human account stays a person');
});

test('the connection test accepts a working endpoint and refuses a wrong key without echoing it', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const adminSession = await login(context, admin.username);

  const refused = await request(context, '/api/admin/ai/setup/connection', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { baseUrl: engine.baseUrl, apiKey: 'bad-key' },
  });
  assert.equal(refused.status, 200);
  const refusedCheck = refused.body as AiSetupConnectionCheck;
  assert.equal(refusedCheck.ok, false);
  assert.equal(refusedCheck.keyVerdict, 'invalid');
  assert.equal(JSON.stringify(refused.body).includes('bad-key'), false);

  const accepted = await request(context, '/api/admin/ai/setup/connection', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { baseUrl: engine.baseUrl, apiKey: 'good-key' },
  });
  assert.equal(accepted.status, 200);
  const acceptedCheck = accepted.body as AiSetupConnectionCheck;
  assert.equal(acceptedCheck.ok, true);
  assert.deepEqual(acceptedCheck.models, ['test-model', 'other-model']);
  assert.equal(acceptedCheck.engineModel, 'test-model');
  assert.equal(JSON.stringify(accepted.body).includes('good-key'), false);

  // Testing a draft must not persist it: the saved/env source is unchanged.
  const settingsAfterTest = await request(context, '/api/admin/ai/settings', {
    cookie: adminSession.cookie,
  });
  const secretState = settingsAfterTest.body as {
    secretSources?: Record<string, string>;
    secretStored?: Record<string, boolean>;
  };
  assert.equal(secretState.secretSources?.AI_API_Key, 'env');
  assert.equal(secretState.secretStored?.AI_API_Key, false);

  const environment = await request(context, '/api/admin/ai/setup/connection', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { baseUrl: engine.baseUrl, apiKey: '' },
  });
  const environmentCheck = environment.body as AiSetupConnectionCheck;
  assert.equal(environmentCheck.ok, true);
  assert.equal(environmentCheck.keyVerdict, 'valid');

  const malformed = await request(context, '/api/admin/ai/setup/connection', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { baseUrl: engine.baseUrl, apiKey: 'Bearer bad key' },
  });
  const malformedCheck = malformed.body as AiSetupConnectionCheck;
  assert.equal(malformedCheck.ok, false);
  assert.equal(malformedCheck.keyVerdict, 'invalid');
});

test('naming the agent writes the live account and mention aliases, and guards collisions', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const existing = await makeUser(context, 'milo', { displayName: 'Milo (human)' });
  const adminSession = await login(context, admin.username);

  const missingName = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: '   ', aliases: '' },
  });
  assert.equal(missingName.status, 400);
  assert.ok((missingName.body as { fields?: Record<string, string> }).fields?.['agent.displayName']);

  const badAlias = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: 'Milo', aliases: 'two words' },
  });
  assert.equal(badAlias.status, 400);
  assert.ok((badAlias.body as { fields?: Record<string, string> }).fields?.['agent.aliases']);

  const handleCollision = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: 'Milo', aliases: '' },
  });
  assert.equal(handleCollision.status, 400);
  assert.match(
    (handleCollision.body as { fields?: Record<string, string> }).fields?.['agent.displayName'] ?? '',
    new RegExp(`@${existing.username}`),
  );

  const collision = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: 'Milo Bot', aliases: 'milo' },
  });
  assert.equal(collision.status, 400);
  assert.match(
    (collision.body as { fields?: Record<string, string> }).fields?.['agent.aliases'] ?? '',
    new RegExp(existing.username),
  );

  const labelled = await request(context, '/api/admin/ai/settings', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { values: { AI_Bot_Alias: 'Old Label' } },
  });
  assert.equal(labelled.status, 200);

  const saved = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: '  Milo   Helper ', aliases: '@helper, sidekick, helper' },
  });
  assert.equal(saved.status, 200);
  const agent = (saved.body as { agent: { displayName: string; aliases: string; username: string } }).agent;
  assert.equal(agent.displayName, 'Milo Helper');
  assert.equal(agent.aliases, 'helper, sidekick');
  assert.equal(agent.username, 'milo-helper');

  const settings = await request(context, '/api/admin/ai/settings', {
    cookie: adminSession.cookie,
  });
  const values = (settings.body as { values: Record<string, unknown> }).values;
  assert.equal(values.AI_Bot_Display_Name, 'Milo Helper');
  assert.equal(values.AI_Bot_Mention_Aliases, 'helper, sidekick');
  assert.equal(values.AI_Bot_Alias, '');

  const snapshot = await request(context, '/api/admin/ai/setup', { cookie: adminSession.cookie });
  const read = snapshot.body as AiSetupSnapshot;
  assert.equal(read.agent.exists, true);
  assert.equal(read.agent.username, 'milo-helper');
  assert.equal(read.agent.displayName, 'Milo Helper');
  assert.equal(read.agent.aliases, 'helper, sidekick');

  const member = await makeUser(context, 'member');
  const memberSession = await login(context, member.username);
  const forbidden = await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: memberSession.cookie,
    body: { displayName: 'Nope', aliases: '' },
  });
  assert.equal(forbidden.status, 403);
});

test('the agent and vision tests use the real engine path and report image refusal honestly', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const adminSession = await login(context, admin.username);

  await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: 'Milo', aliases: 'helper' },
  });
  await request(context, '/api/admin/ai/models', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { model: '' },
  });

  const agentTest = await request(context, '/api/admin/ai/setup/test', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { kind: 'agent' },
  });
  assert.equal(agentTest.status, 200);
  const agentResult = agentTest.body as AiSetupTestResult;
  assert.equal(agentResult.ok, true);
  assert.equal(agentResult.reply, 'hello from the agent');
  assert.equal(agentResult.model, 'test-model');

  const visionTest = await request(context, '/api/admin/ai/setup/test', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { kind: 'vision' },
  });
  assert.equal(visionTest.status, 200);
  const visionResult = visionTest.body as AiSetupTestResult;
  assert.equal(visionResult.ok, true);
  assert.equal(visionResult.reply, 'blue');
  assert.equal(JSON.stringify(engine.requests).includes('"image_url"'), true);

  const badKind = await request(context, '/api/admin/ai/setup/test', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { kind: 'image' },
  });
  assert.equal(badKind.status, 400);

  const rejectingEngine = await mockEngine({ visionReject: true });
  t.after(() => rejectingEngine.close());
  const rejectingContext = await setupContext(t, rejectingEngine);
  const rejectingAdmin = await makeUser(rejectingContext, 'admin2', { role: 'admin' });
  const rejectingSession = await login(rejectingContext, rejectingAdmin.username);
  const rejected = await request(rejectingContext, '/api/admin/ai/setup/test', {
    method: 'POST',
    cookie: rejectingSession.cookie,
    body: { kind: 'vision' },
  });
  const rejectedResult = rejected.body as AiSetupTestResult;
  assert.equal(rejectedResult.ok, false);
  assert.match(rejectedResult.error ?? '', /400|Failed to load image/);
  // The wizard's image check must not quietly retry without the image and report a pass.
  assert.equal(rejectingEngine.requests.length, 1);
});

test('finishing turns the agent on with vision, and a renamed mention gets a reply', async (t) => {
  const engine = await mockEngine();
  t.after(() => engine.close());
  const context = await setupContext(t, engine);
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const room = makeRoom(context, 'general', 'General', [admin]);
  const adminSession = await login(context, admin.username);

  const snapshotBefore = await request(context, '/api/admin/ai/setup', {
    cookie: adminSession.cookie,
  });
  assert.equal((snapshotBefore.body as AiSetupSnapshot).ready, false);

  await request(context, '/api/admin/ai/setup/agent', {
    method: 'PUT',
    cookie: adminSession.cookie,
    body: { displayName: 'Milo', aliases: 'helper' },
  });
  await request(context, '/api/admin/ai/models', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { model: 'test-model' },
  });
  const finished = await request(context, '/api/admin/ai/setup/finish', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: {},
  });
  assert.equal(finished.status, 200);
  const result = finished.body as {
    ready: boolean;
    enabled: boolean;
    agent: { username: string; displayName: string };
    vision: { enabled: boolean; maxImages: number };
  };
  assert.equal(result.ready, true);
  assert.equal(result.enabled, true);
  assert.equal(result.agent.displayName, 'Milo');
  assert.equal(result.agent.username, 'milo');
  assert.equal(result.vision.enabled, true);

  const settings = await request(context, '/api/admin/ai/settings', {
    cookie: adminSession.cookie,
  });
  const settingsBody = settings.body as {
    values: Record<string, unknown>;
    agentReady?: boolean;
    agent?: { displayName: string };
  };
  assert.equal(settingsBody.values.AI_Enabled, true);
  assert.equal(settingsBody.values.AI_Vision_Enabled, true);
  assert.equal(settingsBody.agentReady, true);
  assert.equal(settingsBody.agent?.displayName, 'Milo');

  const roomAi = await request(context, `/api/rooms/${room.id}/ai`, {
    cookie: adminSession.cookie,
  });
  const roomAgent = (roomAi.body as { agent: { exists: boolean; username: string; displayName: string } })
    .agent;
  assert.equal(roomAgent.exists, true);
  assert.equal(roomAgent.username, 'milo');
  assert.equal(roomAgent.displayName, 'Milo');

  const posted = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { body: '@milo are you there?' },
  });
  assert.equal(posted.status, 201);
  assert.deepEqual(
    (posted.body as { message: Message }).message.mentions.map((mention) => mention.username),
    ['milo'],
  );
  let botMessage: Message | undefined;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !botMessage) {
    const history = await request(context, `/api/rooms/${room.id}/messages`, {
      cookie: adminSession.cookie,
    });
    botMessage = (history.body as { messages: Message[] }).messages.find(
      (message) => message.author.username === 'milo',
    );
    if (!botMessage) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(botMessage, 'the renamed agent did not answer its name');
  assert.equal(botMessage.author.displayName, 'Milo');
  assert.equal(botMessage.body, 'hello from the agent');
});
