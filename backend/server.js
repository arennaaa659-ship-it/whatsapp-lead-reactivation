require('dotenv').config();

const path = require('path');
const express = require('express');
const { pool, testConnection } = require('./config/database');
const webhookRoutes = require('./routes/webhookRoutes');
const authRoutes = require('./routes/authRoutes');
const leadsRoutes = require('./routes/leads');
const reportRoutes = require('./routes/reportRoutes');
const {
  requireApiAuth,
  requirePageAuth,
  requireCsrf
} = require('./middleware/authMiddleware');

if (!process.env.DASHBOARD_PASSWORD || !process.env.DASHBOARD_PASSWORD.trim()) {
  console.error('Startup refused: DASHBOARD_PASSWORD must be set and non-empty in .env');
  process.exit(1);
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const FRONTEND_DIR = path.resolve(__dirname, '../frontend');

app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

/**
 * Public health check endpoint.
 */
app.get('/health', async (_req, res) => {
  try {
    const dbOk = await testConnection();
    if (!dbOk) {
      return res.status(503).json({
        status: 'error',
        database: 'disconnected'
      });
    }

    return res.status(200).json({
      status: 'ok',
      database: 'connected',
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('Health check database error:', err.code || err.message);
    return res.status(503).json({
      status: 'error',
      database: 'disconnected'
    });
  }
});

/**
 * Public WhatsApp Cloud API webhook.
 */
app.use('/webhook', webhookRoutes);

/**
 * Public login page and shared stylesheet; auth API routes.
 */
app.get('/login.html', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'login.html'));
});
app.get('/styles.css', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'styles.css'));
});
app.use('/api/auth', authRoutes);

/**
 * Protected API routes (session cookie + CSRF for state-changing requests).
 */
app.use('/api/leads', requireApiAuth, requireCsrf, leadsRoutes);
app.use('/api/reports', requireApiAuth, requireCsrf, reportRoutes);
app.use('/api', requireApiAuth, (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

/**
 * Protected dashboard pages and scripts.
 */
app.get('/', requirePageAuth, (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});
app.get('/index.html', requirePageAuth, (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});
app.get('/app.js', requirePageAuth, (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'app.js'));
});

const server = app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down...`);
  server.close(async () => {
    try {
      await pool.end();
    } catch (err) {
      console.error('Error closing database pool:', err.message);
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
