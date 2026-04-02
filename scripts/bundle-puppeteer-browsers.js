#!/usr/bin/env node

/*
  Bundle Puppeteer's pinned Chrome for Testing into a project-local cache folder.

  Why:
  - Puppeteer normally stores browsers in ~/.cache/puppeteer.
  - Packaged apps (DMG) won't include that cache, so clean user machines would fail.
  - We install the browser into ./resources/puppeteer-browsers and ship it via electron-builder extraResources.
*/

const fs = require('fs');
const path = require('path');

const {install, Browser, BrowserPlatform, computeExecutablePath} = require('@puppeteer/browsers');
const {PUPPETEER_REVISIONS} = require('puppeteer-core');

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, {recursive: true});
}

async function installChromeForPlatform({cacheDir, platform, buildId}) {
  const executablePath = computeExecutablePath({
    cacheDir,
    browser: Browser.CHROME,
    buildId,
    platform,
  });

  if (exists(executablePath)) {
    console.log(`[bundle:browsers] OK already installed (${platform}): ${executablePath}`);
    return;
  }

  console.log(`[bundle:browsers] Installing chrome@${buildId} for ${platform} ...`);

  await install({
    cacheDir,
    browser: Browser.CHROME,
    buildId,
    platform,
    downloadProgressCallback: 'default',
  });

  const executablePathAfter = computeExecutablePath({
    cacheDir,
    browser: Browser.CHROME,
    buildId,
    platform,
  });

  if (!exists(executablePathAfter)) {
    throw new Error(
      `[bundle:browsers] Install finished but executable was not found: ${executablePathAfter}`,
    );
  }

  console.log(`[bundle:browsers] Installed (${platform}): ${executablePathAfter}`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' || a === '-t') {
      out.target = String(argv[i + 1] || '').trim();
      i++;
      continue;
    }
    if (a.startsWith('--target=')) {
      out.target = String(a.split('=')[1] || '').trim();
      continue;
    }
  }
  return out;
}

function getDefaultTargetForCurrentOS() {
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'win32') return 'win';
  return 'linux';
}

function resolvePlatformsForTarget(target) {
  const t = String(target || '').toLowerCase();
  if (t === 'mac' || t === 'darwin') {
    // Universal mac build needs both.
    return [BrowserPlatform.MAC, BrowserPlatform.MAC_ARM];
  }
  if (t === 'win' || t === 'windows') {
    // Default to Win64.
    return [BrowserPlatform.WIN64];
  }
  if (t === 'linux') {
    return [BrowserPlatform.LINUX];
  }
  if (t === 'all') {
    // Not used by our build scripts, but supported.
    return [
      BrowserPlatform.MAC,
      BrowserPlatform.MAC_ARM,
      BrowserPlatform.WIN64,
      BrowserPlatform.LINUX,
    ];
  }

  throw new Error(
    `[bundle:browsers] Unknown --target: ${target}. Use mac|win|linux|all.`,
  );
}

function normalizeTargetKey(target) {
  const t = String(target || '').toLowerCase();
  if (t === 'darwin') return 'mac';
  if (t === 'windows') return 'win';
  return t;
}

function migrateChromeInstallationsFromLegacyCache({
  legacyCacheDir,
  newCacheDir,
  platforms,
  buildId,
}) {
  const legacyChromeDir = path.join(legacyCacheDir, 'chrome');
  if (!exists(legacyChromeDir)) return;

  const newChromeDir = path.join(newCacheDir, 'chrome');
  ensureDir(newChromeDir);

  for (const platform of platforms) {
    const expected = `${platform}-${buildId}`;
    const from = path.join(legacyChromeDir, expected);
    const to = path.join(newChromeDir, expected);
    if (exists(from) && !exists(to)) {
      try {
        fs.renameSync(from, to);
        console.log(`[bundle:browsers] Migrated legacy ${expected} -> ${to}`);
      } catch {
        // If rename fails (cross-device), just let install() re-download.
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const target = args.target || getDefaultTargetForCurrentOS();

  const projectRoot = process.cwd();
  const legacyCacheRoot = path.join(projectRoot, 'resources', 'puppeteer-browsers');
  const buildId = PUPPETEER_REVISIONS.chrome;

  const platforms = resolvePlatformsForTarget(target);

  // Install into a platform-specific cache dir so mac builds don't accidentally ship win browsers (and vice versa).
  const targetKey = normalizeTargetKey(target);
  const cacheDir = path.join(legacyCacheRoot, targetKey);

  ensureDir(cacheDir);
  migrateChromeInstallationsFromLegacyCache({
    legacyCacheDir: legacyCacheRoot,
    newCacheDir: cacheDir,
    platforms,
    buildId,
  });

  console.log(
    `[bundle:browsers] target=${target} cacheDir=${cacheDir} buildId=${buildId} platforms=${platforms.join(',')}`,
  );

  for (const platform of platforms) {
    await installChromeForPlatform({cacheDir, platform, buildId});
  }

  console.log(`[bundle:browsers] Done. cacheDir=${cacheDir}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
