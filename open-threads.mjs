import { JSDOM } from 'jsdom';
import fs from 'node:fs';

const BASE = 'https://sunsetboulevard.jcink.net';
const USER = process.env.JCINK_USER || '';
const PASS = process.env.JCINK_PASS || '';
const FALLBACK_COOKIE = process.env.JCINK_COOKIE || '';
const MAX_PAGES = 10;
const DELAY_MS = 350;
const SWOON_FORUM_ID = '38';
const DEBUG_FORUM_ID = '57';

const FORUM_NAMES = {
  '17': 'Instant Messaging',
  '28': 'Narrated Chats',
  '40': 'Belmont-Lawrence Global',
  '45': 'Sunset Blvd. Flagship Lot',
  '46': 'Burbank Satellite Lot',
  '10': 'Residential Areas',
  '11': 'Public Services & Emergency',
  '12': 'Educational Hubs',
  '13': 'Workplaces & Industries',
  '14': 'Commercial & Entertainment',
  '15': 'Nature & Outdoors',
  '16': 'Transportation',
  '18': 'Off the Map',
  '26': 'The Rest of California',
  '19': 'USA',
  '20': 'Outside USA',
  '21': 'Past Timeline',
  '22': 'Alternate Universe',
  '23': 'Restricted Board',
  '24': 'Restricted AU Board',
  '57': "BLG Founder's Day Gala"
};

const FORUMS = Object.keys(FORUM_NAMES);
const DOMParser = new JSDOM('').window.DOMParser;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const trim = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

async function login() {
  if (!USER || !PASS) return FALLBACK_COOKIE;
  const body = new URLSearchParams({
    UserName: USER,
    PassWord: PASS,
    CookieDate: '1',
    Privacy: '1'
  });
  const r = await fetch(BASE + '/index.php?act=Login&CODE=01', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'sf-directory-bot'
    },
    body: body.toString(),
    redirect: 'manual'
  });
  const setCookies = typeof r.headers.getSetCookie === 'function'
    ? r.headers.getSetCookie()
    : (r.headers.get('set-cookie') || '').split(/,(?=\s*[^;]+=)/);
  const jar = {};
  for (const raw of setCookies) {
    const pair = raw.split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) {
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (v && v !== 'deleted') jar[k] = v;
    }
  }
  const cookieStr = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
  if (!jar.member_id && !jar.pass_hash) {
    console.warn('Login tidak mengembalikan member_id/pass_hash, fallback ke JCINK_COOKIE.');
    return FALLBACK_COOKIE;
  }
  return cookieStr;
}

async function getPage(path, cookie) {
  const r = await fetch(BASE + path, {
    headers: {
      cookie,
      'user-agent': 'sf-directory-bot'
    }
  });
  if (!r.ok) throw new Error(path + ' -> HTTP ' + r.status);
  return r.text();
}

function extractTagAndTitle(anchor) {
  const clone = anchor.cloneNode(true);
  let detectedTag = '';
  let isClosed = false;

  clone.querySelectorAll('.tag').forEach(tg => {
    const txt = trim(tg.textContent).toLowerCase();
    if (txt === 'open1') detectedTag = 'open1';
    else if (txt === 'open' && !detectedTag) detectedTag = 'open';
    if (['closed', 'locked', 'private', 'invited'].includes(txt)) isClosed = true;
    tg.remove();
  });

  let title = trim(clone.textContent);
  const m = title.match(/\[(open1?)\]/i);
  if (m) {
    detectedTag = m[1].toLowerCase();
    title = trim(title.replace(/\[(open1?)\]/ig, ''));
  }
  if (/\[(closed|locked|private|invited)\]/i.test(title)) {
    isClosed = true;
  }
  return { tag: detectedTag, title, isClosed };
}

