import {
  verifyBackup, describeBackup, sendBackup, saveSummary, backupFileName,
} from './savefile.js?v=244da0e6fb739936';
import { parsePak, verifyPak, packIsCurrent, probeSum, installFile } from './packs.js?v=2d4d719f12e1ccb6';

const byId = (id) => document.getElementById(id);
const enc = new TextEncoder();
const MB = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const titleCase = (value) => (/^ver\d+$/.test(value) ? 'Ver.' + value.slice(3) : value.charAt(0).toUpperCase() + value.slice(1));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sentence = (text) => `${String(text).replace(/[.\s]+$/, '')}.`;
const PACK_QUERY_TIMEOUT_MS = 20000;
const PACK_COMMIT_TIMEOUT_MS = 30000;
// Web Serial defaults to a 255-byte buffer, which splits every 2 KB block into
// nine hand-offs between the page and the browser.
const SERIAL_OPTIONS = { baudRate: 115200, bufferSize: 16384 };
// Measured on a board with a 128 GB card: v3.25's transfer mode, and v3.24 before it.
const USB_BYTES_PER_SEC = { current: 112 * 1024, older: 41 * 1024 };
// How long a board that has just restarted may take to reach its console.
const BOOT_PROBE_MS = 10000;

let editions = [];
let selectedEditionId = '';
let packs = {};
let port = null;
let reader = null;
let writer = null;
let readCarry = '';
let readQueue = [];
let readWaiters = [];
let packProtocol = false;
let sdAvailable = true;
let busy = false;
// A label, and only a label. It comes from the board's efuse MAC so that two
// devices' backups can be told apart in the history list. It is NOT a secret and
// NOT a key: nothing is authorised by it, which is exactly why the history stays
// in this browser instead of on a server somewhere keyed by it.
let boardId = '';
// fw= from STATS; empty on firmware that predates reporting it (v3.25 and older).
// Both describe the LAST board this page talked to, and outlive the connection.
let boardFw = '';
let sumSupported = null;       // SUM, probed once per connection
let measuredRate = 0;          // bytes/s the last install managed, for the next estimate
let dexInfo = null;            // web/dex.json: species names and the level rule
let reconnect = null;          // { board, reason, until } while a board is expected back
let reconnecting = false;
let failedRegions = [];        // what Retry sends
let downgradeOverride = false;
const backedUp = new Set();    // boards with a verified backup from this page session
const installedPacks = new Map();
const REQUIRED_FLASH_PARTS = new Map([
  [0, 'firmware/bootloader.bin'],
  [0x8000, 'firmware/partitions.bin'],
  [0xe000, 'firmware/boot_app0.bin'],
  [0x10000, 'firmware/app.bin'],
]);
const verifiedPacks = new Map();

const logElement = byId('log');
function log(message) {
  const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  logElement.textContent += `${logElement.textContent ? '\n' : ''}[${stamp}] ${message}`;
  logElement.scrollTop = logElement.scrollHeight;
}

// A result goes next to the button that asked for it. The activity log is at the
// bottom of the page, which is not where anyone is looking when a transfer stops.
function setStatus(area, kind, message, action = null) {
  const host = byId(`${area}-status`);
  host.hidden = false;
  host.className = `status status-${kind}`;
  host.textContent = '';
  const text = document.createElement('span');
  text.textContent = message;
  host.append(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-small button-secondary';
    button.textContent = action.label;
    button.disabled = busy;
    button.addEventListener('click', () => action.run());
    host.append(button);
  }
}

function clearStatus(area) {
  const host = byId(`${area}-status`);
  host.hidden = true;
  host.textContent = '';
}

function report(area, what, error) {
  log(`${what}: ${error.message}`);
  setStatus(area, 'error', sentence(`${what}: ${error.message}`));
}

function refreshIcons() {
  if (window.lucide) window.lucide.createIcons();
}

async function loadJson(path, options = {}) {
  const response = await fetch(path, { cache: 'no-cache', ...options });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

const normalizeVersion = (value) => String(value || '').trim().replace(/^v/i, '');
const isVersion = (value) => /^\d+(\.\d+)*$/.test(value);

// By component, so 3.10 is newer than 3.9.
function compareVersions(left, right) {
  const a = normalizeVersion(left).split('.').map(Number);
  const b = normalizeVersion(right).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return difference;
  }
  return 0;
}

function validateReleaseManifest(manifest, tag) {
  if (normalizeVersion(manifest.version) !== normalizeVersion(tag)) return false;
  if (manifest.new_install_prompt_erase !== true) return false;
  const build = (manifest.builds || []).find((item) => item.chipFamily === 'ESP32-S3');
  if (!build || !Array.isArray(build.parts) || build.parts.length !== REQUIRED_FLASH_PARTS.size) return false;
  return build.parts.every((part) => {
    const expectedPath = REQUIRED_FLASH_PARTS.get(Number(part.offset));
    const path = typeof part.path === 'string' ? part.path.split('?', 1)[0] : '';
    return path === expectedPath;
  });
}

function releaseManifestUrl(repository, tag) {
  const [owner, name] = repository.split('/');
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}/web/manifest.json`;
}

async function loadReleaseVersions(config) {
  if (!config.repository) return [];
  const [owner, name] = config.repository.split('/');
  if (!owner || !name) throw new Error('editions.json의 repository는 owner/name 형식이어야 합니다');
  const count = Math.max(1, Math.min(Number(config.maxReleases) || 8, 20));
  const api = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=${count}`;
  const releases = await loadJson(api, { headers: { Accept: 'application/vnd.github+json' } });
  const checked = await Promise.all(releases.filter((release) => !release.draft).map(async (release) => {
    const manifestUrl = releaseManifestUrl(config.repository, release.tag_name);
    try {
      const manifest = await loadJson(manifestUrl);
      if (!validateReleaseManifest(manifest, release.tag_name)) {
        log(`릴리스 ${release.tag_name} 건너뜀: 태그와 매니페스트가 일치하지 않습니다.`);
        return null;
      }
      const date = release.published_at ? new Date(release.published_at) : null;
      return {
        id: `release-${release.id}`,
        name: release.name || `TamaNaruto ${release.tag_name}`,
        channel: release.prerelease ? '미리보기' : '릴리스',
        manifest: manifestUrl,
        version: normalizeVersion(manifest.version),
        description: date && !Number.isNaN(date.valueOf())
          ? `${date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' })} 게시.`
          : 'GitHub Releases에 게시됨.',
        notes: release.body && release.body.trim() ? release.body.trim() : '이 릴리스에는 변경 내역이 없습니다.',
        releaseUrl: release.html_url,
        prerelease: release.prerelease,
      };
    } catch (error) {
      log(`릴리스 ${release.tag_name} 건너뜀: ${error.message}`);
      return null;
    }
  }));
  return checked.filter(Boolean);
}

function appendEditionCard(host, edition, selected) {
  const option = document.createElement('div');
  option.className = `edition-option${selected ? ' selected' : ''}`;
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'edition';
  input.value = edition.id;
  input.checked = selected;
  input.addEventListener('change', () => selectEdition(edition.id));

  const control = document.createElement('span');
  control.className = 'choice-control';
  control.setAttribute('aria-hidden', 'true');
  const copy = document.createElement('span');
  copy.className = 'option-copy';
  const title = document.createElement('span');
  title.className = 'option-title';
  const name = document.createElement('span');
  name.textContent = edition.name;
  const channel = document.createElement('span');
  channel.className = 'tag';
  channel.textContent = edition.channel || 'Build';
  const description = document.createElement('p');
  description.textContent = edition.description;
  const version = document.createElement('span');
  version.className = 'pack-version';
  version.textContent = `v${edition.version}`;
  title.append(name, channel);
  copy.append(title, description, version);
  label.append(input, control, copy);
  option.append(label);
  host.append(option);
}

