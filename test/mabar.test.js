const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const MabarManager = require('../src/mabar');

function createClient() {
  const client = new EventEmitter();
  client.messages = [];
  client.sendMessage = async (jid, content) => {
    client.messages.push({ jid, content });
  };
  client.sock = {
    user: { id: 'bot@s.whatsapp.net' },
    relayMessage: async (jid, message) => {
      client.messages.push({ jid, content: message });
    },
  };
  return client;
}

function makeContext(client, sender, isGroup = false) {
  return {
    client,
    sender,
    senderAliases: [sender],
    privateJid: sender,
    jid: isGroup ? 'group@g.us' : sender,
    isGroup,
    m: { pushName: sender.split('@')[0] },
    replies: [],
    async reply(content) {
      this.replies.push(content.text);
    },
  };
}

function makeVotingGame() {
  return {
    id: 'test-game',
    group: 'group@g.us',
    phase: 'vote',
    round: 1,
    timer: null,
    votes: new Map(),
    players: [
      { id: '1@s.whatsapp.net', aliases: ['1@s.whatsapp.net'], privateJid: '1@s.whatsapp.net', number: 1, name: 'One', role: 'Impostor', alive: true },
      { id: '2@s.whatsapp.net', aliases: ['2@s.whatsapp.net'], privateJid: '2@s.whatsapp.net', number: 2, name: 'Two', role: 'Dokter', alive: true },
      { id: '3@s.whatsapp.net', aliases: ['3@s.whatsapp.net'], privateJid: '3@s.whatsapp.net', number: 3, name: 'Three', role: 'Sheriff', alive: true },
      { id: '4@s.whatsapp.net', aliases: ['4@s.whatsapp.net'], privateJid: '4@s.whatsapp.net', number: 4, name: 'Four', role: 'Crew', alive: true },
    ],
  };
}

test('starts with private role messages for a lobby of four', async () => {
  const client = createClient();
  const manager = new MabarManager(client);

  for (let index = 1; index <= 4; index++) {
    await manager.join(makeContext(client, `${index}@s.whatsapp.net`, true));
  }
  const game = manager.games.get('group@g.us');
  await manager.startFromCommand(makeContext(client, '1@s.whatsapp.net', true));

  assert.equal(game.phase, 'night');
  assert.deepEqual(
    game.players.map(player => player.role).sort(),
    ['Crew', 'Dokter', 'Impostor', 'Sheriff'].sort()
  );
  const roleMessages = client.messages.filter(message =>
    message.content.text?.startsWith('*GAME MABAR DIMULAI*')
  );
  assert.equal(roleMessages.length, 4);
  assert.ok(roleMessages.every(message => !message.jid.endsWith('@g.us')));
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('*MABAR • MALAM 1*')
  ));
  for (const message of roleMessages) {
    const text = message.content.text;
    if (text.includes('Role kamu: *Impostor*')) assert.match(text, /\.kill <nomor>/);
    if (text.includes('Role kamu: *Dokter*')) assert.match(text, /\.heal <nomor>/);
    if (text.includes('Role kamu: *Sheriff*')) assert.match(text, /\.shoot <nomor>/);
    if (text.includes('Role kamu: *Crew*')) assert.match(text, /ikuti voting saat siang/);
  }
  manager.clearTimer(game);
});

test('requires two votes to eliminate and reveals vote choices afterward', async () => {
  const client = createClient();
  const manager = new MabarManager(client);
  const game = makeVotingGame();
  manager.games.set(game.group, game);
  game.votes.set(2, 1);

  await manager.resolveVote(game);

  assert.equal(game.phase, 'night');
  assert.ok(game.players.every(player => player.alive));
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('minimal 2 suara')
  ));
  manager.clearTimer(game);
});

test('crew wins when the impostor receives at least two votes', async () => {
  const client = createClient();
  const manager = new MabarManager(client);
  const game = makeVotingGame();
  manager.games.set(game.group, game);
  const choices = [2, 1, 1, 1];

  for (let index = 0; index < game.players.length; index++) {
    const player = game.players[index];
    await manager.vote(makeContext(client, player.id), [String(choices[index])]);
  }

  assert.equal(manager.games.has(game.group), false);
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('Crew menang! Impostor berhasil dieliminasi.')
  ));
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('One → Two') && message.content.text?.includes('Two → One')
  ));
});

test('a wrong elimination gives the impostor the win', async () => {
  const client = createClient();
  const manager = new MabarManager(client);
  const game = makeVotingGame();
  manager.games.set(game.group, game);
  const choices = [2, 3, 2, 2];

  for (let index = 0; index < game.players.length; index++) {
    const player = game.players[index];
    await manager.vote(makeContext(client, player.id), [String(choices[index])]);
  }

  assert.equal(manager.games.has(game.group), false);
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('Impostor menang. Voting salah')
  ));
});

test('doctor saves the impostor target while sheriff eliminates the impostor', async () => {
  const client = createClient();
  const manager = new MabarManager(client);
  const game = makeVotingGame();
  game.phase = 'night';
  game.night = { kill: 4, heal: 4, shoot: 1 };
  manager.games.set(game.group, game);

  await manager.resolveNight(game);

  assert.equal(manager.games.has(game.group), false);
  assert.equal(game.players[0].alive, false);
  assert.equal(game.players[3].alive, true);
  assert.ok(client.messages.some(message =>
    message.content.text?.includes('Crew menang! Impostor berhasil dieliminasi.')
  ));
});

test('creates a private interactive vote list with a skip option', async () => {
  const client = createClient();
  const manager = new MabarManager(client);
  const game = makeVotingGame();
  await manager.sendVoteList(game, game.players[0]);

  const message = client.messages[0].content;
  const rows = message.listMessage.sections[0].rows;
  assert.equal(client.messages[0].jid, game.players[0].privateJid);
  assert.ok(rows.some(row => row.title === 'Abstain'));
  assert.ok(rows.some(row => row.rowId === 'mabar:test-game:vote:2'));
});
