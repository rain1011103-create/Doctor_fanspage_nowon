const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'doctortest';
const DATA_FILE = path.join(__dirname, 'news.json');
const TEAM_FILE = path.join(__dirname, 'team.json');
const STATS_FILE = path.join(__dirname, 'stats.json');
const NEWS_PER_PAGE = 10;

// GitHub 持久化設定（設定後公告、管理團隊與瀏覽次數會自動 Commit 回 GitHub）
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_OWNER = process.env.GITHUB_OWNER || 'rain1011103-create';
const GITHUB_REPO = process.env.GITHUB_REPO || 'Doctor_fanspage_nowon';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_DATA_PATH = process.env.GITHUB_DATA_PATH || 'news.json';
const GITHUB_TEAM_PATH = process.env.GITHUB_TEAM_PATH || 'team.json';
const GITHUB_STATS_PATH = process.env.GITHUB_STATS_PATH || 'stats.json';

const ROLE_ORDER = {
  '主管': 1,
  '值班主管': 2,
  '管理員': 3,
  '小幫手': 4
};
const VALID_ROLES = Object.keys(ROLE_ORDER);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(__dirname));

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(';').forEach((cookie) => {
    const parts = cookie.split('=');
    const key = parts.shift().trim();
    const val = decodeURIComponent(parts.join('='));
    list[key] = val;
  });
  return list;
}

function appendCookie(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [prev, cookieStr]);
  }
}

function shouldCountView(req, res, cookieName, ttlSec = 600) {
  const cookies = parseCookies(req);
  if (cookies[cookieName]) return false;
  appendCookie(res, `${cookieName}=1; Path=/; SameSite=Lax; Max-Age=${ttlSec}`);
  return true;
}

// 無狀態簽章 Cookie，伺服器重啟也不會登出
function makeSessionToken() {
  return crypto
    .createHmac('sha256', ADMIN_PASSWORD)
    .update('doctor-admin-session-v1')
    .digest('hex');
}

function isAdmin(req) {
  const cookies = parseCookies(req);
  if (!cookies.admin_session) return false;
  return cookies.admin_session === makeSessionToken();
}

function getDefaultSeedNews() {
  return [
    {
      id: '1',
      category: '公告',
      title: '醫生の與與官方公告平台正式啟用',
      date: '2026-12-25',
      image: '',
      video: '',
      content:
        '歡迎來到「醫生の與與」。\n\n本站提供最新時事動態、活動紀錄與重要公告，點擊任一標題即可閱讀完整內容與相關照片或影片。'
    }
  ];
}

function getDefaultSeedTeam() {
  return [{ id: 't-1', role: '主管', name: '團長' }];
}

function getDefaultSeedStats() {
  return { totalViews: 0, newsViews: {} };
}

function sortTeamByRank(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const rankA = ROLE_ORDER[a.role] || 99;
    const rankB = ROLE_ORDER[b.role] || 99;
    if (rankA !== rankB) return rankA - rankB;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant');
  });
}

function loadLocalJson(filePath, seedFn) {
  if (!fs.existsSync(filePath)) {
    const seed = seedFn();
    fs.writeFileSync(filePath, JSON.stringify(seed, null, 2), 'utf8');
    return seed;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return seedFn();
  }
}

function saveLocalJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function hasGitHubPersistence() {
  return Boolean(GITHUB_TOKEN && GITHUB_OWNER && GITHUB_REPO);
}

async function githubRequest(endpoint, options = {}) {
  if (typeof fetch !== 'function') {
    throw new Error('目前 Node 環境不支援 fetch');
  }
  return fetch(`https://api.github.com${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'doctor-fanspage-nowon',
      ...(options.headers || {})
    }
  });
}

async function loadJsonFromGitHub(repoPath, seedFn, label) {
  const encodedPath = repoPath.split('/').map(encodeURIComponent).join('/');
  const res = await githubRequest(
    `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encodedPath}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
  );

  if (res.status === 404) {
    const seed = seedFn();
    await saveJsonToGitHub(repoPath, seed, `Initialize ${repoPath}`);
    return seed;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`讀取 GitHub ${label} 失敗 (${res.status}): ${text}`);
  }

  const data = await res.json();
  const decoded = Buffer.from(data.content || '', 'base64').toString('utf8');
  return JSON.parse(decoded);
}