async function loadEditions() {
  let config;
  try {
    config = await loadJson('editions.json');
  } catch (error) {
    config = { current: {} };
    log(`펌웨어 목록 대체 로드: ${error.message}`);
  }

  const currentConfig = config.current || {};
  const currentManifestPath = currentConfig.manifest || 'manifest.json';
  let currentManifest = { version: 'unknown' };
  try { currentManifest = await loadJson(currentManifestPath); }
  catch (error) { log(`현재 펌웨어 매니페스트를 불러올 수 없음: ${error.message}`); }
  const current = {
    id: 'current',
    name: currentConfig.name || '현재 Pages 빌드',
    channel: currentConfig.channel || '미출시',
    manifest: currentManifestPath,
    version: normalizeVersion(currentManifest.version) || 'unknown',
    description: currentConfig.description || '이 GitHub Pages 사이트에 현재 게시된 빌드입니다.',
    notes: currentConfig.notes || '이 빌드는 아직 변경 불가능한 GitHub Release로 게시되지 않았습니다.',
    releaseUrl: `https://github.com/${config.repository || 'fly6420-alt/tamaruto-175c'}/releases`,
  };

  let released = [];
  let releasesReached = true;
  try { released = await loadReleaseVersions(config); }
  catch (error) {
    releasesReached = false;
    log(`GitHub Releases에 접속할 수 없어 현재 빌드만 표시합니다: ${error.message}`);
  }
  const hasCurrentRelease = released.some((edition) => edition.version === current.version);
  if (!hasCurrentRelease) {
    // The notes ship with the site, so they survive GitHub's API being down or
    // rate-limited (60 requests an hour per address) -- which is also exactly when
    // this entry used to call an already-released build "Unreleased".
    const notes = await loadReleaseNotes(current.version);
    if (notes) current.notes = notes;
    if (!releasesReached) {
      current.channel = '현재';
      current.description = 'GitHub Releases에 접속할 수 없어 이전 버전은 표시되지 않습니다.';
    }
  }
  editions = hasCurrentRelease ? released : [...released, current];
  const recommended = editions.find((edition) => !edition.prerelease) || editions[0] || current;

  const host = byId('editions');
  host.textContent = '';
  host.classList.toggle('single', editions.length === 1);
  for (const edition of editions) appendEditionCard(host, edition, edition.id === recommended.id);
  selectEdition(recommended.id);
}

// docs/release-notes/ is served beside web/, since Pages publishes the repo root.
async function loadReleaseNotes(version) {
  if (!isVersion(version)) return '';
  try {
    const response = await fetch(`../docs/release-notes/v${version}.md`, { cache: 'no-cache' });
    return response.ok ? (await response.text()).trim() : '';
  } catch {
    return '';
  }
}

function selectEdition(id) {
  const edition = editions.find((item) => item.id === id);
  if (!edition) return;
  selectedEditionId = id;
  for (const option of document.querySelectorAll('.edition-option')) {
    option.classList.toggle('selected', option.querySelector('input').value === id);
  }
  const flashButton = byId('flash-button');
  flashButton.manifest = edition.manifest;
  flashButton.setAttribute('manifest', edition.manifest);
  byId('edition-summary').textContent = edition.description;
  const versionLabel = `v${edition.version}`;
  byId('release-notes-title').textContent = edition.name.toLowerCase().includes(versionLabel.toLowerCase())
    ? edition.name
    : `${edition.name} - ${versionLabel}`;
  byId('release-notes-body').textContent = edition.notes;
  const releaseLink = byId('release-link');
  releaseLink.href = edition.releaseUrl;
  releaseLink.textContent = edition.id === 'current' ? '모든 릴리스' : 'GitHub에서 보기';
  refreshFlashAdvice();
}

function selectedEdition() {
  return editions.find((item) => item.id === selectedEditionId) || null;
}

// A downgrade waits for a backup of the board it would overwrite. A save written by
// newer firmware is exactly what older firmware may not read in full.
function downgradeBlocked() {
  const edition = selectedEdition();
  return Boolean(edition && boardId && isVersion(boardFw) && isVersion(edition.version)
    && compareVersions(edition.version, boardFw) < 0 && !backedUp.has(boardId) && !downgradeOverride);
}

// What the page knows about the last board it talked to, against the version picked.
function refreshFlashAdvice() {
  const edition = selectedEdition();
  if (!edition || !boardId || !isVersion(edition.version)) {
    clearStatus('advice');
  } else if (!isVersion(boardFw)) {
    setStatus('advice', 'info', `보드 ${boardId}의 펌웨어가 버전을 알려주지 않습니다 `
      + `(v3.25 이하). v${edition.version}이(가) 선택되었습니다.`);
  } else if (compareVersions(edition.version, boardFw) === 0) {
    setStatus('advice', 'info', `보드 ${boardId}에는 이미 v${boardFw}가 설치되어 있습니다.`);
  } else if (compareVersions(edition.version, boardFw) > 0) {
    setStatus('advice', 'info', `보드 ${boardId}는 v${boardFw} 실행 중이며 v${edition.version}이(가) 업데이트입니다.`);
  } else if (downgradeBlocked()) {
    setStatus('advice', 'warn', `v${edition.version}은(는) 보드 ${boardId}의 v${boardFw}보다 오래된 버전입니다. `
      + '먼저 세이브를 백업하세요. 최신 펌웨어가 쓴 세이브는 구버전 펌웨어에서 온전히 읽히지 않을 수 있습니다.', {
      label: '백업 없이 설치',
      run: () => {
        if (!window.confirm(`백업 없이 v${boardFw} 위에 v${edition.version}을(를) 설치할까요? `
          + '구버전 펌웨어가 이 세이브를 읽지 못하면 되돌릴 방법이 없습니다.')) return;
        downgradeOverride = true;
        refreshFlashAdvice();
      },
    });
  } else {
    setStatus('advice', 'info', `v${edition.version}은(는) v${boardFw}에서 다운그레이드입니다`
      + `${backedUp.has(boardId) ? ' · 방금 이 보드를 백업했습니다' : ''}.`);
  }
  syncControls();
}

async function loadPacks() {
  try {
    const catalogue = await loadJson('paks.json');
    packs = catalogue.regions || {};
    renderPacks();
    const count = Object.keys(packs).length;
    const bytes = Object.values(packs).reduce((total, pack) => total + pack.bytes, 0);
    byId('catalogue-summary').textContent = `게시된 버전 ${count}개, 총 ${MB(bytes)}.`;
  } catch (error) {
    byId('regions').innerHTML = '<p class="muted">버전 목록을 불러올 수 없습니다.</p>';
    byId('catalogue-summary').textContent = error.message;
    log(`팩 목록 불러오기 실패: ${error.message}`);
  }
}

function sortedPacks() {
  return Object.entries(packs).sort((left, right) => left[1].index - right[1].index);
}

