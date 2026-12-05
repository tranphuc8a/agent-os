// Launcher dùng chung cho start.sh / start.bat: cài dependency, build khi cần, chạy service,
// mở trình duyệt khi service sẵn sàng. Log của service hiển thị ngay trong cửa sổ này.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const isWin = process.platform === 'win32';
const log = (msg) => console.log(`[agent-os] ${msg}`);

function fail(msg) {
  console.error(`[agent-os] LỖI: ${msg}`);
  process.exit(1);
}

// Cùng quy tắc với src/server/bootstrap/config.ts; port đã validate mới được dùng trong URL/lệnh.
function resolvePort(raw) {
  if (raw === undefined || raw === '') return 4317;
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`AGENT_OS_PORT phải là số nguyên từ 1 đến 65535, nhận được "${raw}"`);
  }
  return port;
}

const port = resolvePort(process.env.AGENT_OS_PORT);
const url = `http://127.0.0.1:${port}`;
const stamp = join(root, 'dist', '.build-stamp');
const serverEntry = join(root, 'dist', 'server', 'server', 'bootstrap', 'main.js');

function npm(args) {
  // args cố định, không chứa input người dùng; Windows cần shell để chạy npm.cmd.
  const result = spawnSync('npm', args, { stdio: 'inherit', shell: isWin });
  if (result.error) fail(`Không chạy được npm: ${result.error.message}`);
  return result;
}

function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return readdirSync(path).reduce((m, f) => Math.max(m, newestMtime(join(path, f))), st.mtimeMs);
}

function ensureDeps() {
  const installed = join(root, 'node_modules', '.package-lock.json');
  const stale = !existsSync(installed) || newestMtime(join(root, 'package-lock.json')) > newestMtime(installed);
  if (!stale) return;
  log('Cài dependency (npm ci)...');
  if (npm(['ci']).status !== 0) fail('npm ci thất bại.');
}

function ensureBuild() {
  const sources = ['src', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json', 'tsconfig.server.json'];
  const latest = Math.max(...sources.map((s) => newestMtime(join(root, s))));
  if (existsSync(stamp) && statSync(stamp).mtimeMs >= latest) return;
  log('Build (npm run build)...');
  if (npm(['run', 'build']).status !== 0) fail('npm run build thất bại.');
  writeFileSync(stamp, new Date().toISOString());
}

function openBrowser() {
  const [cmd, args] = isWin
    ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => log(`Không tự mở được trình duyệt. Mở thủ công: ${url}`));
  child.unref();
}

async function waitReady(timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return true;
    } catch { /* chưa lên */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

ensureDeps();
ensureBuild();
if (!existsSync(serverEntry)) fail(`Không thấy ${serverEntry} sau khi build.`);

log(`Khởi động service tại ${url} (Ctrl+C để dừng)`);
// Chạy node trực tiếp (không qua npm/shell) để tín hiệu dừng tới đúng tiến trình service.
const server = spawn(process.execPath, [serverEntry], { stdio: 'inherit', env: process.env });
server.on('error', (err) => fail(`Không khởi động được service: ${err.message}`));

waitReady().then((ok) => {
  if (ok) {
    log(`Sẵn sàng: ${url}`);
    if (process.env.AGENT_OS_NO_BROWSER !== '1') openBrowser();
  } else {
    log('Service chưa phản hồi /api/health sau 30 giây; xem log phía trên.');
  }
});

const STOP_GRACE_MS = 5000;
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  // Terminal gửi Ctrl+C tới cả nhóm tiến trình nên service thường tự nhận SIGINT; trên POSIX vẫn chuyển tiếp.
  if (!isWin) server.kill(signal);
  setTimeout(() => {
    log('Service không dừng sau 5 giây, buộc dừng.');
    if (isWin) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    else server.kill('SIGKILL');
  }, STOP_GRACE_MS).unref();
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
server.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