async function saveJsonToGitHub(repoPath, data, message) {
  const encodedPath = repoPath.split('/').map(encodeURIComponent).join('/');
  let sha;

  const getRes = await githubRequest(
    `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encodedPath}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
  );
  if (getRes.ok) {
    const existing = await getRes.json();
    sha = existing.sha;
  }

  const contentBase64 = Buffer.from(JSON.stringify(data, null, 2), 'utf8').toString('base64');
  const body = {
    message,
    content: contentBase64,
    branch: GITHUB_BRANCH
  };
  if (sha) body.sha = sha;

  const putRes = await githubRequest(
    `/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${encodedPath}`,
    {
      method: 'PUT',
      body: JSON.stringify(body)
    }
  );

  if (!putRes.ok) {
    const text = await putRes.text();
    throw new Error(`寫入 GitHub ${repoPath} 失敗 (${putRes.status}): ${text}`);
  }
}

async function loadNews() {
  if (!hasGitHubPersistence()) {
    return loadLocalJson(DATA_FILE, getDefaultSeedNews);
  }
  try {
    const list = await loadJsonFromGitHub(GITHUB_DATA_PATH, getDefaultSeedNews, 'news.json');
    saveLocalJson(DATA_FILE, list);
    return list;
  } catch (err) {
    console.error('[loadNews fallback]', err.message);
    return loadLocalJson(DATA_FILE, getDefaultSeedNews);
  }
}

async function saveNews(list, commitMessage = 'Update news.json') {
  saveLocalJson(DATA_FILE, list);
  if (hasGitHubPersistence()) {
    await saveJsonToGitHub(GITHUB_DATA_PATH, list, commitMessage);
  }
}

async function loadTeam() {
  const raw = !hasGitHubPersistence()
    ? loadLocalJson(TEAM_FILE, getDefaultSeedTeam)
    : await (async () => {
        try {
          const list = await loadJsonFromGitHub(GITHUB_TEAM_PATH, getDefaultSeedTeam, 'team.json');
          saveLocalJson(TEAM_FILE, list);
          return list;
        } catch (err) {
          console.error('[loadTeam fallback]', err.message);
          return loadLocalJson(TEAM_FILE, getDefaultSeedTeam);
        }
      })();
  return sortTeamByRank(raw);
}

async function saveTeam(list, commitMessage = 'Update team.json') {
  const sorted = sortTeamByRank(list);
  saveLocalJson(TEAM_FILE, sorted);
  if (hasGitHubPersistence()) {
    await saveJsonToGitHub(GITHUB_TEAM_PATH, sorted, commitMessage);
  }
  return sorted;
}

// ===== 瀏覽次數持久化管理（重啟不歸零＋去重冷卻） =====
let statsCache = null;
let statsInitPromise = null;
let statsDirty = false;
let statsSyncTimer = null;

function normalizeStats(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const totalViews = Number.isFinite(Number(obj.totalViews)) ? Number(obj.totalViews) : 0;
  const newsViews = obj.newsViews && typeof obj.newsViews === 'object' ? { ...obj.newsViews } : {};
  return { totalViews, newsViews };
}

async function ensureStatsLoaded() {
  if (statsCache) return statsCache;
  if (statsInitPromise) return statsInitPromise;

  statsInitPromise = (async () => {
    let loaded = null;
    if (hasGitHubPersistence()) {
      try {
        loaded = await loadJsonFromGitHub(GITHUB_STATS_PATH, getDefaultSeedStats, 'stats.json');
      } catch (err) {
        console.error('[loadStats fallback]', err.message);
      }
    }
    if (!loaded) {
      loaded = loadLocalJson(STATS_FILE, getDefaultSeedStats);
    }
    statsCache = normalizeStats(loaded);
    saveLocalJson(STATS_FILE, statsCache);
    return statsCache;
  })();

  return statsInitPromise;
}

async function flushStatsToGitHub() {
  if (!hasGitHubPersistence() || !statsCache || !statsDirty) return;
  statsDirty = false;
  try {
    await saveJsonToGitHub(GITHUB_STATS_PATH, statsCache, 'Update stats.json (views)');
  } catch (err) {
    statsDirty = true;
    console.error('[flushStatsToGitHub]', err.message);
  }
}

function scheduleStatsSync() {
  if (!hasGitHubPersistence()) return;
  statsDirty = true;
  if (statsSyncTimer) return;
  statsSyncTimer = setTimeout(async () => {
    statsSyncTimer = null;
    await flushStatsToGitHub();
  }, 30000);
}

async function recordSiteView() {
  const stats = await ensureStatsLoaded();
  stats.totalViews += 1;
  saveLocalJson(STATS_FILE, stats);
  scheduleStatsSync();
  return stats;
}

async function recordNewsView(newsId) {
  const stats = await ensureStatsLoaded();
  const current = Number(stats.newsViews[newsId] || 0);
  stats.newsViews[newsId] = current + 1;
  saveLocalJson(STATS_FILE, stats);
  scheduleStatsSync();
  return {
    totalViews: stats.totalViews,
    articleViews: stats.newsViews[newsId]
  };
}

process.on('SIGTERM', async () => {
  await flushStatsToGitHub();
  process.exit(0);
});

process.on('SIGINT', async () => {
  await flushStatsToGitHub();
  process.exit(0);
});

function escapeHtml(str) {
  const s = String(str === undefined || str === null ? '' : str);
  const amp = String.fromCharCode(38);
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code === 38) out += amp + 'amp;';
    else if (code === 60) out += amp + 'lt;';
    else if (code === 62) out += amp + 'gt;';
    else if (code === 34) out += amp + 'quot;';
    else if (code === 39) out += amp + '#39;';
    else out += s[i];
  }
  return out;
}

function linkifyAndEscape(text) {
  const safe = escapeHtml(text);
  return safe.replace(/(https?:\/\/[^\s]+)/g, (url) => {
    return `<a class="content-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });
}

function getYouTubeEmbedUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  const match =
    url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/) ||
    null;
  if (match && match[1]) {
    return `https://www.youtube.com/embed/${match[1]}`;
  }
  return '';
}

function renderVideoEmbed(rawUrl, title = '影片') {
  const url = String(rawUrl || '').trim();
  if (!url) return '';

  const ytEmbed = getYouTubeEmbedUrl(url);
  if (ytEmbed) {
    const isShort = /youtube\.com\/shorts\//.test(url);
    return `
      <div class="video-frame ${isShort ? 'is-short' : ''}">
        <iframe
          src="${escapeHtml(ytEmbed)}"
          title="${escapeHtml(title)}"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen
        ></iframe>
      </div>
    `;
  }

  if (/^https?:\/\//i.test(url) && /\.(mp4|webm|ogg)(\?.*)?$/i.test(url)) {
    return `
      <div class="video-frame">
        <video controls playsinline preload="metadata" src="${escapeHtml(url)}"></video>
      </div>
    `;
  }

  if (/^https?:\/\//i.test(url)) {
    return `
      <p style="margin-bottom:24px;">
        <a class="content-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">點此開啟影片連結：${escapeHtml(url)}</a>
      </p>
    `;
  }

  return '';
}

function findHeroImage() {
  const candidates = ['hero.jpg', 'hero.jpeg', 'hero.png', 'hero.webp', 'banner.png', 'banner.jpg'];
  for (const name of candidates) {
    if (fs.existsSync(path.join(__dirname, name))) {
      return `/${name}`;
    }
  }
  return '';
}

