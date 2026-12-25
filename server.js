const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'doctortest';
const DATA_FILE = path.join(__dirname, 'news.json');

// 允許接收較大的 JSON（讓管理員可以直接從電腦上傳轉成 Base64 的照片）
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(__dirname));

// 簡易登入 Session（存在記憶體）
const sessions = new Set();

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

function isAdmin(req) {
  const cookies = parseCookies(req);
  return cookies.admin_session && sessions.has(cookies.admin_session);
}

// 讀取與儲存新聞（使用輕量 JSON 檔案）
function loadNews() {
  if (!fs.existsSync(DATA_FILE)) {
    const seed = [
      {
        id: '1',
        category: '公告',
        title: '醫生の與與官方公告平台正式啟用',
        date: '2026-12-25',
        image: '',
        content: '歡迎來到「醫生の與與」。\n\n本站提供最新時事動態、活動紀錄與重要公告，點擊任一標題即可閱讀完整內容與相關照片。'
      }
    ];
    fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2), 'utf8');
    return seed;
  }
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveNews(list) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 共用樣式：克制、官方社論風（淺色、細線、無 emoji）
const baseStyles = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif;
    background-color: #f7f6f2;
    color: #1f2428;
    line-height: 1.75;
    -webkit-font-smoothing: antialiased;
  }
  a { color: inherit; text-decoration: none; }

  /* 頂部標頭 */
  .site-header {
    background-color: #ffffff;
    border-bottom: 1px solid #d8d5cc;
  }
  .header-inner {
    max-width: 960px;
    margin: 0 auto;
    padding: 28px 24px 20px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
  }
  .brand-title {
    font-family: "Noto Serif TC", "PMingLiU", Georgia, serif;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: #152238;
  }
  .brand-sub {
    font-size: 13px;
    color: #666c72;
    letter-spacing: 0.08em;
    margin-top: 4px;
  }
  .site-nav {
    display: flex;
    gap: 20px;
    font-size: 14px;
    color: #40474f;
  }
  .site-nav a:hover {
    color: #152238;
    text-decoration: underline;
    text-underline-offset: 6px;
  }

  /* 主內容區 */
  .container {
    max-width: 960px;
    margin: 0 auto;
    padding: 40px 24px 80px;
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

  /* 新聞列表（官方公報風格） */
  .news-list {
    list-style: none;
    background: #ffffff;
    border: 1px solid #dfdcd3;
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
    transition: background-color 0.15s ease;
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

  /* 內頁文章 */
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
    align-items: center;
    gap: 14px;
    margin-bottom: 16px;
    font-size: 13px;
    color: #6e747a;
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

  /* 頁尾 */
  .site-footer {
    border-top: 1px solid #d8d5cc;
    background: #ffffff;
    color: #6e747a;
    font-size: 13px;
    text-align: center;
    padding: 20px 24px;
  }

  /* 右下角管理員按鈕 */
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
  }
  .admin-fab:hover {
    background-color: #243656;
  }

  /* 登入彈窗 */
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
  .form-group input:focus,
  .form-group textarea:focus,
  .form-group select:focus {
    outline: none;
    border-color: #152238;
  }
  .btn-primary {
    background: #152238;
    color: #ffffff;
    border: 1px solid #152238;
    padding: 9px 18px;
    font-size: 14px;
    cursor: pointer;
  }
  .btn-primary:hover { background: #243656; }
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
    padding: 4px 10px;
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

  /* 手機版調整 */
  @media (max-width: 640px) {
    .header-inner { flex-direction: column; align-items: flex-start; }
    .news-link { grid-template-columns: 1fr; gap: 6px; padding: 16px; }
    .news-tag { width: fit-content; }
    .article-card { padding: 24px 20px; }
    .article-title { font-size: 22px; }
  }
`;

function renderLayout(title, bodyHtml, isLoggedIn) {
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>${baseStyles}</style>
</head>
<body>
  <header class="site-header">
    <div class="header-inner">
      <div>
        <a href="/" class="brand-title">醫生の與與</a>
        <div class="brand-sub">最新消息與官方公告</div>
      </div>
      <nav class="site-nav">
        <a href="/">公告列表</a>
        ${isLoggedIn ? '<a href="/admin">管理後台</a>' : ''}
      </nav>
    </div>
  </header>

  <main class="container">
    ${bodyHtml}
  </main>

  <footer class="site-footer">
    醫生の與與 ｜ 官方資訊公告平台
  </footer>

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

// 首頁：公告列表
app.get('/', (req, res) => {
  const news = loadNews();
  const listHtml = news.length
    ? `<ul class="news-list">
        ${news
          .map(
            (item) => `
          <li class="news-item">
            <a class="news-link" href="/news/${escapeHtml(item.id)}">
              <span class="news-date">${escapeHtml(item.date)}</span>
              <span class="news-tag">${escapeHtml(item.category || '公告')}</span>
              <span class="news-title">${escapeHtml(item.title)}</span>
            </a>
          </li>`
          )
          .join('')}
      </ul>`
    : `<div class="article-card" style="color:#6e747a;">目前尚無公告。</div>`;

  const body = `
  <div style="margin-bottom:28px; border:1px solid #d8d5cc; background:#ffffff;">
    <img src="/banner.png" alt="醫生の與與官方網站" style="width:100%; max-height:260px; object-fit:cover; display:block;">
  </div>
  <div class="section-head">
    <h2>最新公告</h2>
    <span>共 ${news.length} 則</span>
  </div>
  ${listHtml}
`;
  res.type('html').send(renderLayout('醫生の與與', body, isAdmin(req)));
});

// 新聞內頁
app.get('/news/:id', (req, res) => {
  const news = loadNews();
  const item = news.find((n) => n.id === req.params.id);
  if (!item) {
    return res
      .status(404)
      .type('html')
      .send(
        renderLayout(
          '找不到公告 - 醫生の與與',
          `<a class="back-link" href="/">返回公告列表</a>
           <div class="article-card"><p>找不到這則公告。</p></div>`,
          isAdmin(req)
        )
      );
  }

  const imgHtml = item.image
    ? `<img class="article-image" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}">`
    : '';

  const body = `
    <a class="back-link" href="/">返回公告列表</a>
    <article class="article-card">
      <div class="article-meta">
        <span class="news-tag">${escapeHtml(item.category || '公告')}</span>
        <span>發布日期：${escapeHtml(item.date)}</span>
      </div>
      <h1 class="article-title">${escapeHtml(item.title)}</h1>
      ${imgHtml}
      <div class="article-content">${escapeHtml(item.content)}</div>
    </article>
  `;
  res.type('html').send(renderLayout(`${item.title} - 醫生の與與`, body, isAdmin(req)));
});

