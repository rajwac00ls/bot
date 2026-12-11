const { randomUUID } = require('crypto');
const { generateWAMessageFromContent } = require('@whiskeysockets/baileys');

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 10;
const LOBBY_TIMEOUT_MS = 60_000;
const PHASE_TIMEOUT_MS = 45_000;

class MabarManager {
  constructor(client) {
    this.client = client;
    this.games = new Map();
  }

  async handleCommand(ctx, command, args) {
    switch (command) {
      case 'mabar':
        return this.join(ctx);
      case 'mulai':
        return this.startFromCommand(ctx);
      case 'vote':
        return this.vote(ctx, args);
      case 'kill':
      case 'heal':
      case 'shoot':
        return this.nightAction(ctx, command, args);
      default:
        return undefined;
    }
  }

  async join(ctx) {
    if (!ctx.isGroup) {
      return ctx.reply({ text: 'Gunakan .mabar di grup.' });
    }

    let game = this.games.get(ctx.jid);
    if (game && game.phase !== 'lobby') {
      return ctx.reply({ text: 'Game di grup ini sedang berlangsung.' });
    }
    if (this.findGame(ctx)) {
      return ctx.reply({ text: 'Kamu sudah bergabung dalam game.' });
    }
    if (!game) {
      game = {
        id: randomUUID(),
        group: ctx.jid,
        phase: 'lobby',
        players: [],
        timer: null,
      };
      this.games.set(ctx.jid, game);
      this.schedule(game, LOBBY_TIMEOUT_MS, async () => {
        if (game.phase !== 'lobby') return;
        if (game.players.length >= MIN_PLAYERS) {
          await this.startGame(game);
        } else {
          await this.endGame(game, `Lobby dibatalkan karena pemain kurang dari ${MIN_PLAYERS}.`);
        }
      });
    }
    if (game.players.length >= MAX_PLAYERS) {
      return ctx.reply({ text: `Lobby sudah penuh (${MAX_PLAYERS} pemain).` });
    }

    const aliases = [...new Set(ctx.senderAliases || [ctx.sender])];
    const name = (ctx.m?.pushName || ctx.sender?.split('@')[0] || 'Pemain')
      .replace(/[@\r\n]/g, ' ')
      .slice(0, 24);
    game.players.push({
      id: ctx.sender,
      aliases,
      privateJid: ctx.privateJid || ctx.sender,
      name,
      alive: true,
    });

    const roster = game.players.map((player, index) => `${index + 1}. ${player.name}`).join('\n');
    await ctx.reply({
      text: `Kamu bergabung (${game.players.length}/${MAX_PLAYERS}).\n\n${roster}\n\n` +
        (game.players.length >= MIN_PLAYERS
          ? `Pemain cukup. Gunakan .mulai atau tunggu lobby (${Math.ceil(LOBBY_TIMEOUT_MS / 1000)} detik).`
          : `Menunggu minimal ${MIN_PLAYERS} pemain.`),
    });

    if (game.players.length === MAX_PLAYERS) await this.startGame(game);
  }

  async startFromCommand(ctx) {
    if (!ctx.isGroup) return ctx.reply({ text: 'Gunakan .mulai di grup.' });
    const game = this.games.get(ctx.jid);
    if (!game || game.phase !== 'lobby') {
      return ctx.reply({ text: 'Tidak ada lobby yang menunggu untuk dimulai.' });
    }
    if (!this.playerFor(game, ctx)) {
      return ctx.reply({ text: 'Bergabung dulu dengan .mabar sebelum memulai.' });
    }
    if (game.players.length < MIN_PLAYERS) {
      return ctx.reply({ text: `Minimal ${MIN_PLAYERS} pemain diperlukan untuk memulai.` });
    }
    await this.startGame(game);
  }

  async startGame(game) {
    if (game.phase !== 'lobby' || game.players.length < MIN_PLAYERS) return;
    this.clearTimer(game);
    game.phase = 'assigning';
    game.round = 1;

    const shuffled = [...game.players];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    shuffled[0].role = 'Impostor';
    shuffled[1].role = 'Dokter';
    shuffled[2].role = 'Sheriff';
    for (const player of shuffled.slice(3)) player.role = 'Crew';
    game.players.forEach((player, index) => { player.number = index + 1; });

    try {
      await Promise.all(game.players.map(player =>
        this.client.sendMessage(player.privateJid, {
          text: this.roleMessage(game, player),
        })
      ));
    } catch (error) {
      await Promise.allSettled(game.players.map(player =>
        this.client.sendMessage(player.privateJid, {
          text: 'Game dibatalkan karena pesan role tidak dapat dikirim. Pastikan chat pribadi dengan bot tersedia.',
        })
      ));
      await this.endGame(game, 'Game dibatalkan karena role tidak dapat dikirim ke semua pemain.');
      this.client.emit('command-error', { command: 'mabar-role-delivery', error });
      return;
    }

    await this.beginNight(game);
  }