const baseStyles = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { scroll-behavior: smooth; }
  body {
    font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif;
    background-color: #f7f6f2;
    color: #1f2428;
    line-height: 1.75;
    -webkit-font-smoothing: antialiased;
  }
  a { color: inherit; text-decoration: none; }

  .hero-stage {
    position: relative;
    width: 100%;
    height: 100svh;
    min-height: 540px;
    overflow: hidden;
    background: #152238;
    display: flex;
    align-items: flex-end;
  }
  .hero-media {
    position: absolute;
    inset: -4%;
    width: 108%;
    height: 108%;
    object-fit: cover;
    transform: translate3d(0, var(--hero-y, 0px), 0) scale(var(--hero-scale, 1.04));
    transition: transform 0.12s ease-out;
    will-change: transform;
  }
  .hero-scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      to bottom,
      rgba(15, 23, 36, 0.18) 0%,
      rgba(15, 23, 36, 0.25) 48%,
      rgba(15, 23, 36, 0.78) 100%
    );
  }
  .hero-content {
    position: relative;
    z-index: 2;
    width: 100%;
    max-width: 960px;
    margin: 0 auto;
    padding: 0 24px 56px;
    color: #ffffff;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 24px;
  }
  .hero-kicker {
    font-size: 12px;
    letter-spacing: 0.22em;
    text-transform: uppercase;
    opacity: 0.82;
    margin-bottom: 10px;
  }
  .hero-title {
    font-family: "Noto Serif TC", "PMingLiU", Georgia, serif;
    font-size: clamp(32px, 5vw, 52px);
    font-weight: 700;
    letter-spacing: 0.14em;
    line-height: 1.2;
  }
  .hero-sub {
    margin-top: 10px;
    font-size: 15px;
    opacity: 0.9;
    letter-spacing: 0.06em;
  }
  .scroll-cue {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    letter-spacing: 0.18em;
    color: #ffffff;
    opacity: 0.9;
    padding-bottom: 4px;
    flex-shrink: 0;
  }
  .scroll-line {
    width: 1px;
    height: 44px;
    background: linear-gradient(to bottom, #ffffff, rgba(255, 255, 255, 0));
    animation: cuePulse 2.2s ease-in-out infinite;
  }
  @keyframes cuePulse {
    0%, 100% { transform: translateY(0); opacity: 0.55; }
    50% { transform: translateY(8px); opacity: 1; }
  }

  .site-header {
    position: sticky;
    top: 0;
    z-index: 40;
    background-color: rgba(255, 255, 255, 0.94);
    backdrop-filter: blur(10px);
    border-bottom: 1px solid #d8d5cc;
  }
  .header-inner {
    max-width: 960px;
    margin: 0 auto;
    padding: 20px 24px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
  }
  .brand-title {
    font-family: "Noto Serif TC", "PMingLiU", Georgia, serif;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: #152238;
  }
  .brand-sub {
    font-size: 12px;
    color: #666c72;
    letter-spacing: 0.08em;
    margin-top: 2px;
  }
  .site-nav {
    display: flex;
    flex-wrap: wrap;
    gap: 18px;
    font-size: 14px;
    color: #40474f;
  }
  .site-nav a:hover {
    color: #152238;
    text-decoration: underline;
    text-underline-offset: 6px;
  }

  .container {
    max-width: 960px;
    margin: 0 auto;
    padding: 40px 24px 96px;
  }

  /* 官方社群連結列：放大且一按鈕一排 */
  .social-panel {
    background: #ffffff;
    border: 1px solid #dfdcd3;
    padding: 24px;
    margin-bottom: 40px;
  }
  .social-label {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: #152238;
    margin-bottom: 14px;
  }
  .social-links {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .social-link {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    padding: 16px 22px;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: #152238;
    background: #f7f6f2;
    border: 1px solid #cfcabe;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .social-link:hover {
    background: #152238;
    color: #ffffff;
    border-color: #152238;
  }
  .social-arrow {
    font-size: 15px;
    opacity: 0.8;
  }

  /* 創作者自介專屬欄位（單欄舒適排版） */
  .bio-section {
    margin-bottom: 56px;
  }
  .bio-card {
    background: #ffffff;
    border: 1px solid #dfdcd3;
    padding: 28px 30px;
  }
  .bio-lead {
    font-size: 16px;
    line-height: 1.95;
    color: #1f2428;
    padding-bottom: 20px;
    margin-bottom: 22px;
    border-bottom: 1px solid #ebe8e0;
  }
  .bio-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 16px;
  }
  .bio-block {
    background: #faf9f6;
    border: 1px solid #e5e2d9;
    padding: 20px;
    border-radius: 2px;
  }
  .bio-block h3 {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 17px;
    color: #152238;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid #dedad0;
  }
  .bio-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 15px;
    line-height: 1.85;
    color: #2b3035;
  }
  .bio-list li {
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .bio-list strong {
    color: #152238;
  }

  .section-head {
    border-bottom: 2px solid #152238;
    padding-bottom: 10px;
    margin-bottom: 24px;
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  .section-head h2 {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 20px;
    font-weight: 700;
    color: #152238;
    letter-spacing: 0.06em;
  }
  .section-head span {
    font-size: 13px;
    color: #6e747a;
  }

  .news-list {
    list-style: none;
    background: #ffffff;
    border: 1px solid #dfdcd3;
    margin-bottom: 20px;
  }
  .news-item {
    border-bottom: 1px solid #ebe8e0;
  }
  .news-item:last-child {
    border-bottom: none;
  }
  .news-link {
    display: grid;
    grid-template-columns: 110px 76px 1fr;
    gap: 16px;
    align-items: center;
    padding: 20px 24px;
    transition: background-color 0.2s ease, transform 0.2s ease;
  }
  .news-link:hover {
    background-color: #faf9f6;
  }
  .news-date {
    font-size: 13px;
    color: #6e747a;
    font-variant-numeric: tabular-nums;
  }
  .news-tag {
    display: inline-block;
    text-align: center;
    font-size: 12px;
    padding: 2px 8px;
    border: 1px solid #152238;
    color: #152238;
    background-color: #f4f6f9;
  }
  .news-title {
    font-size: 16px;
    font-weight: 500;
    color: #1f2428;
  }
  .news-link:hover .news-title {
    color: #152238;
    text-decoration: underline;
    text-underline-offset: 4px;
  }

  .pagination {
    display: flex;
    justify-content: center;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 56px;
  }
  .page-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 38px;
    height: 38px;
    padding: 0 12px;
    font-size: 14px;
    background: #ffffff;
    border: 1px solid #cfcabe;
    color: #152238;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .page-btn:hover {
    background: #eef1f6;
  }
  .page-btn.active {
    background: #152238;
    color: #ffffff;
    border-color: #152238;
    font-weight: 700;
  }
  .page-btn.disabled {
    opacity: 0.4;
    pointer-events: none;
  }

  .video-frame {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    background: #000000;
    margin: 12px 0 24px;
    border: 1px solid #dfdcd3;
    overflow: hidden;
  }
  .video-frame.is-short {
    max-width: 360px;
    aspect-ratio: 9 / 16;
    margin: 12px auto 12px;
  }
  .video-frame iframe,
  .video-frame video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
  }

  .content-link {
    color: #1c4e80;
    text-decoration: underline;
    text-underline-offset: 3px;
    word-break: break-all;
  }
  .content-link:hover {
    color: #0d2b49;
  }

  .fanclub-section {
    margin-top: 12px;
    margin-bottom: 56px;
  }
  .fanclub-stack {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .fanclub-card {
    background: #ffffff;
    border: 1px solid #dfdcd3;
    padding: 28px 32px;
  }
  .fanclub-card h3 {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 18px;
    color: #152238;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid #ece9e1;
    letter-spacing: 0.05em;
  }
  .fanclub-card p {
    font-size: 15px;
    line-height: 1.9;
    color: #2b3035;
    margin-bottom: 10px;
  }
  .fanclub-card p:last-child {
    margin-bottom: 0;
  }
  .fanclub-rules {
    margin: 10px 0 6px 20px;
    color: #2b3035;
    font-size: 15px;
    line-height: 1.85;
  }
  .fanclub-rules li {
    margin-bottom: 6px;
  }
  .inline-cta-link {
    display: inline-block;
    margin-top: 8px;
    font-size: 14px;
    font-weight: 600;
    color: #152238;
    border-bottom: 1px solid #152238;
    padding-bottom: 2px;
  }
  .inline-cta-link:hover {
    opacity: 0.72;
  }
  .apply-box {
    margin-top: 24px;
    background: #ffffff;
    border: 1px solid #152238;
    border-left: 5px solid #152238;
    padding: 24px 28px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 16px;
  }
  .apply-box-title {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 17px;
    font-weight: 700;
    color: #152238;
    margin-bottom: 4px;
  }
  .apply-box-desc {
    font-size: 14px;
    color: #4f565d;
  }
  .apply-btn {
    display: inline-block;
    background: #152238;
    color: #ffffff;
    padding: 12px 22px;
    font-size: 14px;
    letter-spacing: 0.05em;
    white-space: nowrap;
  }
  .apply-btn:hover {
    background: #243656;
  }

  .team-section {
    margin-top: 12px;
  }
  .table-wrap {
    background: #ffffff;
    border: 1px solid #dfdcd3;
    overflow-x: auto;
  }
  .team-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 15px;
  }
  .team-table th,
  .team-table td {
    padding: 14px 20px;
    text-align: left;
    border-bottom: 1px solid #ebe8e0;
  }
  .team-table th {
    background: #f4f6f9;
    color: #152238;
    font-weight: 700;
    border-bottom: 2px solid #152238;
    white-space: nowrap;
  }
  .team-table tr:last-child td {
    border-bottom: none;
  }
  .rank-badge {
    display: inline-block;
    padding: 3px 10px;
    font-size: 13px;
    font-weight: 600;
    border: 1px solid #152238;
    color: #152238;
    background: #f7f6f2;
    white-space: nowrap;
  }
  .rank-badge.rank-1 {
    background: #152238;
    color: #ffffff;
  }

  .reveal {
    opacity: 0;
    transform: translateY(24px);
    transition: opacity 0.7s cubic-bezier(0.22, 1, 0.36, 1), transform 0.7s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .reveal.is-visible {
    opacity: 1;
    transform: translateY(0);
  }

  .article-card {
    background: #ffffff;
    border: 1px solid #dfdcd3;
    padding: 40px 44px;
  }
  .back-link {
    display: inline-block;
    font-size: 14px;
    color: #555c63;
    margin-bottom: 24px;
  }
  .back-link:hover {
    color: #152238;
    text-decoration: underline;
  }
  .article-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    margin-bottom: 16px;
    font-size: 13px;
    color: #6e747a;
  }
  .views-pill {
    display: inline-block;
    padding: 2px 10px;
    border: 1px solid #d5d1c6;
    background: #f7f6f2;
    color: #152238;
    font-variant-numeric: tabular-nums;
  }
  .article-title {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 28px;
    line-height: 1.4;
    color: #152238;
    margin-bottom: 28px;
    padding-bottom: 20px;
    border-bottom: 1px solid #e5e2d9;
  }
  .article-image {
    width: 100%;
    max-height: 520px;
    object-fit: cover;
    display: block;
    margin-bottom: 28px;
    border: 1px solid #e5e2d9;
  }
  .article-content {
    font-size: 16px;
    line-height: 1.9;
    color: #2b3035;
    white-space: pre-wrap;
  }

  .site-footer {
    border-top: 1px solid #d8d5cc;
    background: #ffffff;
    color: #6e747a;
    font-size: 13px;
    text-align: center;
    padding: 22px 24px;
    line-height: 1.9;
  }
  .footer-views {
    margin-top: 6px;
    color: #152238;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .admin-fab {
    position: fixed;
    right: 24px;
    bottom: 24px;
    background-color: #152238;
    color: #ffffff;
    font-size: 13px;
    letter-spacing: 0.05em;
    padding: 10px 16px;
    border: 1px solid #152238;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
    z-index: 50;
  }
  .admin-fab:hover { background-color: #243656; }

  .modal-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(15, 20, 28, 0.45);
    align-items: center;
    justify-content: center;
    z-index: 100;
  }
  .modal-backdrop.open { display: flex; }
  .modal-box {
    background: #ffffff;
    border: 1px solid #d8d5cc;
    width: 100%;
    max-width: 360px;
    padding: 28px;
  }
  .modal-box h3 {
    font-family: "Noto Serif TC", Georgia, serif;
    font-size: 18px;
    color: #152238;
    margin-bottom: 16px;
  }
  .form-group { margin-bottom: 16px; }
  .form-group label {
    display: block;
    font-size: 13px;
    color: #40474f;
    margin-bottom: 6px;
  }
  .form-group input,
  .form-group textarea,
  .form-group select {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #c9c6bc;
    font-size: 14px;
    font-family: inherit;
    background: #fdfdfc;
    color: #1f2428;
  }
  .btn-primary {
    background: #152238;
    color: #ffffff;
    border: 1px solid #152238;
    padding: 9px 18px;
    font-size: 14px;
    cursor: pointer;
  }
  .btn-secondary {
    background: #ffffff;
    color: #40474f;
    border: 1px solid #c9c6bc;
    padding: 9px 18px;
    font-size: 14px;
    cursor: pointer;
  }
  .btn-danger {
    background: #ffffff;
    color: #8b2635;
    border: 1px solid #d9b8bc;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
  }
  .btn-danger:hover {
    background: #8b2635;
    color: #ffffff;
  }
  .error-msg {
    color: #8b2635;
    font-size: 13px;
    margin-bottom: 12px;
    min-height: 18px;
  }

  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    .scroll-line { animation: none; }
    .reveal, .reveal.is-visible { opacity: 1; transform: none; transition: none; }
    .hero-media { transform: none; transition: none; }
  }
  @media (max-width: 640px) {
    .hero-content { flex-direction: column; align-items: flex-start; padding-bottom: 44px; }
    .scroll-cue { flex-direction: row; }
    .scroll-line { width: 32px; height: 1px; }
    .header-inner { flex-direction: column; align-items: flex-start; }
    .social-panel { padding: 18px; }
    .social-link { padding: 18px; font-size: 17px; }
    .bio-card { padding: 22px 18px; }
    .news-link { grid-template-columns: 1fr; gap: 6px; padding: 16px; }
    .news-tag { width: fit-content; }
    .article-card { padding: 24px 20px; }
    .article-title { font-size: 22px; }
    .fanclub-card { padding: 22px 20px; }
    .apply-box { padding: 20px; }
    .team-table th, .team-table td { padding: 12px 14px; font-size: 14px; }
  }
