const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function findRcedit(projectDir) {
  const candidates = [
    path.join(projectDir, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'),
  ];
  const cacheRoot = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'winCodeSign');
  if (fs.existsSync(cacheRoot)) {
    for (const entry of fs.readdirSync(cacheRoot)) {
      candidates.push(path.join(cacheRoot, entry, 'rcedit-x64.exe'));
    }
  }
  return candidates.find((p) => fs.existsSync(p)) || null;
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const projectDir = context.packager.projectDir;
  const exeName = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.join(projectDir, 'build', 'icon.ico');
  const rcedit = findRcedit(projectDir);
  const version = context.packager.appInfo.version;

  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) {
    console.warn('[afterPackEmbedIcon] Missing exe or icon.ico:', exePath, iconPath);
    return;
  }
  if (!rcedit) {
    console.warn('[afterPackEmbedIcon] rcedit-x64.exe not found in electron-builder cache; skipping.');
    return;
  }

  execFileSync(rcedit, [
    exePath,
    '--set-icon', iconPath,
    '--set-file-version', version,
    '--set-product-version', version,
    '--set-version-string', 'ProductName', 'INTENZA Color',
    '--set-version-string', 'FileDescription', 'INTENZA Color',
    '--set-version-string', 'CompanyName', 'INTENZA Color',
    '--set-version-string', 'InternalName', 'INTENZA Color',
  ], { stdio: 'inherit' });
  console.log(`[afterPackEmbedIcon] Embedded INTENZA icon + v${version} metadata into ${exeName}`);
};