  roleMessage(game, player) {
    const roster = game.players.map(p => `${p.number}. ${p.name}`).join('\n');
    const instructions = {
      Impostor: 'Pilih satu pemain untuk dieliminasi dengan .kill <nomor>.',
      Dokter: 'Pilih satu pemain untuk diselamatkan dengan .heal <nomor>.',
      Sheriff: 'Kamu punya satu tembakan selama game. Gunakan .shoot <nomor>.',
      Crew: 'Bertahan dan ikuti voting saat siang.',
    }[player.role];
    return `*GAME MABAR DIMULAI*\nRole kamu: *${player.role}*\nPemain: ${game.players.length}\nFase awal: Malam 1\n\n${instructions}\n` +
      'Aksi malam dikirim lewat chat pribadi dengan bot.\n\nDaftar pemain:\n' + roster;
  }

  async beginNight(game) {
    if (game.phase === 'ended') return;
    game.phase = 'night';
    game.night = { kill: null, heal: null, shoot: null };
    this.schedule(game, PHASE_TIMEOUT_MS, () => this.resolveNight(game));
    await this.sendGroup(game, `*MABAR • MALAM ${game.round}*\nAksi role dikirim lewat chat pribadi.\nWaktu: ${PHASE_TIMEOUT_MS / 1000} detik.`);
  }

  async nightAction(ctx, action, args) {
    if (ctx.isGroup) {
      return ctx.reply({ text: `Kirim .${action} <nomor> lewat chat pribadi dengan bot.` });
    }
    const game = this.findGame(ctx);
    const player = game && this.playerFor(game, ctx);
    if (!game || !player || game.phase !== 'night') {
      return ctx.reply({ text: 'Tidak ada aksi malam aktif untuk akunmu.' });
    }
    if (!player.alive) return ctx.reply({ text: 'Kamu sudah tereliminasi.' });

    const requiredRole = { kill: 'Impostor', heal: 'Dokter', shoot: 'Sheriff' }[action];
    if (player.role !== requiredRole) {
      return ctx.reply({ text: `Hanya ${requiredRole} yang dapat memakai .${action}.` });
    }
    if (action === 'shoot' && player.shotUsed) {
      return ctx.reply({ text: 'Jatah tembakan sheriff sudah digunakan.' });
    }
    if (game.night[action] !== null) {
      return ctx.reply({ text: `Kamu sudah memilih aksi ${action} untuk malam ini.` });
    }

    const targetNumber = Number(args[0]);
    const target = game.players.find(candidate => candidate.number === targetNumber && candidate.alive);
    if (!Number.isInteger(targetNumber) || !target) {
      return ctx.reply({ text: 'Nomor target tidak valid atau pemain sudah tereliminasi.' });
    }
    if (target === player && action !== 'heal') {
      return ctx.reply({ text: 'Kamu tidak dapat memilih dirimu sendiri.' });
    }

    game.night[action] = target.number;
    if (action === 'shoot') player.shotUsed = true;
    await ctx.reply({ text: `Pilihan ${action} dicatat secara rahasia.` });
  }

  async resolveNight(game) {
    if (game.phase !== 'night') return;
    game.phase = 'resolving';
    const { kill, heal, shoot } = game.night;
    const deaths = [];
    const eliminate = player => {
      if (!player || !player.alive) return;
      player.alive = false;
      deaths.push(player);
    };

    if (kill !== null && kill !== heal) {
      eliminate(game.players.find(player => player.number === kill));
    }
    if (shoot !== null) {
      const sheriff = game.players.find(player => player.role === 'Sheriff');
      const target = game.players.find(player => player.number === shoot);
      if (target?.alive) {
        if (target.role === 'Impostor') eliminate(target);
        else eliminate(sheriff);
      }
    }

    const announcement = deaths.length
      ? `Malam ${game.round} berakhir.\n${deaths.map(player => `${player.name} tereliminasi (${player.role}).`).join('\n')}`
      : `Malam ${game.round} berakhir. Tidak ada pemain yang tereliminasi.`;
    await this.sendGroup(game, announcement);

    if (await this.checkVictory(game)) return;
    await this.beginVote(game);
  }