`;

function renderCreatorBioSection() {
  return `
    <section class="bio-section" id="about" aria-label="醫生の與與自介">
      <div class="section-head reveal">
        <h2>醫生の與與 自介</h2>
        <span>創作者檔案與頻道特色</span>
      </div>

      <article class="bio-card reveal">
        <p class="bio-lead">
          「醫生の與與」是一位以人氣手遊《天天玩樂園》（Play Together）與《WePlay》為核心主軸的遊戲實況創作者，同時也是《天天玩樂園》官方認證的合作夥伴。從改版攻略、福利情報到輕鬆歡樂的直播互動，頻道致力於把每一份遊戲裡的樂趣與最新消息，用最清楚、最貼近玩家的方式分享給每一位觀眾。
        </p>

        <div class="bio-grid">
          <div class="bio-block">
            <h3>創作者基本資料</h3>
            <ul class="bio-list">
              <li>
                <strong>頻道與遊戲暱稱：</strong>醫生の與與。
              </li>
              <li>
                <strong>官方合作身分：</strong>《天天玩樂園》（Play Together）官方合作夥伴，長期配合官方活動釋出專屬兌換序號、抽獎名額以及各式粉絲互動企劃。
              </li>
              <li>
                <strong>主力遊玩作品：</strong>以《天天玩樂園》與《WePlay》為雙核心，持續深耕社群互動型手遊內容。
              </li>
            </ul>
          </div>

          <div class="bio-block">
            <h3>頻道內容特色</h3>
            <ul class="bio-list">
              <li>
                <strong>改版與攻略資訊：</strong>第一手拆解最新季節任務解法、隱藏名牌取得路徑，並帶來實戰釣魚技巧（如稀有冰魚）與各類釣竿實測心得。
              </li>
              <li>
                <strong>福利情報與開箱實況：</strong>即時整理免費禮包與優惠序號，同時拍攝賽季通行證、抽獎卡包與限量載具開箱，陪大家一起感受抽獎與收集的驚喜。
              </li>
              <li>
                <strong>粉絲社群經營：</strong>經營專屬 Discord 討論群與遊戲內唯一「家族」，不定期開台與觀眾同樂小遊戲、挖寶探險或發放好友福利，打造有溫度的玩家基地。
              </li>
            </ul>
          </div>
        </div>
      </article>
    </section>
  `;
}

function renderPagination(currentPage, totalPages) {
  if (totalPages <= 1) return '<div style="margin-bottom:56px;"></div>';

  const prevClass = currentPage <= 1 ? 'page-btn disabled' : 'page-btn';
  const nextClass = currentPage >= totalPages ? 'page-btn disabled' : 'page-btn';
  const prevHref = `/?page=${Math.max(1, currentPage - 1)}#news`;
  const nextHref = `/?page=${Math.min(totalPages, currentPage + 1)}#news`;

  let pagesHtml = '';
  for (let p = 1; p <= totalPages; p += 1) {
    pagesHtml += `<a class="page-btn ${p === currentPage ? 'active' : ''}" href="/?page=${p}#news">${p}</a>`;
  }

  return `
    <nav class="pagination reveal" aria-label="公告分頁">
      <a class="${prevClass}" href="${prevHref}" aria-label="上一頁">←</a>
      ${pagesHtml}
      <a class="${nextClass}" href="${nextHref}" aria-label="下一頁">→</a>
    </nav>
  `;
}

