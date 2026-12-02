// ThePact Platform — server entry point
const http = require('http');
const path = require('path');
const config = require('./config');
const app = require('./app');
const { setupWebSocket } = require('./ws/broadcast');
const { trackError } = require('./middleware/errorHandler');

const server = http.createServer(app);

// Auto-run pending DB migrations on startup
(async () => {
  try {
    const { execSync } = require('child_process');
    const out = execSync('node scripts/run-new-migrations.js', {
      cwd: path.join(__dirname, '..'),
      timeout: 30000,
      env: { ...process.env }
    }).toString();
    if (!out.includes('Nothing to do')) console.log('[startup] migrations:', out.trim());
    setTimeout(() => require('./services/system-watch').migrationSignal(true).catch(() => {}), 5000);
  } catch (err) {
    console.error('[startup] migration warning:', err.stderr?.toString() || err.message);
    const detail = err.stderr?.toString() || err.stdout?.toString() || err.message;
    setTimeout(() => require('./services/system-watch').migrationSignal(false, detail).catch(() => {}), 5000);
  }
})();

// Uncaught errors
process.on('uncaughtException', (err) => { trackError('uncaughtException', err); });
process.on('unhandledRejection', (reason) => { trackError('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason))); });

// Start
// Н7.1 (25.11.2026): само вътре — отвън се влиза единствено през Nginx (HTTPS). Преди слушаше
// на *:3000 и с хедър X-Forwarded-Proto можеше да се заобиколи. HOST=0.0.0.0 връща старото.
server.listen(config.PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`\n  ThePact Platform running at http://localhost:${config.PORT}`);
  console.log(`  Environment: ${config.IS_PRODUCTION ? 'PRODUCTION' : 'development'}`);
  console.log(`  Database: ${config.DATABASE_URL.replace(/:[^:@]+@/, ':***@')}\n`);
});

// WebSocket
setupWebSocket(server);

// Basecamp токените в базата → криптирани (еднократно за старите записи; после само при запис)
require('./services/token-crypto').encryptExistingTokens().catch((e) => console.error('[token-crypto]', e.message));

// Init services (non-blocking, safe to fail if tables don't exist yet)
const { initEmail } = require('./services/email');
const { initDailyReport } = require('./services/daily-report');
const { initKpScheduler } = require('./services/kp-scheduler');
const { initPush } = require('./services/push');
const { initGcalAlerts } = require('./services/gcal-alerts');
const { initBcTeamSync } = require('./services/bc-team');
const { initKpResults } = require('./services/kp-results');
const { initPmAgent } = require('./services/pm-agent/snapshot');
const { initPmDigest } = require('./services/pm-agent/digest');
const { initTimeSweeper } = require('./services/time-sweeper');
const { initDevQueue } = require('./services/dev-queue');
const { initDevChat } = require('./services/dev-chat');
const { initContentAgent } = require('./services/content-agent/trigger');
const { initStrategyAgent } = require('./services/strategy-agent');
const { initPcWatch } = require('./services/pc-watch');
const { initOvertimeDigest } = require('./services/overtime-digest');
const { initSystemWatch } = require('./services/system-watch');
const { initBlackCards } = require('./services/black-cards');
const { initCommentReminders } = require('./services/comment-reminders');
const { initPreprodAlerts } = require('./services/preprod-alerts');
setTimeout(() => {
  initEmail();
  initDailyReport();
  initKpScheduler();
  initPush();
  initGcalAlerts();
  initBcTeamSync();
  initKpResults();
  initPmAgent();
  initPmDigest();
  initTimeSweeper();
  // колоните за етапа (Pre-/Production/Post-) — миграциите не се прилагат сами
  require("./routes/time").ensureStageColumns()
    .catch((e) => console.warn("[time] колоните за етапа:", e.message));
  initDevQueue();
  initDevChat();
  initContentAgent();
  initStrategyAgent();
  initPcWatch();
  initOvertimeDigest();
  initSystemWatch();
  initBlackCards();
  initCommentReminders();
  initPreprodAlerts();
}, 2000);

// Auto-cleanup: permanently delete cards that have been in trash for 30+ days
async function purgeOldTrash() {
  try {
    const { execute } = require('./db/pool');
    await execute(`DELETE FROM cards WHERE trashed_at IS NOT NULL AND trashed_at < NOW() - INTERVAL '30 days'`);
  } catch (err) {
    console.error('[trash] purge error:', err.message);
  }
}
setTimeout(purgeOldTrash, 5000); // run shortly after startup
setInterval(purgeOldTrash, 60 * 60 * 1000); // then every hour
