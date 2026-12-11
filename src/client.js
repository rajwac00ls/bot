const {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  downloadMediaMessage,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const path = require('path');
const fs = require('fs');
const readline = require('readline');
const EventEmitter = require('events');

const loadJSON = (file) => {
  if (!fs.existsSync(file)) fs.writeFileSync(file, '[]');
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
};

const saveJSON = (file, data) => {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
};

class WAClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = {
      sessionPath: options.sessionPath || './sessions',
      prefix: options.prefix || '.',
      logger: options.logger || pino({ level: 'fatal' }),
      ownerNumber: options.ownerNumber?.replace(/\D/g, '') || null,
      phoneNumber: options.phoneNumber || null,
      tmpDir: options.tmpDir || './tmp',
      cacheFile: options.cacheFile || './cache.json',
      ownerFile: options.ownerFile || './owner.json',
      memberFile: options.memberFile || './member.json',
      userFile: options.userFile || './users.json',
      settingsFile: options.settingsFile || './settings.json',
      ...options,
    };
    if (this.options.ownerNumber) {
      this.options.ownerNumber = this.options.ownerNumber.replace(/\D/g, '');
    }
    this.sock = null;
    this.stopping = false;
    this.afkUsers = new Map();
    this.commands = new Map();
    this.middlewares = [];
    this._ensureFiles();
  }

  _ensureFiles() {
    if (!fs.existsSync(this.options.tmpDir)) fs.mkdirSync(this.options.tmpDir, { recursive: true });
    if (!fs.existsSync(this.options.cacheFile)) fs.writeFileSync(this.options.cacheFile, '{}');
    if (!fs.existsSync(this.options.memberFile)) fs.writeFileSync(this.options.memberFile, '[]');
    if (!fs.existsSync(this.options.userFile)) fs.writeFileSync(this.options.userFile, '[]');
    if (!fs.existsSync(this.options.settingsFile)) fs.writeFileSync(this.options.settingsFile, '{}');

    // owner.json: array of { number, lid }
    if (!fs.existsSync(this.options.ownerFile)) {
      const initial = this.options.ownerNumber
        ? [{ number: this.options.ownerNumber, lid: null }]
        : [];
      fs.writeFileSync(this.options.ownerFile, JSON.stringify(initial, null, 2));
    } else {
      // Pastikan ownerNumber dari config selalu ada di owner.json
      if (this.options.ownerNumber) {
        const owners = loadJSON(this.options.ownerFile);
        if (!owners.some(o => o.number === this.options.ownerNumber)) {
          owners.push({ number: this.options.ownerNumber, lid: null });
          saveJSON(this.options.ownerFile, owners);
        }
      }
    }
  }

  // ─── Cache ───────────────────────────────────────────────
  loadCache() {
    try {
      const content = fs.readFileSync(this.options.cacheFile, 'utf-8').trim();
      return content ? JSON.parse(content) : {};
    } catch {
      fs.writeFileSync(this.options.cacheFile, '{}');
      return {};
    }
  }

  saveCache(cache) {
    fs.writeFileSync(this.options.cacheFile, JSON.stringify(cache, null, 2));
  }

  addToCache(msg) {
    const { id, sender, remoteJid, content, type } = msg;
    if (!id || !content) return;
    const cache = this.loadCache();
    cache[id] = { id, sender, remoteJid, content, type, timestamp: Date.now(), deleted: false };
    this.saveCache(cache);
  }

  cleanOldCache() {
    const cache = this.loadCache();
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    for (const id in cache) {
      if (now - cache[id].timestamp > sevenDays) delete cache[id];
    }
    this.saveCache(cache);
  }

  markDeleted(sender, remoteJid) {
    const cache = this.loadCache();
    const prev = Object.values(cache)
      .filter(e => e.sender === sender && e.remoteJid === remoteJid && !e.deleted && e.content)
      .sort((a, b) => b.timestamp - a.timestamp)[0];
    if (prev) {
      prev.deleted = true;
      cache[prev.id] = prev;
      this.saveCache(cache);
      return prev;
    }
    return null;
  }

  getDeletedMessages(remoteJid, { jam, tanggal, tahun } = {}) {
    const cache = this.loadCache();
    return Object.values(cache).filter(e => {
      if (!e.deleted || e.remoteJid !== remoteJid) return false;
      if (!jam && !tanggal && !tahun) return true;
      const date = new Date(e.timestamp + 7 * 60 * 60 * 1000);
      return (
        date.getUTCHours() === parseInt(jam) &&
        date.getUTCDate() === parseInt(tanggal) &&
        date.getUTCFullYear() === parseInt(tahun)
      );
    });
  }

  // ─── Owner & Member ──────────────────────────────────────

  // Auto-link LID ke owner.json saat owner kirim pesan di group
  _captureOwnerLid(sender) {
    if (!sender?.includes('@lid')) return;
    const lid = sender.split('@')[0];
    const owners = loadJSON(this.options.ownerFile);
    const entry = owners.find(o => o.number === this.options.ownerNumber);
    if (entry && entry.lid !== lid) {
      entry.lid = lid;
      saveJSON(this.options.ownerFile, owners);
      console.log(`🔑 Owner LID captured: ${lid} → ${entry.number}`);
    }
  }

  // Auto-link LID ke member.json saat member kirim pesan di group
  autoCaptureLID(sender) {
    if (!sender?.includes('@lid')) return;
    const lid = sender.split('@')[0];
    // Jangan link LID owner ke member.json
    const owners = loadJSON(this.options.ownerFile);
    if (owners.some(o => o.lid === lid)) return;
    const members = loadJSON(this.options.memberFile);
    if (members.some(m => m.lid === lid)) return;
    const pendingIndex = members.findIndex(m => m.lid === null);
    if (pendingIndex !== -1) {
      members[pendingIndex].lid = lid;
      saveJSON(this.options.memberFile, members);
      console.log(`🔗 Member LID linked: ${lid} → ${members[pendingIndex].number}`);
    }
  }

  isOwner(sender) {
    if (!sender || !this.options.ownerNumber) return false;
    const raw = sender.split('@')[0];
    const isLid = sender.includes('@lid');
    if (!isLid) return raw === this.options.ownerNumber;

    const owners = loadJSON(this.options.ownerFile);
    const configuredOwner = owners.find(owner => owner.number === this.options.ownerNumber);
    return configuredOwner?.lid === raw;
  }

  setAfk(sender, reason = '', aliases = []) {
    const status = {
      reason,
      since: Date.now(),
      aliases: [...new Set([sender, ...aliases].filter(Boolean))],
    };
    for (const alias of status.aliases) this.afkUsers.set(alias, status);
    return status;
  }

  getAfk(sender) {
    return this.afkUsers.get(sender) || null;
  }

  clearAfk(sender) {
    const status = this.getAfk(sender);
    for (const alias of status?.aliases || [sender]) this.afkUsers.delete(alias);
    return status;
  }

  isMember(sender) {
    if (this.isOwner(sender)) return true;
    if (!sender) return false;
    const raw = sender.split('@')[0];
    const members = loadJSON(this.options.memberFile);
    return members.some(m => m.number === raw || m.lid === raw);
  }

  addMember(number) {
    number = number.replace(/\D/g, '');
    const members = loadJSON(this.options.memberFile);
    if (members.some(m => m.number === number)) return false;
    members.push({ number, lid: null });
    saveJSON(this.options.memberFile, members);
    return true;
  }

  removeMember(number) {
    number = number.replace(/\D/g, '');
    let members = loadJSON(this.options.memberFile);
    if (!members.some(m => m.number === number)) return false;
    members = members.filter(m => m.number !== number);
    saveJSON(this.options.memberFile, members);
    return true;
  }

  getMembers() {
    return loadJSON(this.options.memberFile);
  }

  isRegistered(sender) {
    if (!sender) return false;
    return loadJSON(this.options.userFile).some(user => user.id === sender);
  }

  registerUser(sender) {
    if (!sender || this.isRegistered(sender)) return false;
    const users = loadJSON(this.options.userFile);
    users.push({ id: sender, balance: 1000, dailyAt: 0, workAt: 0 });
    saveJSON(this.options.userFile, users);
    return true;
  }

  getUser(sender) {
    if (!sender) return null;
    const user = loadJSON(this.options.userFile).find(entry => entry.id === sender);
    return user ? { ...user } : null;
  }

  getUsers() {
    return loadJSON(this.options.userFile).map(user => ({ ...user }));
  }

  updateUser(sender, updates) {
    const users = loadJSON(this.options.userFile);
    const user = users.find(entry => entry.id === sender);
    if (!user) return false;
    Object.assign(user, updates);
    saveJSON(this.options.userFile, users);
    return true;
  }

  settlePlayerWager(playerOneId, playerTwoId, amount, winnerId) {
    if (
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      playerOneId === playerTwoId ||
      ![playerOneId, playerTwoId].includes(winnerId)
    ) return false;
    const users = loadJSON(this.options.userFile);
    const playerOne = users.find(user => user.id === playerOneId);
    const playerTwo = users.find(user => user.id === playerTwoId);
    if (!playerOne || !playerTwo || playerOne.balance < amount || playerTwo.balance < amount) return false;

    if (winnerId === playerOneId) {
      playerOne.balance += amount;
      playerTwo.balance -= amount;
    } else {
      playerOne.balance -= amount;
      playerTwo.balance += amount;
    }
    saveJSON(this.options.userFile, users);
    return true;
  }

  getSetting(name, fallback) {
    const settings = JSON.parse(fs.readFileSync(this.options.settingsFile, 'utf8'));
    return settings[name] ?? fallback;
  }

  setSetting(name, value) {
    const settings = JSON.parse(fs.readFileSync(this.options.settingsFile, 'utf8'));
    settings[name] = value;
    saveJSON(this.options.settingsFile, settings);
  }

  // ─── Tmp / Media ─────────────────────────────────────────
  clearDirectory(dir) {
    dir = dir || this.options.tmpDir;
    if (!fs.existsSync(dir)) return;
    for (const file of fs.readdirSync(dir)) {
      fs.unlinkSync(path.join(dir, file));
    }
  }

  async downloadMedia(message) {
    const tmpPath = path.join(this.options.tmpDir, `media_${Date.now()}`);
    const buffer = await downloadMediaMessage(message, 'buffer', {});
    fs.writeFileSync(tmpPath, buffer);
    return tmpPath;
  }

  async downloadQuotedMedia(message) {
    const quoted =
      message?.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
      message?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (!quoted) throw new Error('Tidak ada quoted message');
    const type = Object.keys(quoted)[0];
    const fakeMsg = { message: quoted, key: { remoteJid: message.key?.remoteJid || '' } };
    const tmpPath = path.join(this.options.tmpDir, `quoted_${Date.now()}`);
    const buffer = await downloadMediaMessage(fakeMsg, 'buffer', {});
    fs.writeFileSync(tmpPath, buffer);
    return { path: tmpPath, type };
  }

  // ─── Connect ─────────────────────────────────────────────
  async connect() {
    if (this.stopping) return this;

    const { state, saveCreds } = await useMultiFileAuthState(
      path.resolve(this.options.sessionPath)
    );
    const { version } = await fetchLatestBaileysVersion();

    this.sock = makeWASocket({
      version,
      logger: this.options.logger,
      printQRInTerminal: false,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, this.options.logger),
      },
      generateHighQualityLinkPreview: true,
    });

    this.sock.ev.on('creds.update', saveCreds);
    this.sock.ev.on('connection.update', u => this._onConnectionUpdate(u));
    this.sock.ev.on('messages.upsert', m => this._onMessage(m));
    this.sock.ev.on('call', calls => calls.forEach(c => this.emit('call', { from: c.from, call: c })));

    if (!this.sock.authState.creds.registered) {
      let phone = this.options.phoneNumber;
      if (!phone) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        phone = await new Promise(res => rl.question('Masukkan nomor WA (contoh: 628xxx): ', ans => { rl.close(); res(ans.trim()); }));
      }
      phone = phone.replace(/\D/g, '');
      setTimeout(async () => {
        const code = await this.sock.requestPairingCode(phone);
        console.log(`\n🔑 Pairing Code: ${code}`);
        console.log('Masukkan di WhatsApp → Perangkat Tertaut → Tautkan dengan Nomor Telepon\n');
      }, 3000);
    }

    return this;
  }

  _onConnectionUpdate(update) {
    const { connection, lastDisconnect } = update;
    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = !this.stopping && code !== DisconnectReason.loggedOut;
      this.emit('disconnected', { code, willReconnect: shouldReconnect });
      if (shouldReconnect) setTimeout(() => this.connect(), 3000);
      else if (!this.stopping) console.log('Logged out. Hapus folder sessions/ lalu jalankan ulang.');
    }
    if (connection === 'open') this.emit('connected');
  }

  async _onMessage({ messages, type }) {
    if (type !== 'notify') return;

    for (const m of messages) {
      if (!m.message) continue;

      const jid = m.key.remoteJid;
      const isGroup = jid?.endsWith('@g.us');
      const sender = isGroup ? m.key.participant : m.key.remoteJid;
      const fromMe = m.key.fromMe;
      const msgContent = m.message;

      const content =
        msgContent?.conversation ||
        msgContent?.extendedTextMessage?.text ||
        msgContent?.imageMessage?.caption ||
        msgContent?.videoMessage?.caption ||
        msgContent?.listResponseMessage?.singleSelectReply?.selectedRowId ||
        '';

      const msgType =
        msgContent?.imageMessage ? 'image' :
        msgContent?.videoMessage ? 'video' :
        msgContent?.audioMessage ? 'audio' :
        msgContent?.documentMessage ? 'document' :
        'text';

      const contextInfo = msgContent?.extendedTextMessage?.contextInfo;
      const senderAliases = [...new Set([
        sender,
        m.key.participantPn,
        m.key.participantLid,
        m.key.senderPn,
        m.key.senderLid,
        ...(!isGroup ? [m.key.remoteJid] : []),
      ].filter(Boolean))];
      const privateJid = isGroup
        ? (m.key.participantPn || sender)
        : (m.key.senderPn || sender);
      const isQuoted = !!contextInfo?.quotedMessage;
      const quotedMessage = contextInfo?.quotedMessage || null;

      // Capture LID sebelum cek isOwner/isMember
      if (!fromMe && sender) {
        this._captureOwnerLid(sender);
        this.autoCaptureLID(sender);
      }

      const ctx = {
        id: m.key.id,
        m,
        message: m,
        remoteJid: jid,
        jid,
        sender,
        senderAliases,
        privateJid,
        mentions: contextInfo?.mentionedJid || [],
        selectionId: msgContent?.listResponseMessage?.singleSelectReply?.selectedRowId || null,
        fromMe,
        isGroup,
        content,
        text: content,
        type: msgType,
        isQuoted,
        quotedMessage,
        isOwner: sender ? this.isOwner(sender) : false,
        isMember: sender ? this.isMember(sender) : false,
        isRegistered: sender ? this.isRegistered(sender) : false,
        sock: this.sock,
        client: this,
        reply: (c) => this.sendMessage(jid, c, { quoted: m }),
        react: (emoji) => this.sock.sendMessage(jid, { react: { text: emoji, key: m.key } }),
        sendText: (text) => this.sendMessage(jid, { text }),
        downloadMedia: () => this.downloadMedia(m),
        downloadQuotedMedia: () => this.downloadQuotedMedia(m),
      };

      // Anti-delete
      if (!content && !fromMe) {
        const deleted = this.markDeleted(sender, jid);
        if (deleted) this.emit('message-deleted', { deleted, ctx });
        continue;
      }

      if (!fromMe) {
        this.addToCache(ctx);
        this.cleanOldCache();
      }

      let idx = 0;
      const next = async () => {
        if (idx < this.middlewares.length) await this.middlewares[idx++](ctx, next);
      };
      await next();

      this.emit('message', ctx);

      if (content && content.startsWith(this.options.prefix)) {
        const [cmdName, ...args] = content.slice(this.options.prefix.length).trim().split(/\s+/);
        const command = this.commands.get(cmdName.toLowerCase());
        if (command) {
          try {
            await command(ctx, args);
          } catch (err) {
            this.emit('command-error', { command: cmdName, error: err, ctx });
          }
        } else {
          this.emit('command-not-found', { name: cmdName, ctx });
        }
      }
    }
  }

  use(fn) {
    this.middlewares.push(fn);
    return this;
  }

  addCommand(name, fn) {
    this.commands.set(name.toLowerCase(), fn);
    return this;
  }

  async sendMessage(jid, content, options = {}) {
    return this.sock.sendMessage(jid, content, options);
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.sock?.end();
  }

  getCommands() {
    return [...this.commands.keys()];
  }
}

module.exports = WAClient;