function renderFanclubSection() {
  return `
    <section class="fanclub-section" id="fanclub" aria-label="醫生粉絲團介紹">
      <div class="section-head reveal">
        <h2>醫生粉絲團介紹</h2>
        <span>社群架構與規範</span>
      </div>

      <div class="fanclub-stack">
        <article class="fanclub-card reveal">
          <h3>醫生家族</h3>
          <p>
            醫生家族為醫生唯一且具代表性的核心粉絲家族，旨在凝聚長期支持醫生的夥伴，共同維護溫暖、尊重且有秩序的交流環境。凡加入家族之成員，皆視為代表醫生社群形象的一份子，日常互動與活動參與皆須遵守家族明訂之相關規範。
          </p>
          <ul class="fanclub-rules">
            <li>尊重所有成員與來賓，嚴禁人身攻擊、惡意引戰、騷擾、歧視或散布未經證實之謠言。</li>
            <li>未經官方或醫生本人同意，不得冒用家族名義對外募款、私下交易或進行不當宣傳。</li>
            <li>參與家族聚會、派對或公開互動時，應配合現場引導與公告節奏，維持良好社群風氣。</li>
            <li>若發生爭議或違規情事，應以理性管道向管理團隊回報，由團隊依規處理，切勿在公開頻道煽動對立。</li>
          </ul>
        </article>

        <article class="fanclub-card reveal">
          <h3>醫生管理團隊</h3>
          <p>
            醫生管理團隊由團長統籌帶領，是連結醫生與粉絲社群的重要橋樑。團隊成員平時會協助醫生處理社群日常運作、公告整理與秩序維護，並在各類家庭派對或主題聚會中負責前置協調、名單與動線安排、活動控場以及突發狀況應對，讓每一場聚會都能順利且安心地進行。
          </p>
          <p>
            除了活動現場的協助之外，管理團隊也會定期檢視社群規範執行情形、蒐集成員回饋並向醫生回報，確保家族制度能隨著社群成長持續調整，避免偏私或越權行為，讓每位成員都能在公平透明的環境中交流。
          </p>
        </article>

        <article class="fanclub-card reveal">
          <h3>家族宣傳影片</h3>
          <p>點擊下方播放器即可直接觀看醫生家族宣傳影片。</p>
          ${renderVideoEmbed('https://www.youtube.com/shorts/fF61Jg_n580', '醫生家族宣傳影片')}
        </article>

        <article class="fanclub-card reveal">
          <h3>粉絲討論群</h3>
          <p>
            粉絲討論群是大家平時聊天、分享日常、交流心得與追蹤最新動態的主要基地；無論是剛認識醫生的觀眾，還是陪伴許久的成員，都能在這裡找到同好。
          </p>
          <a class="inline-cta-link" href="https://discord.gg/k4r9XaX925" target="_blank" rel="noopener noreferrer">
            前往 Discord 粉絲討論群（https://discord.gg/k4r9XaX925）
          </a>
        </article>
      </div>

      <div class="apply-box reveal">
        <div>
          <div class="apply-box-title">有興趣加入醫生家族嗎？</div>
          <div class="apply-box-desc">歡迎填寫加入申請表單，管理團隊將依序審核並與你聯繫。</div>
        </div>
        <a class="apply-btn" href="https://docs.google.com/forms/d/e/1FAIpQLSd2mjkWD0FTsRCPPFSK3obEWJEG-yMSvWZqeegH_UpzBrk_Uw/viewform?usp=sharing&ouid=100011326462430447109" target="_blank" rel="noopener noreferrer">
          填寫加入表單
        </a>
      </div>
    </section>
  `;
}

