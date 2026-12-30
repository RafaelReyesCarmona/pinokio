#!/usr/bin/env bash
# Builds dist-win32/Pinokio.exe (unsigned). On the CI machine electron-builder
# does all its work but its process never ends, so do not wait for that: it
# writes latest.yml last, with the checksum of the finished installer.
cd "$(dirname "$0")/../.." || exit 1
bash tray/host/build.sh || exit 1
rm -f dist-win32/latest.yml
# Outside the project: electron-builder packs every file it finds here, and a
# file that grows meanwhile corrupts the package.
log=$(mktemp)
node node_modules/electron-builder/cli.js --win --publish never > "$log" 2>&1 &
builder=$!
for _ in $(seq 180); do
  [ -s dist-win32/latest.yml ] && break
  kill -0 "$builder" 2>/dev/null || break
  sleep 5
done
sleep 2
kill "$builder" 2>/dev/null
cat "$log"
node - <<'JS'
const fs = require('fs')
const expected = /^sha512: (.+)$/m.exec(fs.readFileSync('dist-win32/latest.yml', 'utf8'))[1].trim()
const actual = require('crypto').createHash('sha512').update(fs.readFileSync('dist-win32/Pinokio.exe')).digest('base64')
if (actual !== expected) throw new Error('The installer does not match latest.yml')
console.log('Installer complete:', fs.statSync('dist-win32/Pinokio.exe').size, 'bytes')
JS
