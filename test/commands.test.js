const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const commands = require('../src/commands');

function createCasinoClient({ secretChance = false } = {}) {
  const users = new Map();
  const edits = [];
  const settings = { casinoSecretChance: secretChance };
  const client = new EventEmitter();
  client.getUser = sender => users.has(sender) ? { ...users.get(sender) } : null;
  client.updateUser = (sender, updates) => {
    if (!users.has(sender)) return false;
    users.set(sender, { ...users.get(sender), ...updates });
    return true;
  };
  client.getSetting = (name, fallback) => settings[name] ?? fallback;
  client.setSetting = (name, value) => { settings[name] = value; };
  client.sendMessage = async (jid, message) => {
    edits.push(message);
    return { key: message.edit };
  };
  return { client, users, edits, settings };
}

function casinoContext(client, sender, jid, { isOwner = false, isGroup = true } = {}) {
  const replies = [];
  return {
    client,
    sender,
    jid,
    isOwner,
    isGroup,
    m: { pushName: sender.split('@')[0] },
    replies,
    async reply(message) {
      replies.push(message);
      return { key: { id: 'casino-lobby-message' } };
    },
  };
}

test('main menu keeps Mabar actions out until the game starts', async () => {
  let menuText = '';
  await commands.menu({
    client: { options: { prefix: '.' } },
    async reply(message) { menuText = message.text; },
  });

  assert.match(menuText, /\.mabar/);
  assert.doesNotMatch(menuText, /\.vote|\.kill|\.heal|\.shoot/);
});

test('casino emoji lobby needs three players and creates two extra cards', async () => {
  const { client, users, edits } = createCasinoClient();
  const group = `casino-${randomUUID()}@g.us`;
  const host = casinoContext(client, 'host@s.whatsapp.net', group);
  const players = [1, 2, 3].map(number => {
    const sender = `player${number}@s.whatsapp.net`;
    users.set(sender, { balance: 1000 });
    return casinoContext(client, sender, group);
  });

  await commands.casino(host, []);
  await commands.casino(players[0], ['gabung']);
  await commands.casino(players[1], ['gabung']);
  await commands.casino(host, ['mulai']);
  assert.match(host.replies.at(-1).text, /minimal 3 pemain/);

  await commands.casino(players[2], ['gabung']);
  await commands.casino(host, ['mulai']);
  assert.ok(edits.at(-1).text.includes('5. ⬜'));
  assert.match(edits.at(-1).text, /casino bet <jumlah> <nomor>/);
});

test('casino emoji awards two times the bet to the selected winning card', async () => {
  const { client, users, edits } = createCasinoClient();
  const group = `casino-${randomUUID()}@g.us`;
  const host = casinoContext(client, 'host@s.whatsapp.net', group);
  const players = [1, 2, 3].map(number => {
    const sender = `player${number}@s.whatsapp.net`;
    users.set(sender, { balance: 1000 });
    return casinoContext(client, sender, group);
  });

  await commands.casino(host, []);
  for (const player of players) await commands.casino(player, ['gabung']);
  await commands.casino(host, ['mulai']);

  const originalRandom = Math.random;
  Math.random = () => 0;
  try {
    await commands.casino(players[0], ['bet', '200', '1']);
    await commands.casino(players[1], ['bet', '100', '2']);
    await commands.casino(players[2], ['bet', '100', '3']);
  } finally {
    Math.random = originalRandom;
  }

  assert.equal(users.get('player1@s.whatsapp.net').balance, 1200);
  assert.equal(users.get('player2@s.whatsapp.net').balance, 900);
  assert.equal(users.get('player3@s.whatsapp.net').balance, 900);
  assert.match(edits.at(-1).text, /Kartu pemenang: \*1\*/);
  assert.match(edits.at(-1).text, /MENANG/);
  assert.match(edits.at(-1).text, /ZONK/);
});