function renderPacks() {
  const host = byId('regions');
  host.textContent = '';
  for (const [region, meta] of sortedPacks()) {
    const option = document.createElement('div');
    option.className = 'pack-option';
    option.dataset.region = region;
    option.innerHTML = `
      <label>
        <input type="checkbox" data-region="${region}" disabled>
        <span class="choice-control" aria-hidden="true"></span>
        <span class="option-copy">
          <span class="option-title"><span>${titleCase(region)}</span><span class="pack-state">미확인</span></span>
          <p>파일 ${meta.sprites}개 / ${MB(meta.bytes)}</p>
          <span class="pack-version">web ${meta.crc32}</span>
        </span>
      </label>`;
    const input = option.querySelector('input');
    input.addEventListener('change', () => {
      option.classList.toggle('selected', input.checked);
      refreshSelection();
    });
    host.append(option);
  }
  syncControls();
}

function emitLine(line) {
  const clean = line.replace(/\r$/, '').trim();
  const waiter = readWaiters.shift();
  if (waiter) {
    clearTimeout(waiter.timer);
    waiter.resolve(clean);
  } else {
    readQueue.push(clean);
  }
}

async function pumpSerial(activeReader) {
  const decoder = new TextDecoder();
  try {
    while (reader === activeReader) {
      const { value, done } = await activeReader.read();
      if (done) break;
      readCarry += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = readCarry.indexOf('\n')) >= 0) {
        emitLine(readCarry.slice(0, newline));
        readCarry = readCarry.slice(newline + 1);
      }
    }
  } catch (error) {
    if (writer) log(`시리얼 연결이 끊어졌습니다: ${error.message}`);
  } finally {
    // releasePort(), not setConnected(false): that only forgets the reader and
    // writer, leaving the port open and locked so nothing could reopen it.
    if (reader === activeReader) void releasePort('보드 연결 끊김');
  }
}

function readLine(timeoutMs = 6000) {
  if (readQueue.length) return Promise.resolve(readQueue.shift());
  return new Promise((resolve) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const index = readWaiters.indexOf(waiter);
      if (index >= 0) readWaiters.splice(index, 1);
      resolve(null);
    }, timeoutMs);
    readWaiters.push(waiter);
  });
}

async function writeLine(line) {
  if (!writer) throw new Error('보드가 연결되어 있지 않습니다.');
  await writer.write(enc.encode(`${line}\n`));
}

async function waitForAny(tokens, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await readLine(deadline - Date.now());
    if (line === null) return null;
    if (tokens.includes(line)) return line;
  }
  return null;
}

async function commandLines(command, timeoutMs = 6000) {
  readQueue = [];
  await writeLine(command);
  const lines = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await readLine(deadline - Date.now());
    if (line === null) return { outcome: null, lines };
    if (line === 'DONE' || line === 'ERR') return { outcome: line, lines };
    lines.push(line);
  }
  return { outcome: null, lines };
}

async function expectDone(command, timeoutMs = 6000) {
  readQueue = [];
  await writeLine(command);
  return (await waitForAny(['DONE', 'ERR'], timeoutMs)) === 'DONE';
}

function setConnected(connected, message = connected ? '보드 연결됨' : '보드 연결 안 됨') {
  const state = byId('connection-state');
  state.classList.toggle('connected', connected);
  state.querySelector('span:last-child').textContent = message;
  if (!connected) {
    writer = null;
    reader = null;
  }
  syncControls();
}

// Hands the serial port back to the browser properly.
//
// setConnected(false) only forgets our references to the reader and writer. That
// is enough for the UI, and it was all this page ever needed while installing was
// something you did in a separate dialog with the connection closed by hand. It
// is NOT enough to let go of the port: the locks stay held and the port stays
// open, so esp-web-tools cannot claim it and the flash fails with the device
// already in use. Anything that wants to hand off has to come through here.
//
// Every step is best-effort on purpose. A board that has just restarted (which is
// exactly what a restore does) throws from cancel() and close(), and failing to
// tidy up must not become the error the player sees.
async function releasePort(message = '보드 연결 안 됨') {
  const hadReader = reader;
  const hadWriter = writer;
  const hadPort = port;
  reader = null;                      // stops pumpSerial's loop, which watches this
  writer = null;
  port = null;
  readCarry = '';
  readQueue = [];
  // Anything waiting on the board hears now that it is gone, not at its timeout.
  const waiting = readWaiters;
  readWaiters = [];
  for (const waiter of waiting) {
    clearTimeout(waiter.timer);
    waiter.resolve(null);
  }
  packProtocol = false;
  sumSupported = null;
  try { await hadReader?.cancel(); } catch { /* already gone */ }
  try { hadReader?.releaseLock(); } catch { /* already released */ }
  try { hadWriter?.releaseLock(); } catch { /* already released */ }
  try { await hadPort?.close(); } catch { /* already closed */ }
  setConnected(false, message);
}

// Opens a port the user picked, or one getPorts() says this origin already has.
async function attach(selected) {
  await selected.open(SERIAL_OPTIONS);
  port = selected;
  reader = port.readable.getReader();
  writer = port.writable.getWriter();
  readCarry = '';
  readQueue = [];
  void pumpSerial(reader);
  setConnected(true);
}

let wakeLock = null;
let wakeLockPending = false;
// An install of every region takes the best part of an hour, and a computer that
// goes to sleep ends it. Held only while busy; hiding the tab releases it, so
// coming back takes it again.
async function syncWakeLock() {
  if (busy && !wakeLock && !wakeLockPending && 'wakeLock' in navigator
      && document.visibilityState === 'visible') {
    wakeLockPending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    } catch {
      // refused or unsupported: a convenience, never a requirement
    } finally {
      wakeLockPending = false;
    }
    if (!busy) void syncWakeLock();
  } else if (!busy && wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    try { await lock.release(); } catch { /* already released */ }
  }
}

function setBusy(value) {
  busy = value;
  syncControls();
  void syncWakeLock();
}

// EVERY control that talks to the board is gated here. The list once missed Back up
// save, which could then write EXPORT into the middle of a pack transfer and close
// the port that transfer was using.
function syncControls() {
  const connected = Boolean(writer);
  const serial = 'serial' in navigator;
  byId('connect').disabled = busy || connected || !serial;
  byId('backup-save').disabled = busy || !serial;
  // Disabled rather than intercepted: a disabled button never reaches esp-web-tools.
  // Looking for a board that restarted is not a reason to stop somebody flashing.
  byId('flash-activate').disabled = (busy && !reconnecting) || downgradeBlocked();
  byId('refresh-packs').disabled = busy || !connected;
  byId('select-needed').disabled = busy || !connected || !Object.keys(packs).length;
  byId('backup').disabled = busy || !connected;
  byId('restore-button').disabled = busy || !connected;
  byId('files-button').disabled = busy || !connected;
  for (const input of document.querySelectorAll('[data-region]')) input.disabled = busy || !connected;
  for (const button of document.querySelectorAll('.status button')) button.disabled = busy;
  refreshSelection();
}

function statusFor(meta) {
  if (!writer) return { text: '연결하면 확인 가능', kind: '', needed: false };
  if (!packProtocol) return { text: '버전 미상', kind: 'update', needed: false };
  if (!sdAvailable) return { text: '스프라이트 저장소 없음', kind: 'update', needed: false };
  const installed = installedPacks.get(meta.index) || 'missing';
  if (packIsCurrent(meta, installed)) return { text: '최신', kind: 'current', needed: false };
  if (installed === 'legacy') return { text: '설치됨 / 버전 미표기', kind: 'update', needed: false };
  if (/^[0-9a-f]{8}$/.test(installed)) return { text: '업데이트 있음', kind: 'update', needed: true };
  return { text: '설치 안 됨', kind: 'missing', needed: true };
}

