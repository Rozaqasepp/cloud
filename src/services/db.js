import pg from 'pg';

const { Pool } = pg;

export const ALLOWED_STATUSES = ['Menunggu', 'Diproses', 'Selesai'];

/**
 * Create a PostgreSQL connection pool with explicit timeouts and error handler.
 */
export function createDbPool(connectionString) {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
  pool.on('error', (err) => {
    console.error('[db] pool error:', err);
  });
  return pool;
}

/**
 * Create PostgreSQL data access functions backed by a pg.Pool instance.
 */
export function createDbService(pool) {
  return {
    async initDatabase() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS issues (
          id SERIAL PRIMARY KEY,
          title VARCHAR(150) NOT NULL,
          description TEXT NOT NULL,
          location VARCHAR(150) NOT NULL,
          photo_key TEXT NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'Menunggu'
            CHECK (status IN ('Menunggu', 'Diproses', 'Selesai')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    },

    async createIssue({ title, description, location, photoKey }) {
      const { rows } = await pool.query(
        `INSERT INTO issues (title, description, location, photo_key)
         VALUES ($1, $2, $3, $4)
         RETURNING id, title, description, location, photo_key, status, created_at, updated_at`,
        [title.trim(), description.trim(), location.trim(), photoKey],
      );
      return rows[0];
    },

    async listIssues(limit = 50) {
      const { rows } = await pool.query(
        `SELECT id, title, description, location, photo_key, status, created_at, updated_at
         FROM issues
         ORDER BY created_at DESC, id DESC
         LIMIT $1`,
        [limit],
      );
      return rows;
    },

    async updateIssueStatus(id, status) {
      if (!ALLOWED_STATUSES.includes(status)) {
        throw new Error(`Invalid status: ${status}`);
      }
      const { rows, rowCount } = await pool.query(
        `UPDATE issues
         SET status = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, title, description, location, photo_key, status, created_at, updated_at`,
        [status, id],
      );
      return rowCount > 0 ? rows[0] : null;
    },

    async deleteIssue(id) {
      const { rows, rowCount } = await pool.query(
        `DELETE FROM issues WHERE id = $1 RETURNING id, photo_key`,
        [id],
      );
      return rowCount > 0 ? rows[0] : null;
    },

    async pingDatabase() {
      await pool.query('SELECT 1');
    },
  };
}