test('secretchance is owner-only, hidden from menu, and makes all casino cards lose', async () => {
  const { client, users, edits, settings } = createCasinoClient();
  const nonOwner = casinoContext(client, 'member@s.whatsapp.net', 'member@s.whatsapp.net', {
    isGroup: false,
  });
  await commands.secretchance(nonOwner, ['on']);
  assert.equal(settings.casinoSecretChance, false);
  assert.match(nonOwner.replies[0].text, /Hanya owner/);

  const owner = casinoContext(client, 'owner@s.whatsapp.net', 'owner@s.whatsapp.net', {
    isOwner: true,
    isGroup: false,
  });
  await commands.secretchance(owner, ['on']);
  assert.equal(settings.casinoSecretChance, true);

  const menu = casinoContext(client, 'player@s.whatsapp.net', 'player@s.whatsapp.net');
  client.options = { prefix: '.' };
  await commands.menu(menu, []);
  assert.doesNotMatch(menu.replies[0].text, /secretchance/);

  const group = `casino-${randomUUID()}@g.us`;
  const host = casinoContext(client, 'host@s.whatsapp.net', group);
  const players = [1, 2, 3].map(number => {
    const sender = `player${number}@s.whatsapp.net`;
    users.set(sender, { balance: 1000 });
    return casinoContext(client, sender, group);
  });
  await commands.casino(host, []);
  for (const player of players) await commands.casino(player, ['gabung']);
  await commands.casino(host, ['mulai']);
  for (const player of players) await commands.casino(player, ['bet', '100', '1']);

  assert.ok(edits.at(-1).text.includes('💥 ZONK'));
  assert.match(edits.at(-1).text, /Bandar menang/);
  for (const player of players) {
    assert.equal(users.get(player.sender).balance, 900);
  }
});

test('profile shows Member with underscore separators for non-owner users', async () => {
  let profileText = '';
  await commands.profile({
    sender: '628000000001@s.whatsapp.net',
    isOwner: false,
    m: { pushName: 'Member Test' },
    client: { getUser: () => ({ balance: 1000 }) },
    async reply(message) { profileText = message.text; },
  });

  assert.equal(
    profileText,
    'PROFILE\n____________________\nNama: Member Test\nRole: Member\nSaldo: *1.000 poin*\n____________________',
  );
});

test('accepting a player challenge animates a circular spinner before the result', async () => {
  const client = new EventEmitter();
  const edits = [];
  client.getUser = () => ({ balance: 1000 });
  client.settlePlayerWager = () => true;
  client.sendMessage = async (jid, message) => {
    edits.push(message);
    return { key: message.edit };
  };
  const group = `challenge-${randomUUID()}@g.us`;
  const challenger = '628000000011@s.whatsapp.net';
  const opponent = '628000000012@s.whatsapp.net';
  const replies = [];
  const makeContext = (sender, mention = false) => ({
    client,
    sender,
    jid: group,
    isGroup: true,
    m: mention
      ? { message: { extendedTextMessage: { contextInfo: { mentionedJid: [opponent] } } } }
      : {},
    async reply(message) {
      replies.push(message);
      return { key: { id: 'challenge-message' } };
    },
  });

  await commands.tantang(makeContext(challenger, true), ['25']);
  await commands.terima(makeContext(opponent));

  assert.deepEqual(
    edits.slice(0, 4).map(message => message.text),
    [
      '🎡 ◴ Mengundi pemenang...',
      '🎡 ◷ Mengundi pemenang...',
      '🎡 ◶ Mengundi pemenang...',
      '🎡 ◵ Mengundi pemenang...',
    ]
  );
  assert.match(edits.at(-1).text, /Hasil tantangan/);
  assert.ok(edits.at(-1).mentions.length === 2);
});

test('brat creates a white sticker from text and emoji', async () => {
  let sent;
  await commands.brat({
    jid: 'test@s.whatsapp.net',
    client: {
      sendMessage: async (jid, message) => { sent = { jid, message }; },
    },
    async reply() {},
  }, ['aku', 'gila', '😊']);

  assert.equal(sent.jid, 'test@s.whatsapp.net');
  assert.ok(Buffer.isBuffer(sent.message.sticker));
  assert.ok(sent.message.sticker.length > 100);
});

