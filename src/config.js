import path from 'node:path';

export function loadConfig(env = process.env) {
  const required = (name) => {
    const value = env[name];
    if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少配置：${name}`);
    return value;
  };
  const integer = (name, fallback, min, max) => {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value)) throw new Error(`配置必须为整数：${name}`);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(`配置超出范围：${name}`);
    return number;
  };
  const verified = env.MYSQL_PERSISTENCE_VERIFIED === 'true';
  if (required('COMPOSE_PROJECT_NAME') !== 'mmj_renovation') throw new Error('Compose项目名称不符合规范');
  if (!/^[a-z][a-z0-9_]*$/.test(required('MYSQL_DATABASE'))) throw new Error('数据库名称无效');
  if (!/^[a-z][a-z0-9_]*$/.test(required('MYSQL_USER')) || env.MYSQL_USER === 'root') throw new Error('API必须使用独立数据库账号');
  if (required('MYSQL_PASSWORD').length < 32) throw new Error('数据库密码长度不足');
  const logDir = required('LOG_CONTAINER_DIR');
  if (!path.isAbsolute(logDir)) throw new Error('日志目录必须是绝对路径');
  if(Boolean(env.MEDIA_CONTAINER_DIR)!==Boolean(env.UPLOAD_CONTAINER_DIR))throw new Error('媒体和上传目录必须同时配置');
  for(const name of ['MEDIA_CONTAINER_DIR','UPLOAD_CONTAINER_DIR'])if(env[name]&&!path.isAbsolute(env[name]))throw new Error('媒体容器目录必须是绝对路径');
  return Object.freeze({
    host: env.API_BIND_HOST ?? '127.0.0.1',
    port: integer('API_PORT', 13102, env.NODE_ENV === 'test' ? 0 : 1, 65535),
    logDir,
    storageVerified: verified,
    designerWorkflowEnabled: env.DESIGNER_WORKFLOW_ENABLED === 'true',
    esaEnabled: env.ESA_CACHE_ENABLED === 'true',
    materialParametersEnabled: env.MATERIAL_PARAMETERS_ENABLED === 'true',
    // 010结构与最小权限核验后才可显式开启；不在应用启动时执行迁移或授权。
    watermarkEnabled: env.WATERMARK_ENABLED === 'true',
    // Compose显式提供两个挂载路径后启用媒体存储就绪检查；保留基础API的独立健康契约。
    media:env.MEDIA_CONTAINER_DIR&&env.UPLOAD_CONTAINER_DIR?Object.freeze({
      dir:env.MEDIA_CONTAINER_DIR??'/srv/mmj/media',uploadDir:env.UPLOAD_CONTAINER_DIR??'/srv/mmj/uploads',
      imageMaxBytes:integer('UPLOAD_IMAGE_MAX_BYTES',15000000,1,15000000),videoMaxBytes:integer('UPLOAD_VIDEO_MAX_BYTES',200000000,1,200000000),
      maxConcurrent:integer('UPLOAD_MAX_CONCURRENT',2,1,2),timeoutSeconds:integer('UPLOAD_TIMEOUT_SECONDS',600,1,600)
    }):undefined,
    materials: Object.freeze({pageMaxSize:integer('PAGE_MAX_SIZE',100,1,100),batchMaxItems:integer('BATCH_MAX_ITEMS',100,1,100)}),
    // 对应功能调用时校验，缺少微信配置不能阻断健康接口。
    auth: Object.freeze(Object.fromEntries([
      'WECHAT_APP_ID','WECHAT_APP_SECRET','PUBLIC_BASE_URL','TRUSTED_PROXY_CIDRS','ADMIN_LAN_HTTP_ORIGINS','ADMIN_PROXY_HTTPS_ORIGINS',
      'AUTH_WEB_TTL_HOURS','AUTH_MINI_TTL_DAYS','LOGIN_FAIL_LIMIT','LOGIN_LOCK_MINUTES',
      'LOGIN_IP_LIMIT_PER_MINUTE','API_RATE_LIMIT_PER_MINUTE','WECHAT_TIMEOUT_MS'
    ].map(key => [key, env[key] ?? '']))),
    database: {
      host: required('MYSQL_HOST'),
      port: integer('MYSQL_PORT', 3306, 1, 65535),
      database: required('MYSQL_DATABASE'),
      user: required('MYSQL_USER'),
      password: required('MYSQL_PASSWORD'),
      connectTimeout: integer('MYSQL_CONNECT_TIMEOUT_MS', 2000, 100, 10000),
      queryTimeout: integer('MYSQL_QUERY_TIMEOUT_MS', 2000, 100, 10000)
    },
    backup: {
      intervalDays: integer('BACKUP_INTERVAL_DAYS', 0, 0, 365),
      retentionDays: integer('BACKUP_RETENTION_DAYS', 30, 1, 3650),
      hostDir: required('BACKUP_HOST_DIR')
    }
  });
}