// 管理員後台
app.get('/admin', (req, res) => {
  if (!isAdmin(req)) {
    return res.redirect('/');
  }
  const news = loadNews();
  const today = new Date().toISOString().slice(0, 10);

  const tableRows = news
    .map(
      (item) => `
      <li class="news-item" style="display:flex; justify-content:space-between; align-items:center; padding:14px 20px; gap:12px;">
        <div>
          <span class="news-date" style="margin-right:10px;">${escapeHtml(item.date)}</span>
          <a href="/news/${escapeHtml(item.id)}" class="news-title" style="font-size:15px;">${escapeHtml(item.title)}</a>
        </div>
        <button type="button" class="btn-danger" onclick="deleteNews('${escapeHtml(item.id)}')">刪除</button>
      </li>`
    )
    .join('');

  const body = `
    <div class="section-head">
      <h2>管理員後台｜發布新公告</h2>
      <button type="button" class="btn-secondary" id="logoutBtn" style="padding:5px 12px; font-size:13px;">登出</button>
    </div>

    <div class="article-card" style="padding:32px; margin-bottom:36px;">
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
          <label for="content">內文</label>
          <textarea id="content" rows="8" placeholder="輸入新聞內文..." required></textarea>
        </div>

        <div class="error-msg" id="publishMsg"></div>
        <button type="submit" class="btn-primary">確認儲存並發布</button>
      </form>
    </div>

    <div class="section-head">
      <h2>已發布列表</h2>
      <span>共 ${news.length} 則</span>
    </div>
    <ul class="news-list">
      ${tableRows || '<li style="padding:20px; color:#6e747a;">尚無公告</li>'}
    </ul>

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
    </script>
  `;
  res.type('html').send(renderLayout('管理後台 - 醫生の與與', body, true));
});

// API：登入 / 登出
app.post('/api/login', (req, res) => {
  const { password } = req.body || {};
  if (password === ADMIN_PASSWORD) {
    const token = crypto.randomBytes(24).toString('hex');
    sessions.add(token);
    res.setHeader(
      'Set-Cookie',
      `admin_session=${token}; HttpOnly; Path=/; SameSite=Lax`
    );
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: '密碼錯誤' });
});

app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req);
  if (cookies.admin_session) sessions.delete(cookies.admin_session);
  res.setHeader('Set-Cookie', 'admin_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// API：新增 / 刪除新聞
app.post('/api/news', (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  const { title, content, image, category, date } = req.body || {};
  if (!title || !content) {
    return res.status(400).json({ error: '標題與內文不能為空' });
  }
  const list = loadNews();
  const item = {
    id: Date.now().toString(),
    category: category || '公告',
    date: date || new Date().toISOString().slice(0, 10),
    title,
    image: image || '',
    content
  };
  list.unshift(item);
  saveNews(list);
  res.json({ ok: true, item });
});

app.delete('/api/news/:id', (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: '未登入' });
  const list = loadNews().filter((n) => n.id !== req.params.id);
  saveNews(list);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Listening on ${PORT}`);
});
