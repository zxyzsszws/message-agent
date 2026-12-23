import fs from 'node:fs';
import path from 'node:path';
import { createApp, ROOT_DIR } from './app.mjs';

/** 轻量 .env 读取器：不覆盖已存在的环境变量 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

function envNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const config = {
  port: envNumber(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH
    ? path.resolve(ROOT_DIR, process.env.DB_PATH)
    : path.join(ROOT_DIR, 'data', 'cloudops.db'),
  llmBaseUrl: process.env.LLM_BASE_URL || '',
  llmApiKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || '',
  llmTimeoutMs: envNumber(process.env.LLM_TIMEOUT_MS, 45000),
  agentDelayMs: envNumber(process.env.AGENT_DELAY_MS, 600),
};

const app = createApp({ config });

app.server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`\n端口 ${config.port} 已被占用，请在 .env 中修改 PORT 或关闭占用该端口的程序。\n`);
  } else {
    console.error('[server] 启动失败：', error);
  }
  process.exit(1);
});

app.server.listen(config.port, config.host, () => {
  const shownHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log('');
  console.log('  云网智助 · 企业即时通讯消息分析与协同办公平台 已启动');
  console.log(`  ➜ 打开浏览器访问： http://${shownHost}:${config.port}`);
  console.log(`  ➜ 分析引擎：${app.agent.enabled ? `在线模型（${app.agent.model}）` : '本地智能分析引擎（无需 API Key，配置 LLM_* 可切换在线模型）'}`);
  console.log(`  ➜ 数据文件：${config.dbPath}`);
  console.log('');
});

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  app.closeSse();
  app.server.close(() => {
    try {
      app.store.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
