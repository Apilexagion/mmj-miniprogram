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
    async transaction(work,{retries=0,budgetMs=20000,queryTimeoutMs=queryTimeout}={}) {
     const deadline=Date.now()+budgetMs;
     for(let attempt=0;;attempt++){
      const connection = await pool.getConnection();
      let committing=false;
      try {
        await connection.query("SET SESSION time_zone='+00:00'");
        await connection.beginTransaction();
        const result = await work({ query: async (sql, values = []) => {
          const remaining=deadline-Date.now();if(remaining<=0)throw Object.assign(Error('事务执行期限已到'),{code:'TRANSACTION_TIMEOUT'});
          const [rows] = await connection.query({ sql, values, timeout: Math.min(queryTimeoutMs??10000,remaining) });
          return rows;
        } });
        if(Date.now()>=deadline)throw Object.assign(Error('事务执行期限已到'),{code:'TRANSACTION_TIMEOUT'});
        committing=true;
        await connection.commit();
        return result;
      } catch (error) {
        // COMMIT发出后即使ROLLBACK成功，也不能据此断言此前未提交。
        error.transactionOutcome=committing?'unknown':'rolled_back';
        try { await connection.rollback(); } catch { error.transactionOutcome='unknown'; connection.destroy(); }
        if(!committing&&error.transactionOutcome==='rolled_back'&&error.code==='ER_LOCK_DEADLOCK'&&attempt<Math.min(retries,2)){await new Promise(resolve=>setTimeout(resolve,25*(attempt+1)));continue;}
        throw error;
      }
      finally { connection.release(); }
     }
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