function renderTeamSection(team) {
  const rowsHtml = team.length
    ? team
        .map(
          (member, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td><span class="rank-badge ${member.role === '主管' ? 'rank-1' : ''}">${escapeHtml(member.role)}</span></td>
          <td>${escapeHtml(member.name)}</td>
        </tr>`
        )
        .join('')
    : `<tr><td colspan="3" style="color:#6e747a;">目前尚未登錄管理團隊成員。</td></tr>`;

  return `
    <section class="team-section" id="team" aria-label="管理團隊名單">
      <div class="section-head reveal">
        <h2>管理團隊名單</h2>
        <span>依照階級排序</span>
      </div>
      <div class="table-wrap reveal">
        <table class="team-table">
          <thead>
            <tr>
              <th style="width:72px;">序號</th>
              <th style="width:150px;">階級</th>
              <th>成員名稱</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderLayout(title, bodyHtml, isLoggedIn, heroUrl = '', totalViews = null) {
  const heroHtml = heroUrl
    ? `<section class="hero-stage" aria-label="首頁視覺">
         <img class="hero-media" id="heroMedia" src="${escapeHtml(heroUrl)}" alt="醫生の與與官方網站">
         <div class="hero-scrim"></div>
         <div class="hero-content">
           <div>
             <div class="hero-kicker">OFFICIAL GAZETTE</div>
             <h1 class="hero-title">醫生の與與</h1>
             <p class="hero-sub">最新消息與官方公告</p>
           </div>
           <a class="scroll-cue" href="#contentStart">
             <span>SCROLL</span>
             <span class="scroll-line"></span>
           </a>
         </div>
       </section>`
    : '';

  const footerViewsHtml =
    typeof totalViews === 'number'
      ? `<div class="footer-views">本網站累積瀏覽次數：${totalViews.toLocaleString('en-US')} 次</div>`
      : '';

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>${baseStyles}</style>
</head>
<body>
  ${heroHtml}
  <header class="site-header" id="contentStart">
    <div class="header-inner">
      <div>
        <a href="/" class="brand-title">醫生の與與</a>
        <div class="brand-sub">最新消息與官方公告</div>
      </div>
      <nav class="site-nav">
        <a href="/#about">創作者自介</a>
        <a href="/#news">最新公告</a>
        <a href="/#fanclub">粉絲團介紹</a>
        <a href="/#team">管理團隊</a>
        ${isLoggedIn ? '<a href="/admin">管理後台</a>' : ''}
      </nav>
    </div>
  </header>

  <main class="container">
    ${bodyHtml}
  </main>

  <footer class="site-footer">
    <div>醫生の與與 ｜ 官方資訊公告平台</div>
    ${footerViewsHtml}
  </footer>

  <script>
    (function () {
      const hero = document.getElementById('heroMedia');
      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (hero && !prefersReduced) {
        let ticking = false;
        window.addEventListener('scroll', () => {
          if (ticking) return;
          ticking = true;
          requestAnimationFrame(() => {
            const y = Math.min(window.scrollY * 0.22, 140);
            const scale = 1.04 + Math.min(window.scrollY * 0.00025, 0.08);
            hero.style.setProperty('--hero-y', y + 'px');
            hero.style.setProperty('--hero-scale', scale.toFixed(4));
            ticking = false;
          });
        }, { passive: true });
      }

      const targets = document.querySelectorAll('.reveal');
      if ('IntersectionObserver' in window && !prefersReduced) {
        const io = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-visible');
              io.unobserve(entry.target);
            }
          });
        }, { threshold: 0.12 });
        targets.forEach((el, idx) => {
          el.style.transitionDelay = Math.min(idx * 60, 240) + 'ms';
          io.observe(el);
        });
      } else {
        targets.forEach((el) => el.classList.add('is-visible'));
      }
    })();
  </script>

  ${
    isLoggedIn
      ? `<a href="/admin" class="admin-fab">管理員後台</a>`
      : `<button class="admin-fab" id="openLoginBtn" type="button">管理員登入</button>
         <div class="modal-backdrop" id="loginModal">
           <div class="modal-box">
             <h3>管理員身分驗證</h3>
             <form id="loginForm">
               <div class="form-group">
                 <label for="adminPwd">管理密碼</label>
                 <input type="password" id="adminPwd" name="password" placeholder="請輸入管理員密碼" required>
               </div>
               <div class="error-msg" id="loginError"></div>
               <div style="display:flex; gap:10px; justify-content:flex-end;">
                 <button type="button" class="btn-secondary" id="closeLoginBtn">取消</button>
                 <button type="submit" class="btn-primary">登入</button>
               </div>
             </form>
           </div>
         </div>
         <script>
           const modal = document.getElementById('loginModal');
           const openBtn = document.getElementById('openLoginBtn');
           const closeBtn = document.getElementById('closeLoginBtn');
           const form = document.getElementById('loginForm');
           const err = document.getElementById('loginError');

           openBtn.addEventListener('click', () => {
             modal.classList.add('open');
             document.getElementById('adminPwd').focus();
           });
           closeBtn.addEventListener('click', () => {
             modal.classList.remove('open');
             err.textContent = '';
           });
           modal.addEventListener('click', (e) => {
             if (e.target === modal) modal.classList.remove('open');
           });
           form.addEventListener('submit', async (e) => {
             e.preventDefault();
             err.textContent = '';
             const password = document.getElementById('adminPwd').value;
             const res = await fetch('/api/login', {
               method: 'POST',
               headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({ password })
             });
             if (res.ok) {
               window.location.href = '/admin';
             } else {
               const data = await res.json().catch(() => ({}));
               err.textContent = data.error || '密碼錯誤，請再試一次';
             }
           });
         </script>`
  }
