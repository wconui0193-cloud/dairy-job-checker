// Checks DMW approved job orders and WorkAbroad.ph for farm/dairy jobs in CZ, HU, SK, SI.
// Writes jobs-feed.js (read by the checklist page) and shows a Windows notification for new jobs.
const fs = require('fs'), path = require('path'), { execFile } = require('child_process');
const DIR = __dirname, SEEN = path.join(DIR, 'seen.json'), FEED = path.join(DIR, 'jobs-feed.js');
const PAGE = path.join(DIR, 'Europe dairy job document checklist.html');
const COUNTRIES = ['CZECH REPUBLIC', 'HUNGARY', 'SLOVAKIA', 'SLOVENIA'];
const DMW_WORDS = ['DAIRY', 'MILK', 'CATTLE', 'LIVESTOCK', 'ANIMAL', 'FARM', 'COW', 'CALV', 'HERD'];
// WorkAbroad country ids (from its search form). Keywords also match job descriptions.
const WA_COUNTRIES = { 'Czech Republic': 982, Hungary: 1019, Slovakia: 1107, Slovenia: 1108 };
const WA_WORDS = ['farm', 'dairy', 'milk', 'cattle', 'livestock', 'animal', 'agricultural'];
const UA = { 'User-Agent': 'Mozilla/5.0 (personal job alert)' };
const dec = s => s.replace(/&amp;/g, '&').replace(/&#39;|`/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const nice = c => c.charAt(0) + c.slice(1).toLowerCase().replace(/ republic/, ' Republic');

async function dmw() {
  const U = 'https://portal.dmw.gov.ph/Public/RecruitmentDirectory/Directory.aspx';
  const r = await fetch(U, { headers: UA });
  const Cookie = (r.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  let ctx = (await r.text()).match(/name="context" value="([^"]+)"/)[1];
  const post = async b => {
    const t = await (await fetch(U, { method: 'POST', headers: { ...UA, Cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ context: ctx, ...b }) })).text();
    ctx = (t.match(/name="context" value="([^"]+)"/) || [])[1] || ctx;
    return t;
  };
  const jobs = [];
  for (const country of COUNTRIES) for (const position of DMW_WORDS) {
    let t = await post({ position, country, sector: 'LB', action: 'searchJobs' });
    for (let page = 1; page <= 10; page++) {
      for (const m of t.matchAll(/cell-title">([^<]*)<[\s\S]*?<td>([^<]*)<\/td>[\s\S]*?value="detail" >([^<]*)</g))
        jobs.push({ src: 'DMW', title: dec(m[1]), country: nice(dec(m[2])), agency: dec(m[3]), url: U });
      if (!/name="page" value="\d+">Next/.test(t)) break;
      t = await post({ action: 'page', page: t.match(/name="page" value="(\d+)">Next/)[1] });
    }
  }
  // Same title+agency+country appears once per job order; keep one.
  const agencies = {};
  await post({ action: 'agencies' });
  for (const a of new Set(jobs.map(j => j.agency))) {
    const t = await post({ agencyQuery: a.split('(')[0].replace(/'/g, '`').replace(/[ ,.]+$/, ''), action: 'searchAgencies' });
    const row = t.slice(t.indexOf('<tbody>'), t.indexOf('</tbody>')).match(/<tr>([\s\S]*?)<\/tr>/);
    const cells = row ? [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => dec(c[1].replace(/<[^>]+>/g, ' '))) : [];
    agencies[a] = { license: cells.find(c => /^DMW-|^POEA-/.test(c)) || '', status: cells.find(c => /License|Delisted|Cancel|Suspend|Revok|Expired/i.test(c)) || 'Not found' };
    const id = row && row[1].match(/name="agencyId" value="(\d+)"><input type="hidden" name="row" value="(\d+)"/);
    if (id) {
      const d = await post({ agencyId: id[1], row: id[2], action: 'detail' });
      const s = dec(d.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' '));
      const f = (from, to) => ((s.match(new RegExp(from + ' (.*?) ' + to)) || [])[1] || '').trim();
      Object.assign(agencies[a], { address: f('Address', 'Representative'), phone: f('Contact number', 'Email address'), email: f('Email address', 'Services'), expires: f('License expiration date', 'Website'), web: (d.match(/href="(https?:[^"]+)"[^>]*>\s*Visit website/) || [])[1] || '' });
    }
  }
  return { jobs, agencies };
}

async function workabroad() {
  const jobs = {};
  for (const [country, id] of Object.entries(WA_COUNTRIES)) for (const k of WA_WORDS) {
    const h = await (await fetch(`https://www.workabroad.ph/search-jobs/k/${encodeURIComponent(k)}/c/${id}/b/landbased`, { headers: UA })).text();
    // A page with neither job cards nor "No results" means the site changed or blocked us; don't mistake it for "no jobs".
    if (!h.includes('job-result-card') && !/No results found/i.test(h)) throw new Error(`unexpected page for "${k}" in ${country} - site layout may have changed`);
    // Page 2+ needs a login, so a search with more than 10 results would hide some.
    const total = +(h.match(/out of <strong[^>]*>(\d+)/) || [])[1];
    if (total > 10) console.error(`WorkAbroad: ${total} results for "${k}" in ${country}, only 10 visible`);
    for (const c of h.split('<article').slice(1).filter(c => c.includes('job-result-card'))) {
      const id = (c.match(/data-id="(\d+)"/) || [])[1], title = dec((c.match(/View details for ([^"]*)"/) || [])[1] || '');
      const agency = dec((c.match(/job-result-card__agency">([^<]*)/) || [])[1] || '');
      if (id) jobs[id] = { src: 'WorkAbroad.ph', title, country, agency, url: `https://www.workabroad.ph/job/${id}` };
    }
  }
  return Object.values(jobs);
}

function notify(title, body) {
  const x = s => s.replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
  const xml = `<toast activationType="protocol" launch="${x('file:///' + PAGE.replace(/\\/g, '/').replace(/ /g, '%20') + '#jobs')}"><visual><binding template="ToastGeneric"><text>${x(title)}</text><text>${x(body)}</text></binding></visual></toast>`;
  const ps = `[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom,ContentType=WindowsRuntime]>$null;$d=New-Object Windows.Data.Xml.Dom.XmlDocument;$d.LoadXml($env:TOAST_XML);[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($d))`;
  if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-Command', ps], { env: { ...process.env, TOAST_XML: xml } }, e => e && console.error('notify failed:', e.message));
  // Phone alert through the ntfy app. The topic name works like a password, so it lives outside the code.
  const topic = process.env.NTFY_TOPIC || (fs.existsSync(path.join(DIR, 'ntfy-topic.txt')) && fs.readFileSync(path.join(DIR, 'ntfy-topic.txt'), 'utf8').trim());
  if (topic) fetch('https://ntfy.sh/' + topic, { method: 'POST', body: process.env.PAGE_URL ? body : body.replace(' Click to open your checklist.', ''), headers: { Title: title, Tags: 'cow', ...(process.env.PAGE_URL && { Click: process.env.PAGE_URL + '#jobs' }) } })
    .then(r => r.ok || console.error('phone alert failed:', r.status), e => console.error('phone alert failed:', e.message));
}

// European farm ads are not DMW job orders, so they stay apart from jobs and never send an alert.
// Each source runs once a day (the Czech file is 174 MB). If one fails, its last good list stays and it tries again next run.
async function farms(old, errors) {
  const out = {};
  for (const [src, get] of Object.entries(require('./farm-ads'))) {
    out[src] = old[src] || { at: '', jobs: [] };
    if (Date.now() - new Date(out[src].at || 0) < 23 * 36e5) continue;
    try {
      const one = {};
      for (const j of (await get()).sort((a, b) => b.posted.localeCompare(a.posted))) one[j.agency === 'Employer not shown' ? j.url : `${j.title}|${j.country}|${j.agency}`] ??= j;
      out[src] = { at: new Date().toISOString(), jobs: Object.values(one) };
    } catch (e) { errors.push(src + ': ' + e.message); }
  }
  return out;
}

(async () => {
  const seen = fs.existsSync(SEEN) ? JSON.parse(fs.readFileSync(SEEN, 'utf8')) : {};
  // Local date, so "new" matches the page's own calendar.
  const today = new Date().toLocaleDateString('sv'), errors = [];
  const firstRun = !Object.keys(seen).length;
  const stamp = firstRun ? '0000-00-00' : today; // jobs already listed on the first run are never "new"
  let old = {};
  try { global.window = {}; require(FEED); old = window.JOBS_FEED || {}; } catch {}
  let d = { jobs: [], agencies: {} }, w = [];
  try { d = await dmw(); } catch (e) {
    errors.push('DMW: ' + e.message);
    // Keep the last known DMW jobs so one failed check doesn't empty the list.
    try { d.jobs = old.jobs.filter(j => j.src === 'DMW'); d.jobs.forEach(j => d.agencies[j.agency] = { license: j.license, status: j.status, address: j.address, phone: j.phone, email: j.email, expires: j.expires, web: j.web }); } catch {}
  }
  try { w = await workabroad(); } catch (e) { errors.push('WorkAbroad.ph: ' + e.message); }
  const allDown = errors.length === 2;
  const all = {};
  for (const j of [...d.jobs, ...w]) {
    const key = `${j.src}|${j.title}|${j.country}|${j.agency}`;
    if (all[key]) { all[key].orders++; continue; }
    all[key] = { ...j, key, orders: 1, first: seen[key] || stamp, ...(d.agencies[j.agency] || {}) };
  }
  const jobs = Object.values(all).sort((a, b) => b.first.localeCompare(a.first) || /dairy|milk/i.test(b.title) - /dairy|milk/i.test(a.title) || a.country.localeCompare(b.country));
  const fresh = jobs.filter(j => !seen[j.key]);
  jobs.forEach(j => seen[j.key] = j.first);
  if (jobs.length) fs.writeFileSync(SEEN, JSON.stringify(seen, null, 1));
  const save = farms => fs.writeFileSync(FEED, 'window.JOBS_FEED=' + JSON.stringify({ checked: new Date().toISOString(), errors, jobs, farms }) + ';\n');
  save(old.farms);
  console.log(`${jobs.length} jobs, ${fresh.length} new, errors: ${errors.join('; ') || 'none'}`);
  // Same dairy test as the page's DAIRY regex, so the notification matches what the Jobs list shows.
  const dairy = fresh.filter(j => /dairy|milk|cattle|cow|calv|ruminant|livestock|animal production|husbandry/i.test(j.title));
  if (dairy.length && !firstRun)
    notify(`${dairy.length} new dairy/cattle job${dairy.length > 1 ? 's' : ''} in Europe`, `${dairy[0].title} - ${dairy[0].country}${dairy.length > 1 ? ` and ${dairy.length - 1} more` : ''}. Click to open your checklist.`);
  if (allDown) notify('Job checker could not reach the job sites', errors.join(' | '));
  // Farm ads go last, so a slow or broken farm site can never cost the agency jobs or an alert.
  const farm = await farms(old.farms || {}, errors);
  save(farm);
  console.log(`${Object.values(farm).map(f => f.jobs.length).join(' + ')} farm ads, errors: ${errors.join('; ') || 'none'}`);
})();
