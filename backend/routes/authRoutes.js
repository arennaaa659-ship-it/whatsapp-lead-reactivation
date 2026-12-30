const express = require('express');
const { pool } = require('../config/database');
const {
  SESSION_TTL_MS,
  verifyPassword,
  createSession,
  destroySession,
  buildCookieHeader,
  checkLoginRateLimit,
  recordFailedLogin,
  clearLoginAttempts,
  requireApiAuth,
  requireCsrf
} = require('../middleware/authMiddleware');
const { isDryRun } = require('../services/whatsappService');

const router = express.Router();

router.post('/login', async (req, res) => {
  const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
  const rate = checkLoginRateLimit(clientIp);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${rate.retryAfterSec} seconds.`
    });
  }

  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim()) {
    recordFailedLogin(clientIp);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  try {
    const [rows] = await pool.execute(
      'SELECT id, name, username, role, password_hash, is_active FROM users WHERE username = ? LIMIT 1',
      [username.trim()]
    );
    const user = rows[0];
    if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
      recordFailedLogin(clientIp);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    await pool.execute(
      'UPDATE users SET last_login_on = CURRENT_TIMESTAMP WHERE id = ?',
      [user.id]
    );

    clearLoginAttempts(clientIp);
    const session = createSession(user.username, user.id, user.role);
    res.setHeader('Set-Cookie', buildCookieHeader(session.sid, Math.floor(SESSION_TTL_MS / 1000)));

    return res.status(200).json({
      ok: true,
      user: session.user,
      userId: session.userId,
      role: session.role,
      csrfToken: session.csrfToken,
      dryRun: isDryRun()
    });
  } catch (err) {
    console.error('Login error:', err.code || err.message);
    return res.status(500).json({ error: 'Login failed' });
  }
});

router.get('/me', requireApiAuth, (req, res) => {
  return res.status(200).json({
    user: req.session.user,
    userId: req.session.userId,
    role: req.session.role,
    csrfToken: req.session.csrfToken,
    dryRun: isDryRun()
  });
});

router.post('/logout', requireApiAuth, requireCsrf, (req, res) => {
  destroySession(req.session.sid);
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
  return res.status(200).json({ ok: true });
});

module.exports = router;
