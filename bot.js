process.on('uncaughtException', (err) => {
  if (err.message?.includes('Bad MAC')) return;
  console.error('❌ Error:', err.message);
});

const WAClient = require('./src/client');
const { handleGameAnswer, handleAfkMessage, ...commands } = require('./src/commands');
const MabarManager = require('./src/mabar');
const pino = require('pino');

const bot = new WAClient({
  sessionPath: './sessions',
  prefix: '.',
  ownerNumber: '62895338059020', // ganti nomor owner
  phoneNumber: '62895338059020', // ganti nomor WA bot (untuk pairing)
  logger: pino({ level: 'fatal' }),
});
const mabar = new MabarManager(bot);

for (const [name, fn] of Object.entries(commands)) {
  bot.addCommand(name, fn);
}

for (const name of ['mabar', 'mulai', 'vote', 'kill', 'heal', 'shoot']) {
  bot.addCommand(name, (ctx, args) => mabar.handleCommand(ctx, name, args));
}

bot.use(async (ctx, next) => {
  if (ctx.text?.startsWith(bot.options.prefix)) {
    const num = ctx.sender?.split('@')[0] || '?';
    console.log(`[CMD] ${num}: ${ctx.text}`);

    const commandName = ctx.text.slice(bot.options.prefix.length).trim().split(/\s+/)[0]?.toLowerCase();
    const registrationExempt = ['daftar', 'menu', 'info', 'ping', 'brat', 'vote', 'kill', 'heal', 'shoot'];
    if (
      !ctx.fromMe &&
      !ctx.isOwner &&
      commandName &&
      !registrationExempt.includes(commandName) &&
      !ctx.isRegistered
    ) {
      await ctx.reply({ text: `📝 Daftar dulu untuk memakai fitur bot: ${bot.options.prefix}daftar` });
      return;
    }
  }
  await next();
});

bot.on('message', ctx => {
  mabar.handleMessage(ctx).catch(error => {
    bot.emit('command-error', { command: 'mabar', error, ctx });
  });
  handleAfkMessage(ctx).catch(error => {
    bot.emit('command-error', { command: 'afk', error, ctx });
  });
  if (!ctx.text?.startsWith(bot.options.prefix)) {
    handleGameAnswer(ctx).catch(error => {
      bot.emit('command-error', { command: 'game', error, ctx });
    });
  }
});

bot.on('connected', () => {
  console.log('✅ Bot terhubung!');
  console.log('Commands:', bot.getCommands().map(c => `.${c}`).join(', ') + '\n');
});

bot.on('message-deleted', ({ deleted }) => {
  console.log(`🗑️ Dihapus: ${deleted.sender?.split('@')[0]} — "${deleted.content}"`);
});

bot.on('disconnected', ({ code, willReconnect }) => {
  console.log(`⚠️  Disconnect (${code}) — reconnect: ${willReconnect}`);
});

bot.on('command-error', ({ command, error }) => {
  console.error(`❌ [${command}] ${error.message}`);
});

bot.on('call', ({ from }) => {
  console.log(`📞 Panggilan dari: ${from}`);
});

console.log('🚀 Menghubungkan...\n');
bot.connect();
