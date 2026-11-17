import mysql from 'mysql2/promise';

export function createDatabase(config) {
  const { queryTimeout, ...connectionOptions } = config;
  const pool = mysql.createPool({
    ...connectionOptions,
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
    connectionLimit: 4,
    // 媒体元信息及读取会短时并发；有界等待，不因第5个请求立即返回503。
    waitForConnections: true,
    queueLimit: 32,
    enableKeepAlive: true
  });
  const query = async (sql, values = []) => {
    const [result] = await pool.query({ sql, values, timeout: queryTimeout });
    return result;
  };
  return {
    query,
    async transaction(work) {
      const connection = await pool.getConnection();
      try {
        await connection.query("SET SESSION time_zone='+00:00'");
        await connection.beginTransaction();
        const result = await work({ query: async (sql, values = []) => {
          const [rows] = await connection.query({ sql, values, timeout: queryTimeout });
          return rows;
        } });
        await connection.commit();
        return result;
      } catch (error) { try { await connection.rollback(); } catch { connection.destroy(); } throw error; }
      finally { connection.release(); }
    },
    async check() {
      let connection;
      try {
        connection = await pool.getConnection();
        const [rows] = await connection.query({
          sql: 'SELECT 1 AS ok, @@version AS version',
          timeout: queryTimeout
        });
        return String(rows[0]?.ok) === '1' && /^8\.4\./.test(rows[0]?.version ?? '');
      } catch {
        if (connection) { connection.destroy(); connection = undefined; }
        return false;
      } finally {
        connection?.release();
      }
    },
    close: () => pool.end()
  };
}