</body>
</html>`;
}

app.get('/', async (req, res) => {
  const statsPromise = shouldCountView(req, res, 'v_site', 600)
    ? recordSiteView()
    : ensureStatsLoaded();
  const [news, team, stats] = await Promise.all([loadNews(), loadTeam(), statsPromise]);

  const totalPages = Math.max(1, Math.ceil(news.length / NEWS_PER_PAGE));
  const rawPage = parseInt(req.query.page, 10);
  const currentPage = Number.isFinite(rawPage)
    ? Math.min(Math.max(1, rawPage), totalPages)
    : 1;
  const startIdx = (currentPage - 1) * NEWS_PER_PAGE;
  const pageItems = news.slice(startIdx, startIdx + NEWS_PER_PAGE);

  const listHtml = pageItems.length
    ? `<ul class="news-list">
        ${pageItems
          .map(
            (item) => `
          <li class="news-item reveal">
            <a class="news-link" href="/news/${escapeHtml(item.id)}">
              <span class="news-date">${escapeHtml(item.date)}</span>
              <span class="news-tag">${escapeHtml(item.category || '公告')}</span>
              <span class="news-title">${escapeHtml(item.title)}</span>
            </a>
          </li>`
          )
          .join('')}
      </ul>`
    : `<div class="article-card reveal" style="color:#6e747a; margin-bottom:20px;">目前尚無公告。</div>`;

  const socialBarHtml = `
    <div class="social-panel reveal" aria-label="官方社群連結">
      <div class="social-label">官方頻道</div>
      <div class="social-links">
        <a class="social-link" href="https://www.youtube.com/@Doctor.Chen520" target="_blank" rel="noopener noreferrer">
          <span>YouTube（YT）</span>
          <span class="social-arrow">-></span>
        </a>
        <a class="social-link" href="https://www.tiktok.com/@lovedr520" target="_blank" rel="noopener noreferrer">
          <span>TikTok（TK）</span>
          <span class="social-arrow">-></span>
        </a>
        <a class="social-link" href="https://www.instagram.com/doctor_chen520/" target="_blank" rel="noopener noreferrer">
          <span>Instagram（IG）</span>
          <span class="social-arrow">-></span>
        </a>
      </div>
    </div>
  `;

  const body = `
    ${socialBarHtml}
    ${renderCreatorBioSection()}
    <div id="news">
      <div class="section-head reveal">
        <h2>最新公告</h2>
        <span>共 ${news.length} 則（第 ${currentPage} / ${totalPages} 頁）</span>
      </div>
      ${listHtml}
      ${renderPagination(currentPage, totalPages)}
    </div>
    ${renderFanclubSection()}
    ${renderTeamSection(team)}
  `;
  res
    .type('html')
    .send(renderLayout('醫生の與與', body, isAdmin(req), findHeroImage(), stats.totalViews));
});

app.get('/news/:id', async (req, res) => {
  const news = await loadNews();
  const item = news.find((n) => n.id === req.params.id);
  if (!item) {
    const stats = await ensureStatsLoaded();
    return res
      .status(404)
      .type('html')
      .send(
        renderLayout(
          '找不到公告 - 醫生の與與',
          `<a class="back-link" href="/">返回公告列表</a>
           <div class="article-card"><p>找不到這則公告。</p></div>`,
          isAdmin(req),
          '',
          stats.totalViews
        )
      );
  }

  let totalViews;
  let articleViews;
  if (shouldCountView(req, res, `v_news_${item.id}`, 600)) {
    const updated = await recordNewsView(item.id);
    totalViews = updated.totalViews;
    articleViews = updated.articleViews;
  } else {
    const stats = await ensureStatsLoaded();
    totalViews = stats.totalViews;
    articleViews = Number(stats.newsViews[item.id] || 0);
  }

  const imgHtml = item.image
    ? `<img class="article-image" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}">`
    : '';
  const videoHtml = renderVideoEmbed(item.video, item.title);

  const body = `
    <a class="back-link" href="/">返回公告列表</a>
    <article class="article-card reveal">
      <div class="article-meta">
        <span class="news-tag">${escapeHtml(item.category || '公告')}</span>
        <span>發布日期：${escapeHtml(item.date)}</span>
        <span class="views-pill">瀏覽次數：${articleViews.toLocaleString('en-US')} 次</span>
      </div>
      <h1 class="article-title">${escapeHtml(item.title)}</h1>
      ${imgHtml}
      ${videoHtml}
      <div class="article-content">${linkifyAndEscape(item.content)}</div>
    </article>
  `;
  res
    .type('html')
    .send(renderLayout(`${item.title} - 醫生の與與`, body, isAdmin(req), '', totalViews));
});