  async beginVote(game) {
    if (game.phase === 'ended') return;
    game.phase = 'vote';
    game.votes = new Map();
    this.schedule(game, PHASE_TIMEOUT_MS, () => this.resolveVote(game));
    await this.sendGroup(game, `*MABAR • VOTING*\nPilih secara pribadi dalam ${PHASE_TIMEOUT_MS / 1000} detik.\nPilihan dan nama pemilih diumumkan setelah voting ditutup.`);

    const voters = game.players.filter(player => player.alive);
    await Promise.all(voters.map(async player => {
      try {
        await this.sendVoteList(game, player);
      } catch {
        try {
          await this.client.sendMessage(player.privateJid, {
            text: `Pilih target voting dengan .vote <nomor> atau .vote skip.\n\n${this.aliveRoster(game, player)}`,
          });
        } catch (error) {
          this.client.emit('command-error', { command: 'mabar-vote-delivery', error });
          await this.sendGroup(game, 'Satu atau beberapa pemain tidak menerima pesan voting. Kirim .vote <nomor> lewat chat pribadi dengan bot.');
        }
      }
    }));
  }

  async sendVoteList(game, voter) {
    const sock = this.client.sock;
    const rows = game.players
      .filter(player => player.alive && player !== voter)
      .map(player => ({
        rowId: `mabar:${game.id}:vote:${player.number}`,
        title: `${player.number}. ${player.name}`.slice(0, 24),
        description: 'Pilih untuk dieliminasi',
      }));
    rows.push({
      rowId: `mabar:${game.id}:vote:skip`,
      title: 'Abstain',
      description: 'Tidak memilih pemain',
    });
    const message = generateWAMessageFromContent(voter.privateJid, {
      listMessage: {
        title: 'Voting Mabar',
        description: 'Pilihanmu hanya akan diumumkan setelah voting ditutup.',
        buttonText: 'Pilih pemain',
        listType: 1,
        sections: [{ title: 'Pemain hidup', rows }],
      },
    }, { userJid: sock.user.id });
    await sock.relayMessage(voter.privateJid, message.message, { messageId: message.key.id });
  }

  aliveRoster(game, voter) {
    return game.players
      .filter(player => player.alive && player !== voter)
      .map(player => `${player.number}. ${player.name}`)
      .join('\n');
  }

  async vote(ctx, args) {
    if (ctx.isGroup) return ctx.reply({ text: 'Vote harus dikirim lewat chat pribadi dengan bot.' });
    const game = this.findGame(ctx);
    if (!game || game.phase !== 'vote') {
      return ctx.reply({ text: 'Tidak ada voting yang sedang berlangsung.' });
    }
    const player = this.playerFor(game, ctx);
    if (!player || !player.alive) return ctx.reply({ text: 'Hanya pemain yang masih hidup yang dapat vote.' });

    const choice = args[0]?.toLowerCase();
    if (!choice) return ctx.reply({ text: 'Format: .vote <nomor pemain|skip>' });
    const targetNumber = choice === 'skip' ? null : Number(choice);
    if (targetNumber !== null) {
      const target = game.players.find(candidate => candidate.number === targetNumber && candidate.alive);
      if (!Number.isInteger(targetNumber) || !target || target === player) {
        return ctx.reply({ text: 'Nomor target tidak valid. Kamu tidak dapat vote diri sendiri.' });
      }
    }
    await this.castVote(game, player, targetNumber, ctx);
  }

  async handleMessage(ctx) {
    const selection = ctx.selectionId;
    if (!selection || !selection.startsWith('mabar:')) return;
    const [, gameId, action, rawTarget] = selection.split(':');
    if (action !== 'vote') return;
    const game = [...this.games.values()].find(candidate => candidate.id === gameId);
    const player = game && this.playerFor(game, ctx);
    if (!game || game.phase !== 'vote' || !player || !player.alive) {
      return ctx.reply({ text: 'Pilihan voting ini sudah tidak aktif.' });
    }
    const targetNumber = rawTarget === 'skip' ? null : Number(rawTarget);
    if (targetNumber !== null) {
      const target = game.players.find(candidate => candidate.number === targetNumber && candidate.alive);
      if (!target || target === player) {
        return ctx.reply({ text: 'Target voting tidak lagi tersedia.' });
      }
    }
    await this.castVote(game, player, targetNumber, ctx);
  }

