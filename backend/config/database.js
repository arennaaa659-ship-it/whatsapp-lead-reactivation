const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'wp_lead_reactivation',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10,
  queueLimit: 0,
  enableKeepAlive: true
});

/**
 * Verifies MySQL connectivity using a lightweight prepared statement.
 * @returns {Promise<boolean>}
 */
async function testConnection() {
  const [rows] = await pool.execute('SELECT 1 AS ok');
  return Array.isArray(rows) && rows.length > 0 && rows[0].ok === 1;
}

module.exports = {
  pool,
  testConnection
};