function updatePackStatuses() {
  for (const [region, meta] of sortedPacks()) {
    const option = document.querySelector(`.pack-option[data-region="${region}"]`);
    if (!option) continue;
    const status = statusFor(meta);
    const badge = option.querySelector('.pack-state');
    badge.textContent = status.text;
    badge.className = `pack-state ${status.kind}`.trim();
    option.dataset.current = String(status.kind === 'current');
    option.dataset.needed = String(status.needed);
    if (!status.needed) {
      const input = option.querySelector('input');
      input.checked = false;
      option.classList.remove('selected');
    }
  }
  refreshSelection();
}

function selectedPacks() {
  return [...document.querySelectorAll('[data-region]:checked')].map((input) => [input.dataset.region, packs[input.dataset.region]]);
}

function refreshSelection() {
  const selected = selectedPacks();
  const bytes = selected.reduce((total, entry) => total + entry[1].bytes, 0);
  byId('selection-title').textContent = selected.length
    ? `${selected.length}개 선택됨`
    : '선택한 팩 없음';
  byId('selection-detail').textContent = selected.length
    ? `${MB(bytes)}, USB로 ${transferEstimate(bytes)}.`
    : (writer ? '최신 팩은 선택 해제되어 있습니다.' : '보드를 연결해 스프라이트 저장소를 비교하세요.');
  byId('install').disabled = busy || !writer || !selected.length;
  // The history list is rebuilt only when it changes, so its Restore buttons
  // have to be re-gated here or they would keep whatever state they were built
  // with -- a live button with no board behind it, which is the greyed-but-still-
  // tappable fault uiButtonDisabled() exists to prevent on the device itself.
  for (const button of document.querySelectorAll('.history-restore')) {
    button.disabled = busy || !writer;
  }
}