function parseTopicRows(doc, fid, seen, openStarters) {
  const found = [];
  let totalTopicsOnPage = 0;
  const rows = doc.querySelectorAll('.topic-row');

  rows.forEach(row => {
    if (row.querySelector('.topic-announce')) return;
    const anchor = row.querySelector('.topic-tit a[href*="showtopic="]');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    const m = href.match(/[?&](?:showtopic|t)=(\d+)/i);
    if (!m) return;
    const tid = m[1];
    if (seen[tid]) return;
    seen[tid] = 1;
    totalTopicsOnPage++;

    const { tag, title, isClosed } = extractTagAndTitle(anchor);

    const infoEl = row.querySelector('.topic-info');
    let starter = '';
    let lastPoster = '';
    let lastDate = '';
    if (infoEl) {
      const links = infoEl.querySelectorAll('a[href*="showuser="]');
      if (links.length >= 1) starter = trim(links[0].textContent);
      if (links.length >= 2) lastPoster = trim(links[links.length - 1].textContent);
      else lastPoster = starter;
      const infoLines = infoEl.textContent.split(/\n+/).map(trim).filter(Boolean);
      const dateLine = infoLines.find(l => /\b(today|yesterday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{4})\b/i.test(l));
      if (dateLine) lastDate = dateLine.replace(/^last post\s*:?\s*/i, '');
    }

    if (tag === 'open' && starter && openStarters) {
      const sk = starter.toLowerCase();
      if (!openStarters[sk]) openStarters[sk] = [];
      if (!openStarters[sk].includes(tid)) openStarters[sk].push(tid);
    }

    const statsEl = row.querySelector('.topic-stats');
    const repliesMatch = statsEl ? statsEl.textContent.match(/(\d[\d,]*)/) : null;
    const replies = repliesMatch ? parseInt(repliesMatch[1].replace(/,/g, ''), 10) : 0;

    const locked = !!row.querySelector('.tt-locked, .fa-lock, ion-icon[name*="lock"]');

    if (fid === DEBUG_FORUM_ID) {
      console.log('[' + fid + '] topik ' + tid, { tag, title, isClosed, locked, replies });
    }

    if (locked) return;
    if (!tag || isClosed || !title) return;

    const descEl = row.querySelector('.topic-tit div, .topic-desc, .desc');
    const desc = descEl ? trim(descEl.textContent).replace(/^[\s|·-]+/, '') : '';

    if (tag === 'open1' && replies > 0) return;

    found.push({
      tid,
      tag,
      title,
      desc,
      url: '/index.php?showtopic=' + tid,
      forumId: fid,
      forum: FORUM_NAMES[fid] || '',
      replies,
      starter,
      lastPoster,
      lastDate
    });
  });

  return { found, totalTopicsOnPage };
}

function isSwoonAnchor(anchor) {
  if (!anchor) return false;
  const clone = anchor.cloneNode(true);
  let matched = false;
  clone.querySelectorAll('.tag').forEach(tg => {
    if (trim(tg.textContent).toLowerCase() === 'swoon') matched = true;
    tg.remove();
  });
  if (matched) return true;
  return /\[swoon\]/i.test(trim(clone.textContent));
}

function parseSwoonTopics(doc, seenSwoon) {
  const topics = [];
  let totalTopicsOnPage = 0;
  const rows = doc.querySelectorAll('.topic-row');

  rows.forEach(row => {
    if (row.querySelector('.topic-announce')) return;
    const anchor = row.querySelector('.topic-tit a[href*="showtopic="]');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    const m = href.match(/[?&](?:showtopic|t)=(\d+)/i);
    if (!m) return;
    const tid = m[1];
    if (seenSwoon[tid]) return;
    seenSwoon[tid] = 1;
    totalTopicsOnPage++;

    if (!isSwoonAnchor(anchor)) return;

    const statsEl = row.querySelector('.topic-stats');
    const repliesMatch = statsEl ? statsEl.textContent.match(/(\d[\d,]*)/) : null;
    const replies = repliesMatch ? parseInt(repliesMatch[1].replace(/,/g, ''), 10) : 0;

    const infoEl = row.querySelector('.topic-info');
    let starter = '';
    if (infoEl) {
      const firstLink = infoEl.querySelector('a[href*="showuser="]');
      if (firstLink) starter = trim(firstLink.textContent);
    }

    topics.push({ tid, replies, starter });
  });

  return { topics, totalTopicsOnPage };
}

function parseWhoPosted(doc) {
  const names = [];
  const seenName = {};
  doc.querySelectorAll('table a[href*="showuser="]').forEach(a => {
    const name = trim(a.textContent);
    const key = name.toLowerCase();
    if (key && !seenName[key]) {
      seenName[key] = 1;
      names.push(key);
    }
  });
  return names;
}


const cookie = await login();
if (!cookie) {
  console.error('Tidak ada session cookie. Cek JCINK_USER/JCINK_PASS atau JCINK_COOKIE.');
  process.exit(1);
}

