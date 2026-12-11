const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const WAClient = require('../src/client');

function createClient(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-bot-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return new WAClient({
    tmpDir: path.join(directory, 'tmp'),
    cacheFile: path.join(directory, 'cache.json'),
    ownerFile: path.join(directory, 'owner.json'),
    memberFile: path.join(directory, 'member.json'),
    userFile: path.join(directory, 'users.json'),
    settingsFile: path.join(directory, 'settings.json'),
    ...options,
  });
}

test('only the configured owner and linked LID receive the owner role', t => {
  const client = createClient(t, { ownerNumber: '628000000001' });
  fs.writeFileSync(client.options.ownerFile, JSON.stringify([
    { number: '628000000001', lid: 'owner-lid' },
    { number: '628000000002', lid: 'other-lid' },
  ]));

  assert.equal(client.isOwner('628000000001@s.whatsapp.net'), true);
  assert.equal(client.isOwner('owner-lid@lid'), true);
  assert.equal(client.isOwner('628000000002@s.whatsapp.net'), false);
  assert.equal(client.isOwner('other-lid@lid'), false);
});

test('owner.json cannot grant owner access outside bot.js configuration', t => {
  const client = createClient(t, { ownerNumber: '628000000001' });
  fs.writeFileSync(client.options.ownerFile, JSON.stringify([
    { number: '628000000002', lid: 'other-lid' },
  ]));

  assert.equal(client.isOwner('628000000001@s.whatsapp.net'), true);
  assert.equal(client.isOwner('628000000002@s.whatsapp.net'), false);
  assert.equal(client.isOwner('other-lid@lid'), false);
});

test('no owner is granted when bot.js has no configured owner number', t => {
  const client = createClient(t);
  fs.writeFileSync(client.options.ownerFile, JSON.stringify([
    { number: '628000000001', lid: 'owner-lid' },
  ]));

  assert.equal(client.isOwner('628000000001@s.whatsapp.net'), false);
  assert.equal(client.isOwner('owner-lid@lid'), false);
});

test('AFK status can be cleared through an alternate sender identity', t => {
  const client = createClient(t);
  const status = client.setAfk('user-lid@lid', 'away', [
    'user-lid@lid',
    '628000000003@s.whatsapp.net',
  ]);

  assert.equal(client.getAfk('628000000003@s.whatsapp.net'), status);
  assert.equal(client.clearAfk('628000000003@s.whatsapp.net'), status);
  assert.equal(client.getAfk('user-lid@lid'), null);
});

test('list responses are emitted as messages with their selected row ID', async t => {
  const client = createClient(t);
  let received;
  client.on('message', ctx => { received = ctx; });
  await client._onMessage({
    type: 'notify',
    messages: [{
      key: {
        id: 'list-response',
        remoteJid: '628000000004@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        listResponseMessage: {
          singleSelectReply: { selectedRowId: 'mabar:test-game:vote:2' },
        },
      },
    }],
  });

  assert.equal(received.selectionId, 'mabar:test-game:vote:2');
  assert.equal(received.text, 'mabar:test-game:vote:2');
});

test('owner stop closes the socket and suppresses reconnect', async t => {
  const client = createClient(t);
  let endCalls = 0;
  let reconnectCalls = 0;
  client.sock = { end: () => { endCalls++; } };
  client.connect = async () => { reconnectCalls++; };

  client.stop();
  client._onConnectionUpdate({ connection: 'close' });
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(endCalls, 1);
  assert.equal(client.stopping, true);
  assert.equal(reconnectCalls, 0);
});