function formatDuration(seconds) {
  if (seconds < 60) return '1분 미만';
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `약 ${minutes}분`;
  return `약 ${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

// The rate this board last managed, once there is one. Before that, v3.25's --
// or a range, since firmware that does not report its version may be the slow kind.
function transferEstimate(bytes) {
  if (measuredRate) return `약 ${formatDuration(bytes / measuredRate)}`;
  const fast = `약 ${formatDuration(bytes / USB_BYTES_PER_SEC.current)}`;
  if (boardFw) return fast;
  return `${fast} (v3.25 이전 펌웨어에서는 최대 ${formatDuration(bytes / USB_BYTES_PER_SEC.older)})`;
}

// STATS names the board and, after v3.25, its firmware version. False when nothing
// answered at all: a board in download mode, or one not running TamaNaruto. Firmware
// too old to print board= still answers, and a backup with no label is still a backup.
async function queryStats(timeoutMs) {
  const result = await commandLines('STATS', timeoutMs);
  if (result.outcome === null) return false;
  boardId = '';
  boardFw = '';
  for (const line of result.lines) {
    const board = /^board=([0-9A-Fa-f]{6,16})$/.exec(line);
    if (board) boardId = board[1].toUpperCase();
    const fw = /^fw=(\d+(?:\.\d+)*)$/.exec(line);
    if (fw) boardFw = fw[1];
  }
  return true;
}

function boardLabel() {
  if (!boardId) return '보드 연결됨';
  return `보드 ${boardId}${boardFw ? ` \u00b7 v${boardFw}` : ''}`;
}

// Who the board is, then what is on its card. A board that says nothing is let go
// at once, so the firmware installer can have the port.
async function inspectBoard(probeMs = 3000, attempts = 2) {
  let answered = false;
  for (let attempt = 0; attempt < attempts && !answered && writer; attempt++) {
    answered = await queryStats(probeMs);
  }
  if (!answered) {
    await releasePort('TamaNaruto 펌웨어 응답 없음');
    log('STATS에 응답하는 TamaNaruto 펌웨어가 없어 펌웨어 설치를 위해 포트를 넘겼습니다.');
    setStatus('pack', 'warn', 'TamaNaruto 펌웨어가 응답하지 않았습니다. 새 보드이거나 다운로드 모드로 '
      + '시작했다면 먼저 01단계에서 펌웨어를 설치하세요.');
    return false;
  }
  await describeBoard();
  return true;
}

async function describeBoard() {
  setConnected(true, boardLabel());
  log(`연결됨: ${boardLabel()}.`);
  refreshFlashAdvice();
  await renderHistory();
  await queryInstalledPacks();
}

async function queryInstalledPacks(mountTried = false) {
  installedPacks.clear();
  sdAvailable = true;
  const result = await commandLines('PACKS', PACK_QUERY_TIMEOUT_MS);
  if (result.outcome === null) {
    packProtocol = false;
    log('보드가 20초 안에 PACKS에 응답하지 않았습니다.');
    setStatus('pack', 'warn', '보드가 팩 정보를 알려주지 않았습니다. 펌웨어가 팩 버전보다 오래되었거나 '
      + '(v3.16) 바빴을 수 있습니다. 01단계에서 최신 펌웨어를 설치하거나 새로고침을 누르세요.');
  } else {
    packProtocol = true;
    sdAvailable = result.outcome !== 'ERR';
    for (const line of result.lines) {
      const match = /^PACK (\d+) (missing|legacy|[0-9a-fA-F]{8})$/.exec(line);
      if (match) installedPacks.set(Number(match[1]), match[2].toLowerCase());
    }
    for (const [, meta] of sortedPacks()) {
      const installed = installedPacks.get(meta.index);
      if (packIsCurrent(meta, installed)) verifiedPacks.set(meta.index, installed);
    }
    if (sdAvailable) {
      const current = sortedPacks().filter((entry) => packIsCurrent(entry[1], installedPacks.get(entry[1].index))).length;
      log(`스프라이트 저장소 확인: 게시된 팩 ${Object.keys(packs).length}개 중 ${current}개가 최신입니다.`);
    } else {
      log('보드에 마운트된 스프라이트 저장소가 없습니다 (1.75C는 LittleFS, 1.75는 microSD).');
      if (!mountTried && await mountCard()) return queryInstalledPacks(true);
    }
  }
  updatePackStatuses();
}

// PACKS says ERR when no card is mounted. SD MOUNT tries again without touching the
// card, which also finds one inserted after boot; only when that fails is formatting
// offered, behind a click and a confirmation. Older firmware formatted any card it
// could not read, unasked.
async function mountCard() {
  const { outcome } = await commandLines('SD MOUNT', 10000);
  if (outcome === 'DONE') {
    log('보드가 스프라이트 저장소를 마운트했습니다.');
    return true;
  }
  if (outcome === null) {
    setStatus('pack', 'warn', '보드에 사용할 수 있는 스프라이트 저장소가 없습니다. 1.75C라면 01단계에서 최신 펌웨어를 설치해 스프라이트 파티션을 만드세요.');
  } else {
    setStatus('pack', 'warn', '보드가 스프라이트 저장소를 읽지 못했습니다. 1.75C라면 아직 포맷되지 않았을 수 있습니다. '
      + '포맷하면 LittleFS 스프라이트 파티션이 만들어지며 세이브는 건드리지 않습니다.',
    { label: '저장소 포맷', run: () => void formatCard() });
  }
  return false;
}

async function formatCard() {
  if (!writer || !window.confirm('보드의 스프라이트 저장소를 포맷할까요? 안에 있는 스프라이트가 모두 지워집니다 (세이브는 유지). '
    + '이후 웹 설치 도구로 마을 팩을 다시 보내면 됩니다.')) return;
  setBusy(true);
  clearStatus('pack');
  try {
    log('스프라이트 저장소를 포맷하는 중...');
    const { outcome } = await commandLines('SD MOUNT FORMAT', 300000);
    if (outcome === null) {
      throw new Error('보드가 아직 끝나지 않았습니다. 응답하면 새로고침을 누르세요');
    }
    if (outcome !== 'DONE') {
      throw new Error('보드가 스프라이트 저장소를 포맷하지 못했습니다. 01단계에서 최신 펌웨어를 설치한 뒤 새로고침을 누르세요');
    }
    log('스프라이트 저장소를 포맷하고 마운트했습니다.');
    setStatus('pack', 'ok', '스프라이트 저장소가 준비되었습니다.');
    await queryInstalledPacks(true);
  } catch (error) {
    report('pack', '포맷 실패', error);
  } finally {
    setBusy(false);
  }
}

// The serial I/O that packs.js drives, with this page's port behind it.
const packIo = {
  writeLine,
  writeBytes: async (bytes) => {
    if (!writer) throw new Error('보드가 연결되어 있지 않습니다.');
    await writer.write(bytes);
  },
  waitForAny,
  command: commandLines,
  pause,
  resetQueue: () => { readQueue = []; },
  log,
};

function showProgress(label, fraction, detail = '') {
  const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  byId('progress').hidden = false;
  byId('progress-label').textContent = label;
  byId('progress-value').textContent = detail ? `${percent}% \u00b7 ${detail}` : `${percent}%`;
  byId('progress-fill').style.width = `${percent}%`;
  byId('progress-track').setAttribute('aria-valuenow', String(percent));
}

// The whole body with progress, and exactly `expected` bytes of it: a short read is
// reported as one, instead of surfacing later as a checksum mismatch.
async function fetchExact(url, expected, init, onProgress) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const out = new Uint8Array(expected);
  const body = response.body.getReader();
  let received = 0;
  for (;;) {
    const { value, done } = await body.read();
    if (done) break;
    if (received + value.length > expected) {
      await body.cancel().catch(() => {});
      throw new Error(`예상한 ${expected}바이트보다 더 많이 도착했습니다`);
    }
    out.set(value, received);
    received += value.length;
    onProgress(received);
  }
  if (received !== expected) throw new Error(`${expected}바이트를 기대했지만 ${received}바이트를 받았습니다`);
  return out.buffer;
}

// Keyed by the pack's own CRC, as the firmware parts and scripts are by theirs:
// Pages lets a browser keep a file for 10 minutes, so right after a release a
// cached old pack failed its checksum. The one retry bypasses the cache outright.
async function downloadPak(region, meta, signal, onProgress) {
  const url = `sprites-${region}.pak?v=${meta.crc32}`;
  try {
    const buffer = await fetchExact(url, meta.bytes, { signal }, onProgress);
    verifyPak(meta, buffer);
    return buffer;
  } catch (error) {
    if (signal.aborted) throw error;
    log(`${titleCase(region)} 팩 다운로드가 깔끔하지 않았습니다 (${error.message}); 캐시 없이 다시 시도...`);
  }
  try {
    const buffer = await fetchExact(url, meta.bytes, { signal, cache: 'reload' }, onProgress);
    verifyPak(meta, buffer);
    return buffer;
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(`${region} 팩 다운로드에 실패했습니다 (${error.message}). `
      + '사이트가 업데이트 중일 수 있으니 몇 분 뒤 다시 시도하세요');
  }
}

// Fetching starts here; the promise is awaited when the region's turn comes, so the
// next pack downloads while the one before it goes over USB.
function startDownload([region, meta], signal) {
  const job = { region, meta, received: 0, show: null };
  job.promise = downloadPak(region, meta, signal, (received) => {
    job.received = received;
    job.show?.();
  });
  job.promise.catch(() => {});   // reported when awaited, not as an unhandled rejection
  return job;
}

async function awaitDownload(job, where) {
  job.show = () => showProgress(`${where} 다운로드 중`, job.received / job.meta.bytes,
    `${MB(job.received)} / ${MB(job.meta.bytes)}`);
  job.show();
  try {
    return await job.promise;
  } finally {
    job.show = null;
  }
}

// By bytes and across every region in the install, with the time left taken from
// the rate this board is actually managing.
function batchDetail(batch) {
  const progress = batch.done + batch.file;
  const seconds = (batch.usbMs + (batch.since ? performance.now() - batch.since : 0)) / 1000;
  const detail = `${MB(progress)} / ${MB(batch.total)}`;
  if (seconds < 5 || progress < 262144) return `${detail} \u00b7 남은 시간 계산 중`;
  return `${detail} \u00b7 약 ${formatDuration((batch.total - progress) / (progress / seconds))} 남음`;
}

async function sendRegion(region, meta, buffer, batch, where) {
  const items = parsePak(buffer);
  log(`${titleCase(region)} 검증 완료 (${meta.crc32}); 파일 ${items.length}개 준비됨.`);
  if (packProtocol && !await expectDone(`PACK BEGIN ${meta.index}`)) {
    throw new Error(`보드가 ${region} 팩 시작을 거부했습니다`);
  }
  let skipped = 0;
  batch.since = performance.now();
  try {
    for (const item of items) {
      const label = `${where} \u00b7 ${item.name.replace('mons/', '')}`;
      const started = performance.now();
      const result = await installFile(packIo, item, {
        sums: Boolean(sumSupported),
        onProgress: (bytes) => {
          batch.file = bytes;
          showProgress(label, (batch.done + bytes) / batch.total, batchDetail(batch));
        },
      });
      if (result === 'skipped') {
        skipped++;
      } else {
        batch.sent += item.data.length;
        batch.sentMs += performance.now() - started;
      }
      batch.done += item.data.length;
      batch.file = 0;
    }
  } finally {
    batch.usbMs += performance.now() - batch.since;
    batch.since = 0;
  }
  if (packProtocol) {
    if (!await expectDone(`PACK COMMIT ${meta.index} ${meta.crc32}`, PACK_COMMIT_TIMEOUT_MS)) {
      throw new Error(`파일은 도착했지만 보드가 ${region} 팩을 검증하지 못했습니다`);
    }
    installedPacks.set(meta.index, meta.crc32.toLowerCase());
    verifiedPacks.set(meta.index, meta.crc32.toLowerCase());
  }
  const checked = sumSupported ? ', 모든 파일을 저장소에서 다시 읽어 확인' : '';
  const already = skipped ? `; 파일 ${items.length}개 중 ${skipped}개는 이미 있었음` : '';
  log(`${titleCase(region)} 설치 완료${checked}${already}.`);
}

async function installRegions(selected) {
  if (!selected.length || !writer) return;
  setBusy(true);
  clearStatus('pack');
  failedRegions = [];
  const batch = {
    total: selected.reduce((sum, [, meta]) => sum + meta.bytes, 0),
    done: 0, file: 0, sent: 0, sentMs: 0, usbMs: 0, since: 0,
  };
  const aborter = new AbortController();
  let completed = 0;
  try {
    if (sumSupported === null) {
      sumSupported = await probeSum(packIo);
      log(sumSupported
        ? '이 펌웨어는 파일을 다시 읽어 확인하므로 각 파일을 저장소에서 검증하고 이미 있는 파일은 건너뜁니다.'
        : '이 펌웨어는 파일을 다시 읽을 수 없어(v3.25 이하) 도착하는 대로만 확인합니다.');
    }
    let job = startDownload(selected[0], aborter.signal);
    for (let i = 0; i < selected.length; i++) {
      const [region, meta] = selected[i];
      const where = `${titleCase(region)} (${i + 1}/${selected.length})`;
      const buffer = await awaitDownload(job, where);
      job = selected[i + 1] ? startDownload(selected[i + 1], aborter.signal) : null;
      await sendRegion(region, meta, buffer, batch, where);
      completed++;
    }
    showProgress('설치 완료', 1, MB(batch.total));
    if (batch.sent >= 4 * 1048576) measuredRate = batch.sent / (batch.sentMs / 1000);
    if (packProtocol) {
      await queryInstalledPacks();
      if (await restoreVerifiedPackMarkers()) await queryInstalledPacks();
    }
    // Firmware that reports fw= also reloads thumbs.bin by itself; older firmware
    // shows the new thumbnails only after a restart.
    const restart = boardFw ? '' : ' 새 썸네일을 갤러리에 표시하려면 보드를 재시작하세요.';
    log(`선택한 지역 ${completed}개가 모두 준비되었습니다.`);
    setStatus('pack', 'ok', `지역 ${completed}개 설치 완료`
      + `${sumSupported ? ' 및 저장소에서 재확인' : ''}.${restart}`);
  } catch (error) {
    failedRegions = selected.slice(completed);
    log(`설치 중단: 선택한 지역 ${selected.length}개 중 ${completed}개 완료 후 오류: ${error.message}`);
    if (writer && packProtocol) {
      try { await queryInstalledPacks(); } catch { /* the connection may have gone with the failure */ }
    }
    setStatus('pack', 'error', sentence(`설치 중단: ${error.message}`), { label: '다시 시도', run: retryInstall });
  } finally {
    aborter.abort();
    updatePackStatuses();
    setBusy(false);
  }
}

function retryInstall() {
  if (!failedRegions.length) return;
  if (!writer) {
    setStatus('pack', 'warn', '보드를 다시 연결한 뒤 다시 시도를 누르세요.', { label: '다시 시도', run: retryInstall });
    return;
  }
  void installRegions(failedRegions);
}

async function restoreVerifiedPackMarkers() {
  const missing = [...verifiedPacks].filter(([index, crc]) => installedPacks.get(index) !== crc);
  if (!missing.length) return 0;
  log(`검증된 팩 표시 ${missing.length}개를 복원하는 중...`);
  for (const [index, crc] of missing) {
    if (!await expectDone(`PACK BEGIN ${index}`) ||
        !await expectDone(`PACK COMMIT ${index} ${crc}`, PACK_COMMIT_TIMEOUT_MS)) {
      throw new Error(`지역 ${index}의 버전 표시를 복원하지 못했습니다`);
    }
    installedPacks.set(index, crc);
  }
  log(`검증된 팩 표시 ${missing.length}개를 복원했습니다.`);
  return missing.length;
}

function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// Reads the save off the board and VERIFIES it before handing it back.
//
// The verification is the point. The previous version accepted the capture if it
// had seen at least one chunk and a closing commit line, which a TRUNCATED read
// also satisfies -- so a short capture was downloaded and presented as a backup.
// verifyBackup() compares the byte count the board declared against the hex that
// actually arrived and checks the checksum, and it is the same function that
// vets a file on the way back in.
//
// Throws with a reason. A caller must never treat an unverified capture as a
// backup: that is the one failure mode a backup feature cannot recover from.
async function captureSave() {
  readQueue = [];
  await writeLine('EXPORT');
  const lines = [];
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const line = await readLine(deadline - Date.now());
    if (line === null) throw new Error('보드가 내보내기를 끝내지 않았습니다');
    if (line === 'EXPORT FAIL') throw new Error('펌웨어가 백업을 만들지 못했습니다');
    if (line.startsWith('# TamaNaruto save') || line.startsWith('IMPORT ')) lines.push(line);
    if (line === 'IMPORT') {
      lines.push(line);
      break;
    }
  }
  if (lines.at(-1) !== 'IMPORT') throw new Error('내보내기가 끝나기 전에 멈췄습니다');
  // The board it came from, as a comment: a paste into the console ignores it, and
  // parseBackup() reads it, so a restore onto a different board can say so.
  if (boardId) lines.splice(1, 0, `# board ${boardId}`);
  const text = `${lines.join('\n')}\n`;
  const parsed = verifyBackup(text);           // throws if it is not sound
  return { text, parsed, describe: describeBackup(parsed.blob) };
}

