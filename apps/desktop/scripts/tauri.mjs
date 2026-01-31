import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// 目的：保持 `npm run tauri -- ...` 的用法不变，并在构建成功后将 `.app` 复制到仓库根目录，方便直接运行。

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const child = spawn('tauri', args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

child.on('close', (code, signal) => {
  if (signal) process.exit(1);
  if (code !== 0) process.exit(code ?? 1);

  // 仅在 macOS 下处理 `.app`（其它平台 bundle 结构不同，暂不做自动复制）
  if (process.platform !== 'darwin') process.exit(0);

  // 只有 build 时才尝试复制（避免 dev/info 等命令触发）
  if (!args.includes('build')) process.exit(0);

  const builtApp = path.resolve(__dirname, '../src-tauri/target/release/bundle/macos/My Mobax.app');
  if (!existsSync(builtApp)) process.exit(0);

  const repoRoot = path.resolve(__dirname, '../../..');
  const destApp = path.join(repoRoot, 'My Mobax.app');

  const ditto = spawn('ditto', [builtApp, destApp], {
    stdio: 'inherit',
  });

  ditto.on('exit', (copyCode) => {
    if (copyCode !== 0) process.exit(copyCode ?? 1);
    // eslint-disable-next-line no-console
    console.log(`已复制到仓库根目录：${destApp}`);
    process.exit(0);
  });
});