app.get('/admin', async (req, res) => {
  if (!isAdmin(req)) {
    return res.redirect('/');
  }
  const [news, team, stats] = await Promise.all([loadNews(), loadTeam(), ensureStatsLoaded()]);
  const today = new Date().toISOString().slice(0, 10);

  const tableRows = news
    .map((item) => {
      const views = Number(stats.newsViews[item.id] || 0);
      return `
      <li class="news-item" style="display:flex; justify-content:space-between; align-items:center; padding:14px 20px; gap:12px;">
        <div>
          <span class="news-date" style="margin-right:10px;">${escapeHtml(item.date)}</span>
          <a href="/news/${escapeHtml(item.id)}" class="news-title" style="font-size:15px;">${escapeHtml(item.title)}</a>
          <span class="views-pill" style="margin-left:10px; font-size:12px;">${views.toLocaleString('en-US')} 次</span>
        </div>
        <button type="button" class="btn-danger" onclick="deleteNews('${escapeHtml(item.id)}')">刪除</button>
      </li>`;
    })
    .join('');

  const teamRows = team
    .map(
      (member, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td><span class="rank-badge ${member.role === '主管' ? 'rank-1' : ''}">${escapeHtml(member.role)}</span></td>
        <td>${escapeHtml(member.name)}</td>
        <td style="text-align:right;">
          <button type="button" class="btn-danger" onclick="deleteTeamMember('${escapeHtml(member.id)}')">移除</button>
        </td>
      </tr>`
    )
    .join('');

  const body = `
    <div class="section-head">
      <h2>管理員後台｜發布新公告</h2>
      <button type="button" class="btn-secondary" id="logoutBtn" style="padding:5px 12px; font-size:13px;">登出</button>
    </div>

    <div class="article-card" style="padding:32px; margin-bottom:44px;">
      <form id="publishForm">
        <div style="display:grid; grid-template-columns:140px 160px; gap:16px; margin-bottom:16px;">
          <div class="form-group" style="margin-bottom:0;">
            <label for="category">分類</label>
            <select id="category">
              <option value="公告">公告</option>
              <option value="新聞">新聞</option>
              <option value="活動">活動</option>
            </select>
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label for="date">日期</label>
            <input type="date" id="date" value="${today}" required>
          </div>
        </div>

        <div class="form-group">
          <label for="title">公告大標</label>
          <input type="text" id="title" placeholder="輸入標題" required>
        </div>

        <div class="form-group">
          <label for="imageUrl">照片網址（選填）</label>
          <input type="url" id="imageUrl" placeholder="https://...">
        </div>

        <div class="form-group">
          <label for="imageFile">或直接從電腦選擇照片（選填，將覆蓋上方網址）</label>
          <input type="file" id="imageFile" accept="image/*">
        </div>

        <div class="form-group">
          <label for="videoUrl">影片網址（選填，支援 YouTube / Shorts / mp4 直連）</label>
          <input type="url" id="videoUrl" placeholder="https://www.youtube.com/watch?v=... 或 https://youtu.be/...">
        </div>

        <div class="form-group">
          <label for="content">內文（直接貼上網址會自動變成可點擊連結）</label>
          <textarea id="content" rows="8" placeholder="輸入新聞內文..." required></textarea>
        </div>

        <div class="error-msg" id="publishMsg"></div>
        <button type="submit" class="btn-primary">確認儲存並發布</button>
      </form>
    </div>

    <div class="section-head">
      <h2>已發布公告列表</h2>
      <span>共 ${news.length} 則</span>
    </div>
    <ul class="news-list" style="margin-bottom:44px;">
      ${tableRows || '<li style="padding:20px; color:#6e747a;">尚無公告</li>'}
    </ul>

    <div class="section-head">
      <h2>管理團隊設定（依照階級排序）</h2>
      <span>共 ${team.length} 人</span>
    </div>
    <div class="article-card" style="padding:28px; margin-bottom:24px;">
      <form id="teamForm" style="display:grid; grid-template-columns:180px 1fr auto; gap:14px; align-items:end;">
        <div class="form-group" style="margin-bottom:0;">
          <label for="teamRole">階級</label>
          <select id="teamRole" required>
            <option value="主管">主管</option>
            <option value="值班主管">值班主管</option>
            <option value="管理員">管理員</option>
            <option value="小幫手">小幫手</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label for="teamName">成員名稱</label>
          <input type="text" id="teamName" placeholder="輸入成員名字" required>
        </div>
        <button type="submit" class="btn-primary">新增成員</button>
      </form>
      <div class="error-msg" id="teamMsg" style="margin-top:12px; margin-bottom:0;"></div>
    </div>

    <div class="table-wrap">
      <table class="team-table">
        <thead>
          <tr>
            <th style="width:72px;">序號</th>
            <th style="width:150px;">階級</th>
            <th>成員名稱</th>
            <th style="width:100px; text-align:right;">操作</th>
          </tr>
        </thead>
        <tbody>
          ${teamRows || '<tr><td colspan="4" style="color:#6e747a;">尚無管理團隊成員</td></tr>'}
        </tbody>
      </table>
    </div>

    <script>
      document.getElementById('logoutBtn').addEventListener('click', async () => {
        await fetch('/api/logout', { method: 'POST' });
        window.location.href = '/';
      });

      document.getElementById('publishForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('publishMsg');
        msg.style.color = '#152238';
        msg.textContent = '儲存中...';

        let image = document.getElementById('imageUrl').value.trim();
        const fileInput = document.getElementById('imageFile');
        if (fileInput.files && fileInput.files[0]) {
          image = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(fileInput.files[0]);
          });
        }

        const payload = {
          category: document.getElementById('category').value,
          date: document.getElementById('date').value,
          title: document.getElementById('title').value.trim(),
          image,
          video: document.getElementById('videoUrl').value.trim(),
          content: document.getElementById('content').value
        };

        const res = await fetch('/api/news', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (res.ok) {
          window.location.reload();
        } else {
          const data = await res.json().catch(() => ({}));
          msg.style.color = '#8b2635';
          msg.textContent = data.error || '發布失敗';
        }
      });

      async function deleteNews(id) {
        if (!confirm('確定要刪除這則公告嗎？')) return;
        const res = await fetch('/api/news/' + encodeURIComponent(id), { method: 'DELETE' });
        if (res.ok) window.location.reload();
      }

      document.getElementById('teamForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('teamMsg');
        msg.style.color = '#152238';
        msg.textContent = '儲存中...';

        const payload = {
          role: document.getElementById('teamRole').value,
          name: document.getElementById('teamName').value.trim()
        };

        const res = await fetch('/api/team', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (res.ok) {
          window.location.reload();
        } else {
          const data = await res.json().catch(() => ({}));
          msg.style.color = '#8b2635';
          msg.textContent = data.error || '新增失敗';
        }
      });

      async function deleteTeamMember(id) {
        if (!confirm('確定要移除這位管理團隊成員嗎？')) return;
        const res = await fetch('/api/team/' + encodeURIComponent(id), { method: 'DELETE' });
        if (res.ok) window.location.reload();
      }
    </script>
  `;
  res.type('html').send(renderLayout('管理後台 - 醫生の與與', body, true, '', stats.totalViews));
});

app.post('/api/login', (req, res) => {
  const { password } = req.body || {};
  if (password === ADMIN_PASSWORD) {
    const token = makeSessionToken();
    appendCookie(
      res,
      `admin_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`
    );
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: '密碼錯誤' });
});

app.post('/api/logout', (req, res) => {
  appendCookie(res, 'admin_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.post('/api/news', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  const { title, content, image, video, category, date } = req.body || {};
  if (!title || !content) {
    return res.status(400).json({ error: '標題與內文不能為空' });
  }

  try {
    const list = await loadNews();
    const item = {
      id: Date.now().toString(),
      category: category || '公告',
      date: date || new Date().toISOString().slice(0, 10),
      title,
      image: image || '',
      video: video || '',
      content
    };
    list.unshift(item);
    await saveNews(list, `Add news: ${title}`);
    res.json({ ok: true, item });
  } catch (err) {
    console.error('[POST /api/news]', err.message);
    res.status(500).json({ error: `儲存至 GitHub 失敗：${err.message}` });
  }
});

app.delete('/api/news/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  try {
    const list = (await loadNews()).filter((n) => n.id !== req.params.id);
    await saveNews(list, `Delete news: ${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/news]', err.message);
    res.status(500).json({ error: `更新 GitHub 失敗：${err.message}` });
  }
});

app.post('/api/team', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  const { role, name } = req.body || {};
  const cleanName = String(name || '').trim();
  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: '無效的階級選項' });
  }
  if (!cleanName) {
    return res.status(400).json({ error: '成員名稱不能為空' });
  }

  try {
    const list = await loadTeam();
    const member = {
      id: `t-${Date.now()}`,
      role,
      name: cleanName
    };
    list.push(member);
    const sorted = await saveTeam(list, `Add team member: ${role} - ${cleanName}`);
    res.json({ ok: true, member, team: sorted });
  } catch (err) {
    console.error('[POST /api/team]', err.message);
    res.status(500).json({ error: `儲存管理團隊失敗：${err.message}` });
  }
});

app.delete('/api/team/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  try {
    const list = (await loadTeam()).filter((m) => m.id !== req.params.id);
    const sorted = await saveTeam(list, `Delete team member: ${req.params.id}`);
    res.json({ ok: true, team: sorted });
  } catch (err) {
    console.error('[DELETE /api/team]', err.message);
    res.status(500).json({ error: `更新管理團隊失敗：${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`Listening on ${PORT}`);
});