async function backupSave() {
  setBusy(true);
  clearStatus('save');
  try {
    const capture = await captureSave();
    const kept = await storeBackup(capture);
    downloadCapture(capture);
    if (boardId) backedUp.add(boardId);
    log(`세이브 백업을 검증해 다운로드했습니다 (${capture.parsed.blob.length}바이트, `
        + `필드 ${capture.parsed.fields}개).`);
    setStatus('save', 'ok', `백업 검증 및 다운로드 완료: ${saveSummary(capture.describe, dexInfo)}.`
      + (kept ? '' : ' 이 브라우저는 사본을 보관하지 못했으니 파일을 잘 보관하세요.'));
    refreshFlashAdvice();
  } catch (error) {
    report('save', '백업 실패', error);
  } finally {
    setBusy(false);
  }
}

function downloadCapture(capture) {
  downloadText(backupFileName(capture.describe?.trainer), capture.text);
}

// ---------------------------------------------------------------------------
// Backup history, kept in this browser.
//
// IndexedDB rather than localStorage: it is asynchronous, it stores structured
// values without stringifying them, and it is not sharing a ~5 MB synchronous
// budget with everything else on the origin. A save is only a couple of KB so
// neither would run out, but there is no reason to pick the one that blocks.
//
// THIS IS A CONVENIENCE, NOT A BACKUP, and the page says so. It lives in one
// browser profile on one machine and it is deleted by "clear site data", by
// private browsing, and by moving to another computer. That is why every capture
// is also written to disk as a file: the file is the backup, and this is the
// thing that makes restoring a moment's work instead of a search through
// Downloads. Presenting it as durable would be worse than not having it.
const DB_NAME = 'tamanaruto-saves';
const DB_STORE = 'backups';
const HISTORY_LIMIT = 12;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('could not open the backup database'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('the backup database rejected the write'));
    tx.onabort = () => reject(tx.error || new Error('the backup database aborted'));
  });
}

async function storeBackup(capture, note = '') {
  try {
    const db = await openDb();
    const record = {
      at: Date.now(),
      text: capture.text,
      bytes: capture.parsed.blob.length,
      board: boardId,
      trainer: capture.describe?.trainer || '',
      dex: capture.describe?.dex ?? null,
      ageMinutes: capture.describe?.ageMinutes ?? null,
      note,
    };
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).add(record);
    await txDone(tx);
    await pruneBackups(db);
    db.close();
    await renderHistory();
    return true;
  } catch (error) {
    // A verified capture is still a good backup even if the history could not be
    // written -- private browsing blocks IndexedDB entirely, and failing the whole
    // operation for that would be perverse.
    log(`이 브라우저가 세이브 사본을 보관하지 못했습니다: ${error.message}`);
    return false;
  }
}

