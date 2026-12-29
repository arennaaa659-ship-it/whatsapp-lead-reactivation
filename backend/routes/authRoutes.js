const express = require('express');
const {
  SESSION_TTL_MS,
  safeEqual,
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

router.post('/login', (req, res) => {
  const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
  const rate = checkLoginRateLimit(clientIp);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${rate.retryAfterSec} seconds.`
    });
  }

  const expectedUser = process.env.DASHBOARD_USER || 'admin';
  const expectedPass = process.env.DASHBOARD_PASSWORD;
  const { username, password } = req.body || {};

  if (
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    !safeEqual(username, expectedUser) ||
    !safeEqual(password, expectedPass)
  ) {
    recordFailedLogin(clientIp);
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  clearLoginAttempts(clientIp);
  const session = createSession(expectedUser);
  res.setHeader('Set-Cookie', buildCookieHeader(session.sid, Math.floor(SESSION_TTL_MS / 1000)));

  return res.status(200).json({
    ok: true,
    user: session.user,
    csrfToken: session.csrfToken,
    dryRun: isDryRun()
  });
});

router.get('/me', requireApiAuth, (req, res) => {
  return res.status(200).json({
    user: req.session.user,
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