  async castVote(game, player, targetNumber, ctx) {
    if (game.phase !== 'vote') return ctx.reply({ text: 'Voting sudah ditutup.' });
    game.votes.set(player.number, targetNumber);
    await ctx.reply({ text: 'Vote kamu tercatat secara rahasia.' });
    const aliveCount = game.players.filter(candidate => candidate.alive).length;
    if (game.votes.size >= aliveCount) await this.resolveVote(game);
  }

  async resolveVote(game) {
    if (game.phase !== 'vote') return;
    this.clearTimer(game);
    game.phase = 'resolving';

    const counts = new Map();
    for (const target of game.votes.values()) {
      if (target !== null) counts.set(target, (counts.get(target) || 0) + 1);
    }
    const highest = Math.max(0, ...counts.values());
    const leaders = [...counts.entries()].filter(([, count]) => count === highest);
    const ejected = highest >= 2 && leaders.length === 1
      ? game.players.find(player => player.number === leaders[0][0])
      : null;
    const reveal = [...game.votes.entries()].map(([voterNumber, targetNumber]) => {
      const voter = game.players.find(player => player.number === voterNumber);
      const target = game.players.find(player => player.number === targetNumber);
      return `${voter?.name || `Pemain ${voterNumber}`} → ${target?.name || 'Abstain'}`;
    }).join('\n') || 'Tidak ada vote masuk.';
    const tally = [...counts.entries()].map(([number, count]) => {
      const target = game.players.find(player => player.number === number);
      return `${target?.name || `Pemain ${number}`}: ${count}`;
    }).join('\n');

    await this.sendGroup(game, `Voting ditutup.\n\nPilihan:\n${reveal}\n\nPerolehan suara:\n${tally || 'Tidak ada suara.'}`);
    if (!ejected) {
      await this.sendGroup(game, 'Tidak ada pemain yang tereliminasi karena voting seri, abstain, atau belum ada target yang memperoleh minimal 2 suara.');
      game.round += 1;
      await this.beginNight(game);
      return;
    }

    ejected.alive = false;
    await this.sendGroup(game, `${ejected.name} tereliminasi (${ejected.role}).`);
    if (ejected.role === 'Impostor') {
      await this.endGame(game, 'Crew menang! Impostor berhasil dieliminasi.');
    } else {
      await this.endGame(game, `Impostor menang. Voting salah dan ${ejected.name} adalah ${ejected.role}.`);
    }
  }

  async checkVictory(game) {
    if (!game.players.some(player => player.alive && player.role === 'Impostor')) {
      await this.endGame(game, 'Crew menang! Impostor berhasil dieliminasi.');
      return true;
    }
    const crewAlive = game.players.filter(player => player.alive && player.role !== 'Impostor').length;
    if (crewAlive <= 1) {
      await this.endGame(game, 'Impostor menang karena crew tidak lagi dapat menghentikannya.');
      return true;
    }
    return false;
  }

  async endGame(game, message) {
    this.clearTimer(game);
    game.phase = 'ended';
    this.games.delete(game.group);
    await this.sendGroup(game, message);
  }

  findGame(ctx) {
    const aliases = new Set(ctx.senderAliases || [ctx.sender]);
    return [...this.games.values()].find(game =>
      game.players.some(player => player.aliases.some(alias => aliases.has(alias)))
    ) || null;
  }

  playerFor(game, ctx) {
    const aliases = new Set(ctx.senderAliases || [ctx.sender]);
    return game.players.find(player => player.aliases.some(alias => aliases.has(alias))) || null;
  }

  schedule(game, delay, callback) {
    this.clearTimer(game);
    game.timer = setTimeout(() => {
      game.timer = null;
      Promise.resolve(callback()).catch(error => {
        this.client.emit('command-error', { command: 'mabar-timer', error });
      });
    }, delay);
    game.timer.unref?.();
  }

  clearTimer(game) {
    if (game.timer) clearTimeout(game.timer);
    game.timer = null;
  }

  async sendGroup(game, text) {
    try {
      await this.client.sendMessage(game.group, { text });
    } catch (error) {
      this.client.emit('command-error', { command: 'mabar-announcement', error });
    }
  }
}

module.exports = MabarManager;