async function listBackups() {
  try {
    const db = await openDb();
    const rows = await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

// The limit is per board, so a second board's backups cannot push the first's out.
async function pruneBackups(db) {
  const rows = await new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
  const kept = new Map();
  const doomed = [];
  for (const row of rows.sort((a, b) => b.at - a.at)) {
    const count = kept.get(row.board || '') || 0;
    if (count >= HISTORY_LIMIT) doomed.push(row);
    else kept.set(row.board || '', count + 1);
  }
  if (!doomed.length) return;
  const tx = db.transaction(DB_STORE, 'readwrite');
  for (const row of doomed) tx.objectStore(DB_STORE).delete(row.id);
  await txDone(tx);
}

async function clearBackups() {
  try {
    const db = await openDb();
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).clear();
    await txDone(tx);
    db.close();
  } catch (error) {
    log(`기록을 지우지 못했습니다: ${error.message}`);
  }
}

function historyLabel(row) {
  const when = new Date(row.at).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const bits = [saveSummary({ trainer: row.trainer, dex: row.dex, ageMinutes: row.ageMinutes }, dexInfo)];
  bits.push(`${row.bytes}바이트`);
  if (row.board) bits.push(`보드 ${row.board}`);
  if (row.note) bits.push(row.note);
  return { when, detail: bits.join(' \u00b7 ') };
}

async function renderHistory() {
  const host = byId('history');
  if (!host) return;
  const rows = await listBackups();
  host.textContent = '';
  byId('history-clear').disabled = !rows.length;
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '이 브라우저에 저장된 백업이 아직 없습니다.';
    host.append(empty);
    return;
  }
  for (const row of rows) {
    const { when, detail } = historyLabel(row);
    const item = document.createElement('div');
    item.className = 'history-row';

    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = when;
    const sub = document.createElement('p');
    sub.className = 'muted';
    sub.textContent = detail;
    copy.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'history-actions';

    const restore = document.createElement('button');
    restore.className = 'button button-secondary history-restore';
    restore.textContent = '복원';
    restore.disabled = busy || !writer;
    restore.addEventListener('click', () => void restoreText(row.text, `${when} 백업`, row.board));

    const save = document.createElement('button');
    save.className = 'button button-secondary';
    save.textContent = '다운로드';
    save.addEventListener('click', () => downloadText(backupFileName(row.trainer, new Date(row.at)), row.text));

    actions.append(restore, save);
    item.append(copy, actions);
    host.append(item);
  }
}

// This is deliberately separate from firmware installation. Both this page and
// esp-web-tools must call navigator.serial.requestPort(), and the browser requires
// a fresh user click for each picker. Once the verified backup is downloaded, the
// port is released so the independent Install firmware control can claim it.
async function backupBeforeInstall() {
  setBusy(true);
  clearStatus('flash');
  let captured = false;
  try {
    if (!writer) {
      log('현재 세이브를 읽으려고 연결하는 중...');
      await attach(await navigator.serial.requestPort());
      if (!await queryStats(3000) && !await queryStats(3000)) {
        throw new Error('응답하는 TamaNaruto 펌웨어가 없어 백업할 세이브가 없습니다. '
          + '새 보드는 곧바로 펌웨어 설치로 가면 됩니다');
      }
    }
    const capture = await captureSave();
    await storeBackup(capture);
    downloadCapture(capture);
    if (boardId) backedUp.add(boardId);
    captured = true;
    log(`백업을 검증해 다운로드했습니다 (${capture.parsed.blob.length}바이트).`);
    setStatus('flash', 'ok', `백업 검증 및 다운로드 완료: ${saveSummary(capture.describe, dexInfo)}. `
      + '이제 펌웨어 설치를 선택하세요.');
  } catch (error) {
    if (error.name === 'NotFoundError') log('보드를 선택하지 않아 백업을 만들지 않았습니다.');
    else report('flash', '백업하지 않음', error);
  } finally {
    await releasePort(captured ? '백업 완료 후 보드 연결 해제' : '보드 연결 안 됨');
    setBusy(false);
    refreshFlashAdvice();
  }
}

async function restoreText(text, label, fromBoard = '') {
  let incoming;
  try {
    incoming = verifyBackup(text);
  } catch (error) {
    report('save', '보내기 전에 복원 거부됨', error);
    return;
  }
  setBusy(true);
  clearStatus('save');
  try {
    // The one action on this page that destroys a save, so it keeps one first: what
    // is on the board goes into Recent backups, and a wrong file is undone from there.
    // A save that will not export is why some people restore, so that is reported,
    // never fatal.
    let current = null;
    let unreadable = '';
    try { current = await captureSave(); } catch (error) { unreadable = error.message; }
    let kept = false;
    if (current) {
      kept = await storeBackup(current, '복원 전에 보관');
      if (!kept) downloadCapture(current);
    }
    const source = incoming.board || fromBoard;
    const lines = [
      `${boardId ? `보드 ${boardId}` : '이 보드'}의 세이브를 ${label}(으)로 바꿀까요?`,
      '',
      `지금 보드에 있는 세이브: ${current ? saveSummary(current.describe, dexInfo) : `읽을 수 없음 (${unreadable})`}`,
      `백업 안의 세이브: ${saveSummary(describeBackup(incoming.blob), dexInfo)}`,
    ];
    if (source && boardId && source !== boardId) {
      lines.push('', `이 백업은 이 보드가 아닌 보드 ${source}에서 만든 것입니다.`);
    }
    lines.push('', current
      ? (kept ? '현재 세이브 사본은 아래 최근 백업에 보관됩니다.' : '현재 세이브 사본을 다운로드했습니다.')
      : '현재 세이브를 읽지 못해 사본이 없습니다.');
    lines.push('보드가 백업을 검증한 뒤 세이브를 바꾸고 재시작합니다.');
    if (!window.confirm(lines.join('\n'))) {
      log('복원을 취소했습니다.');
      return;
    }
    readQueue = [];
    // The protocol lives in savefile.js so it can be tested without a board; this
    // only supplies the I/O. See sendBackup() for why the acknowledgement is
    // detected rather than assumed.
    await sendBackup(incoming.commands, {
      writeLine,
      waitForAny,
      pause,
      log,
      resetQueue: () => { readQueue = []; },
    });
    log('세이브를 검증하고 복원했습니다. 보드가 재시작됩니다.');
    const expected = boardId;
    // A restart drops the USB device, so the port is gone whether we tidy up or
    // not -- releasing it properly is what lets the page open it again.
    await releasePort('보드 재시작 중');
    setStatus('save', 'ok', '복원 완료. 보드가 재시작 중이며 돌아오면 이 페이지가 다시 연결합니다.');
    expectBoard(expected, '복원');
  } catch (error) {
    report('save', '복원 실패', error);
  } finally {
    setBusy(false);
  }
}

// After a restore restarts the board, or the flasher closes, the board comes back by
// itself, and finding it again is this page's job rather than the player's.
// getPorts() lists ports this origin was granted before, and opening one needs no
// picker. After a restore the board is known and checked by its ID; after the
// flasher it is not, so only a lone candidate is taken.
let reconnectTimer = 0;
function scheduleReconnect(ms = 1500) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => void tryReconnect(), ms);
}

function expectBoard(board, reason) {
  reconnect = { board, reason, until: Date.now() + 30000 };
  scheduleReconnect(1000);
}