const openStarters = {};
const swoonParticipants = {};
const swoonTopicReplies = {};
if (fs.existsSync('docs/open-threads.json')) {
  try {
    const prev = JSON.parse(fs.readFileSync('docs/open-threads.json', 'utf-8'));
    if (prev && prev.openStarters && typeof prev.openStarters === 'object') {
      for (const [k, list] of Object.entries(prev.openStarters)) {
        const nk = trim(k).toLowerCase();
        if (!nk || !Array.isArray(list)) continue;
        openStarters[nk] = Array.from(new Set(list.map(String)));
      }
    }
    if (prev && prev.swoonParticipants && typeof prev.swoonParticipants === 'object') {
      for (const [k, list] of Object.entries(prev.swoonParticipants)) {
        const nk = trim(k).toLowerCase();
        if (!nk || !Array.isArray(list)) continue;
        swoonParticipants[nk] = Array.from(new Set(list.map(String)));
      }
    }
    if (prev && prev.swoonTopicReplies && typeof prev.swoonTopicReplies === 'object') {
      for (const [tid, cnt] of Object.entries(prev.swoonTopicReplies)) {
        if (typeof cnt === 'number') swoonTopicReplies[String(tid)] = cnt;
      }
    }
  } catch (e) {}
}

const threads = [];
const seen = {};
let failed = 0;

for (const fid of FORUMS) {
  for (let page = 0; page < MAX_PAGES; page++) {
    let html;
    try {
      html = await getPage('/index.php?showforum=' + fid + '&st=' + page * 15, cookie);
    } catch (e) {
      console.error('gagal board ' + fid + ':', e.message);
      failed++;
      break;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const { found, totalTopicsOnPage } = parseTopicRows(doc, fid, seen, openStarters);
    if (fid === DEBUG_FORUM_ID) {
      console.log('[' + fid + '] halaman ' + (page + 1) + ' | title: ' + doc.title +
        ' | rows: ' + doc.querySelectorAll('.topic-row').length +
        ' | topik: ' + totalTopicsOnPage + ' | lolos: ' + found.length);
    }
    threads.push(...found);
    if (totalTopicsOnPage < 15) break;
    await sleep(DELAY_MS);
  }
}


const seenSwoon = {};
const swoonTopics = [];
for (let page = 0; page < MAX_PAGES; page++) {
  let html;
  try {
    html = await getPage('/index.php?showforum=' + SWOON_FORUM_ID + '&st=' + page * 15, cookie);
  } catch (e) {
    console.error('gagal board SWOON ' + SWOON_FORUM_ID + ':', e.message);
    failed++;
    break;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const { topics, totalTopicsOnPage } = parseSwoonTopics(doc, seenSwoon);
  swoonTopics.push(...topics);
  if (totalTopicsOnPage < 15) break;
  await sleep(DELAY_MS);
}

let swoonWhoChecked = 0;
for (const tp of swoonTopics) {
  if (swoonTopicReplies[tp.tid] === tp.replies) continue;
  let html;
  try {
    html = await getPage('/index.php?act=Stats&CODE=who&t=' + tp.tid, cookie);
  } catch (e) {
    console.error('gagal who posted SWOON topic ' + tp.tid + ':', e.message);
    failed++;
    continue;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const posters = parseWhoPosted(doc);
  if (!posters.length && tp.starter) posters.push(tp.starter.toLowerCase());
  for (const pk of posters) {
    if (!swoonParticipants[pk]) swoonParticipants[pk] = [];
    if (!swoonParticipants[pk].includes(tp.tid)) swoonParticipants[pk].push(tp.tid);
  }
  swoonTopicReplies[tp.tid] = tp.replies;
  swoonWhoChecked++;
  await sleep(DELAY_MS);
}

threads.sort((a, b) => Number(b.tid) - Number(a.tid));

const LABELS = { open: 'Latest Open', open1: 'Latest Open for 1' };
threads.forEach(t => { t.label = LABELS[t.tag] || t.tag; });

fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync(
  'docs/open-threads.json',
  JSON.stringify({
    updatedAt: Date.now(),
    count: threads.length,
    threads,
    open: threads.filter(t => t.tag === 'open'),
    open1: threads.filter(t => t.tag === 'open1'),
    openStarters,
    swoonParticipants,
    swoonTopicReplies
  })
);

console.log('Selesai: ' + threads.length + ' open threads, ' + swoonTopics.length + ' SWOON chats (' + swoonWhoChecked + ' dicek), gagal: ' + failed);