test('info user shows public details and does not claim IP location', async () => {
  const sender = '628111111111@s.whatsapp.net';
  const replies = [];
  const client = {
    isRegistered: target => target === sender,
    getUser: target => target === sender ? { balance: 2500 } : null,
    getUsers: () => [
      { id: '628222222222@s.whatsapp.net', balance: 3000 },
      { id: sender, balance: 2500 },
    ],
    isOwner: () => false,
  };
  await commands.info({
    sender,
    jid: sender,
    isOwner: false,
    mentions: [],
    m: { pushName: 'Budi' },
    client,
    async reply(message) { replies.push(message); },
  }, ['user']);

  assert.match(replies[0].text, /INFO USER/);
  assert.match(replies[0].text, /Indonesia/);
  assert.match(replies[0].text, /IP lokasi: Tidak dapat diakses/);
});

test('rank shows balance and leaderboard rank for registered users', async () => {
  const sender = '628111111111@s.whatsapp.net';
  const replies = [];
  const client = {
    isRegistered: target => target === sender,
    getUser: target => target === sender ? { balance: 2500 } : null,
    getUsers: () => [
      { id: '628222222222@s.whatsapp.net', balance: 3000 },
      { id: sender, balance: 2500 },
    ],
    isOwner: () => false,
  };
  await commands.rank({
    sender,
    mentions: [],
    m: { pushName: 'Budi' },
    client,
    async reply(message) { replies.push(message); },
  });

  assert.match(replies[0].text, /RANK USER/);
  assert.match(replies[0].text, /Rank: \*#2\*/);
  assert.match(replies[0].text, /2\.500 poin/);
});

test('info phone returns public phone metadata without a city claim', async () => {
  let text = '';
  await commands.info({
    async reply(message) { text = message.text; },
  }, ['628111111111']);

  assert.match(text, /INFO NOMOR/);
  assert.match(text, /Indonesia/);
  assert.match(text, /Kota\/Operator: Tidak tersedia/);
});

test('save supports quoted stickers and videos with matching extensions', async () => {
  const tmpDir = path.join('/tmp', `wa-bot-save-${randomUUID()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const replies = [];
  const downloadedPath = path.join(tmpDir, 'downloaded-sticker');
  fs.writeFileSync(downloadedPath, Buffer.from('sticker'));

  try {
    await commands.save({
      isQuoted: true,
      jid: 'test@s.whatsapp.net',
      client: {
        options: { tmpDir },
      },
      downloadQuotedMedia: async () => ({
        path: downloadedPath,
        type: 'stickerMessage',
      }),
      async reply(message) { replies.push(message); },
    }, ['badge']);
    assert.ok(fs.existsSync(path.join(tmpDir, 'badge.webp')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.match(replies[0]?.text || '', /Stiker disimpan/);
});

test('sendthis restores saved sticker and video types', async () => {
  const tmpDir = path.join('/tmp', `wa-bot-send-${randomUUID()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const stickerPath = path.join(tmpDir, 'badge.webp');
  const videoPath = path.join(tmpDir, 'clip.mp4');
  fs.writeFileSync(stickerPath, Buffer.from('sticker'));
  fs.writeFileSync(videoPath, Buffer.from('video'));
  const sent = [];

  try {
    await commands.sendthis({
      jid: 'test@s.whatsapp.net',
      client: {
        options: { tmpDir },
        sendMessage: async (jid, message) => { sent.push(message); },
      },
    }, ['badge']);
    await commands.sendthis({
      jid: 'test@s.whatsapp.net',
      client: {
        options: { tmpDir },
        sendMessage: async (jid, message) => { sent.push(message); },
      },
    }, ['clip']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.ok(sent[0].sticker);
  assert.ok(sent[1].video);
  assert.equal(sent[1].mimetype, 'video/mp4');
});