async function tryReconnect() {
  if (!reconnect || !('serial' in navigator)) return;
  if (port) { reconnect = null; return; }            // connected some other way meanwhile
  if (busy || reconnecting) { scheduleReconnect(); return; }
  if (Date.now() > reconnect.until) {
    reconnect = null;
    setStatus('pack', 'info', '보드가 스스로 돌아오지 않았습니다. 준비되면 보드 연결을 누르세요.');
    return;
  }
  const wanted = reconnect;
  // Install firmware clears `reconnect`, and the port must then be left alone.
  const cancelled = () => reconnect !== wanted;
  reconnecting = true;
  setBusy(true);
  let found = false;
  try {
    const candidates = await navigator.serial.getPorts();
    if (!wanted.board && candidates.length > 1) {
      reconnect = null;
      setStatus('pack', 'info', '보드가 여러 대 연결되어 있습니다. 보드 연결을 눌러 하나를 고르세요.');
      return;
    }
    for (const candidate of candidates) {
      if (cancelled()) break;
      try { await attach(candidate); } catch { continue; }   // still being closed, or gone
      const answered = await queryStats(BOOT_PROBE_MS);
      if (cancelled()) {
        if (port) await releasePort();
        break;
      }
      if (answered && (!wanted.board || !boardId || boardId === wanted.board)) {
        found = true;
        break;
      }
      await releasePort('보드 연결 안 됨');
    }
  } finally {
    reconnecting = false;
    setBusy(false);
  }
  if (found) {
    reconnect = null;
    log(`${wanted.reason} 후 보드를 다시 찾았습니다.`);
    setBusy(true);
    try { await describeBoard(); }
    catch (error) { report('pack', '보드를 읽을 수 없음', error); }
    finally { setBusy(false); }
  } else if (reconnect) {
    scheduleReconnect();
  }
}

byId('connect').addEventListener('click', async () => {
  setBusy(true);
  clearStatus('pack');
  reconnect = null;
  try {
    await attach(await navigator.serial.requestPort());
    log('보드에 연결됨. 어떤 보드인지 확인하는 중...');
    await inspectBoard();
  } catch (error) {
    if (error.name === 'NotFoundError') log('보드를 선택하지 않았습니다.');
    else report('pack', '연결하지 못함', error);
    if (port) await releasePort();
  } finally {
    setBusy(false);
  }
});

byId('refresh-packs').addEventListener('click', async () => {
  setBusy(true);
  clearStatus('pack');
  try { await queryInstalledPacks(); }
  catch (error) { report('pack', '팩 새로고침 실패', error); }
  finally { setBusy(false); }
});

byId('select-needed').addEventListener('click', () => {
  for (const option of document.querySelectorAll('.pack-option')) {
    const input = option.querySelector('input');
    input.checked = option.dataset.needed === 'true';
    option.classList.toggle('selected', input.checked);
  }
  refreshSelection();
});

byId('install').addEventListener('click', () => void installRegions(selectedPacks()));

byId('files-button').addEventListener('click', () => byId('files').click());
byId('files').addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length || !writer) return;
  setBusy(true);
  clearStatus('pack');
  try {
    if (packProtocol) {
      for (const [, meta] of sortedPacks()) await expectDone(`PACK BEGIN ${meta.index}`);
    }
    if (sumSupported === null) sumSupported = await probeSum(packIo);
    const items = [];
    for (const file of files) items.push({ name: `mons/${file.name}`, data: new Uint8Array(await file.arrayBuffer()) });
    const total = items.reduce((sum, item) => sum + item.data.length, 0);
    let done = 0;
    for (const item of items) {
      const label = `직접 파일 \u00b7 ${item.name.replace('mons/', '')}`;
      await installFile(packIo, item, {
        sums: Boolean(sumSupported),
        onProgress: (bytes) => showProgress(label, (done + bytes) / total, `${MB(done + bytes)} / ${MB(total)}`),
      });
      done += item.data.length;
    }
    showProgress('직접 파일 전송 완료', 1);
    log(`직접 파일 ${items.length}개를 설치했습니다. 팩 버전은 미검증으로 표시됩니다.`);
    setStatus('pack', 'ok', `직접 파일 ${items.length}개 설치 완료. `
      + '다시 설치할 때까지 모든 팩이 버전 미표기로 표시됩니다.');
    await queryInstalledPacks();
  } catch (error) {
    report('pack', '직접 파일 전송 실패', error);
  } finally {
    setBusy(false);
  }
});

byId('backup').addEventListener('click', backupSave);
byId('restore-button').addEventListener('click', () => byId('restore').click());
byId('restore').addEventListener('change', (event) => {
  const [file] = event.target.files;
  if (file) void file.text().then((text) => restoreText(text, file.name));
  event.target.value = '';
});
byId('backup-save').addEventListener('click', backupBeforeInstall);
// Install firmware hands the port to esp-web-tools, which cannot open one this page
// still holds. This runs first (it is on the button, theirs is on the slot around
// it), and the close is done long before anyone has picked a port in the chooser.
byId('flash-activate').addEventListener('click', () => {
  reconnect = null;
  if (port) void releasePort('펌웨어 설치 도구로 넘김');
});
byId('history-clear').addEventListener('click', async () => {
  if (!window.confirm('이 브라우저에 저장된 백업을 모두 지울까요? 다운로드한 .tpsave 파일은 영향받지 않습니다.')) return;
  await clearBackups();
  await renderHistory();
  log('브라우저 백업 기록을 지웠습니다.');
});
byId('clear-log').addEventListener('click', () => { logElement.textContent = ''; });

// Everything a bug report needs, in one paste. The board ID is a label, not a secret.
function diagnostics() {
  const edition = selectedEdition();
  const installed = sortedPacks().map(([region, meta]) => `${region}=${installedPacks.get(meta.index) || '?'}`);
  return [
    'TamaNaruto installer diagnostics',
    `page: ${location.origin}${location.pathname} ${new URL(import.meta.url).search}`,
    `browser: ${navigator.userAgent}`,
    `web serial: ${'serial' in navigator ? 'yes' : 'no'}`,
    `board: ${boardId || 'unknown'}, firmware ${boardFw ? `v${boardFw}` : 'not reported'}, `
      + `${writer ? 'connected' : 'not connected'}`,
    `storage: ${sdAvailable ? 'mounted' : 'not mounted'}, pack versions ${packProtocol ? 'yes' : 'no'}, `
      + `read-back ${sumSupported === null ? 'untested' : sumSupported ? 'yes' : 'no'}`,
    `packs: ${installed.join(' ')}`,
    `selected firmware: ${edition ? `${edition.name} v${edition.version}` : 'none'}`,
    '',
    '--- activity ---',
    logElement.textContent,
  ].join('\n');
}

byId('copy-log').addEventListener('click', async () => {
  const text = diagnostics();
  try {
    await navigator.clipboard.writeText(text);
    log('진단 정보를 클립보드에 복사했습니다. 버그 신고에 붙여넣으면 됩니다.');
  } catch {
    downloadText('tamanaruto-diagnostics.txt', text);
    log('클립보드를 사용할 수 없어 진단 정보를 파일로 다운로드했습니다.');
  }
});

// Leaving mid-job loses no data -- pack markers and IMPORT's validation see to that
// -- but it does throw the job away, which can be most of an hour of transfer.
window.addEventListener('beforeunload', (event) => {
  if (!busy) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('visibilitychange', () => void syncWakeLock());

void renderHistory();   // the list is worth showing before anything is connected
void loadJson('dex.json').then((data) => { dexInfo = data; return renderHistory(); }).catch(() => {});

if (!('serial' in navigator)) byId('unsupported').hidden = false;
if ('serial' in navigator) {
  navigator.serial.addEventListener('disconnect', (event) => {
    // Every granted port fires this, so a second board being unplugged is not ours.
    if (event.target === port) void releasePort('보드 연결 끊김');
  });
  navigator.serial.addEventListener('connect', () => { if (reconnect) scheduleReconnect(300); });
}
// esp-web-tools' dialog fires "closed" (it bubbles) as it lets go of the port, which
// is when the board it flashed can be found again.
document.addEventListener('closed', (event) => {
  if (event.target?.localName === 'ewt-install-dialog') expectBoard('', '펌웨어 설치');
});

await Promise.all([loadEditions(), loadPacks()]);
syncControls();
refreshIcons();