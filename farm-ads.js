// European farm ads for check-jobs.js. Direct vacancies at farms, NOT DMW-approved job orders.
// nonEU: true = the ad is flagged as open to non-EU workers, null = the source does not say.
// Throws when a site answers in an unexpected way, so "blocked" is never mistaken for "no jobs".
// Contact people, emails and phones are left out on purpose: jobs-feed.js is public. A small farm's legal name can be the farmer's own name. Self-check: node farm-ads.js
const UA = { 'User-Agent': 'Mozilla/5.0 (personal job alert)' };
const wait = ms => new Promise(r => setTimeout(r, ms));
const eurl = id => `https://europa.eu/eures/portal/jv-se/jv-details/${id}?lang=en`;
const clean = s => (s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\S+@\S+|\+?\d(?:[\s()\/.-]*\d){8,}/g, '').replace(/\s+/g, ' ').trim();

// Cattle / milking words per language. Titles get an English label because the page filters on English words.
const CATTLE = {
  'Czech Republic': /skot|krav|kráv|dojič|dojen|dojnic|dojír|dojíc|telat|jalovic/i,
  Slovakia: /dojen|dojič|dojnic|dojár|dobyt|krav|kráv|teliat|teľat|teľac|jalov|výrob\S* mliek|(^|[^\p{L}])HD([^\p{L}]|$)/iu,
  Hungary: /szarvasmarh|tehen|tehén|tejel|(^|[^\p{L}])fejés|borjú|borja/iu,
  Slovenia: /krav|molž|goved|telet/i,
};
const MILKING = /dojič|dojen|dojír|dojíc|dojár|(^|[^\p{L}])fejés|molž/iu;
// The Czech standard title "skotu, koz a ovcí" (cattle, goats and sheep) alone does not prove cattle.
// Only a title that says milking is a milker job. Milking mentioned in the text only makes it dairy farm work.
const label = (title, text, country) => MILKING.test(title) ? 'Dairy milker' : MILKING.test(text) ? 'Dairy farm worker' : CATTLE[country].test(title.replace(/skotu, koz a ovcí/i, '') + ' ' + text) ? 'Cattle farm worker' : 'Cattle, goat or sheep keeper';

// Czech Ministry of Labour open data: every vacancy in the country, with explicit non-EU and employee-card flags.
// shortcut: reads the whole 174 MB file into memory (about 1 GB for a few seconds), stream it if the runner gets smaller. Run once a day.
async function mpsv() {
  const r = await fetch('https://data.mpsv.cz/od/soubory/volna-mista/volna-mista.json', { headers: UA, signal: AbortSignal.timeout(3e5) });
  if (!r.ok) throw new Error('MPSV: HTTP ' + r.status);
  const all = (await r.json()).polozky;
  if (!Array.isArray(all) || all.length < 1000) throw new Error('MPSV: unexpected file');
  const isco = j => (j.profeseCzIsco?.id || '').replace('CzIsco/', '');
  const country = 'Czech Republic', today = new Date().toISOString().slice(0, 10);
  const cattle = all.filter(j => {
    const title = j.pozadovanaProfese?.cs || '', text = title + ' ' + (j.upresnujiciInformace?.cs || '');
    // 61213 = cattle, goat and sheep keepers. 61211 is horses and 61212 is pigs, so the wider codes need a cattle word.
    return isco(j) === '61213' || (/^(6121|61219|9212\d?)$/.test(isco(j)) && CATTLE[country].test(text)) || CATTLE[country].test(title);
  });
  if (!cattle.length || cattle.some(j => typeof j.cizinecMimoEu !== 'boolean' || typeof j.zamestnaneckaKarta !== 'boolean'))
    throw new Error('MPSV: cattle jobs or the non-EU flags are missing, file layout may have changed');
  return cattle.filter(j => j.cizinecMimoEu && j.zamestnaneckaKarta && !(j.expirace && j.expirace < today)).map(j => {
    const title = clean(j.pozadovanaProfese?.cs), employer = clean(j.zamestnavatel?.nazev) || 'Employer not shown';
    const pay = [j.mesicniMzdaOd, j.mesicniMzdaDo].filter(Boolean).join(' - ');
    return {
      src: 'Czech Labour Office', title: `${label(title, j.upresnujiciInformace?.cs || '', country)} - ${title}`, country, agency: employer,
      // EURES republishes these ads under base64("<reference> 6"), with an English page.
      url: eurl(Buffer.from(j.referencniCislo + ' 6').toString('base64').replace(/=+$/, '')),
      nonEU: true, posts: j.pocetMist, posted: (j.datumVlozeni || '').slice(0, 10),
      salary: pay && `${pay} CZK per ${j.typMzdy?.id === 'TypMzdy/hod' ? 'hour' : 'month'}`,
    };
  });
}

// EURES public search, the call its own search page makes. Czech ads are skipped: mpsv() has them with the non-EU flag.
async function eures() {
  const isco = (...c) => c.map(x => 'http://data.europa.eu/esco/isco/C' + x);
  // Hungary files cattle work under crop labourers, so it and Slovenia (few ads) use the whole farm groups.
  const SEARCH = { Slovakia: ['sk', isco(6121, 9212)], Hungary: ['hu', isco(6, 92)], Slovenia: ['si', isco(6, 92)] };
  const jobs = [];
  for (const [country, [code, occupationUris]] of Object.entries(SEARCH)) {
    const got = {};
    for (let page = 1, total = 1; (page - 1) * 50 < total; page++) {
      const r = await fetch('https://europa.eu/eures/api/jv-searchengine/public/jv-search/search', {
        method: 'POST', signal: AbortSignal.timeout(6e4), headers: { ...UA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ resultsPerPage: 50, page, sortSearch: 'MOST_RECENT', keywords: [], publicationPeriod: null, occupationUris, skillUris: [], requiredExperienceCodes: [], positionScheduleCodes: [], sectorCodes: [], educationAndQualificationLevelCodes: [], positionOfferingCodes: [], locationCodes: [code], euresFlagCodes: [], otherBenefitsCodes: [], requiredLanguages: [], minNumberPost: null, sessionId: 'job-alert', requestLanguage: 'en' }),
      });
      if (!r.ok) throw new Error(`EURES ${country}: HTTP ${r.status}`);
      const d = await r.json();
      if (typeof d.numberRecords !== 'number' || !Array.isArray(d.jvs) || (!d.jvs.length && d.numberRecords > (page - 1) * 50)) throw new Error(`EURES ${country}: unexpected answer`);
      total = d.numberRecords;
      // Each country always has some farm jobs, so zero means the search changed.
      if (!total) throw new Error(`EURES ${country}: no farm jobs at all, search may have changed`);
      d.jvs.forEach(v => got[v.id] = v);
      await wait(10000); // europa.eu robots.txt asks for 10 seconds between requests
    }
    for (const v of Object.values(got)) {
      // Slovakia's standard occupation title says "dairy cows" even on horse or sheep jobs, so it does not count.
      const own = s => clean((s || '').replace(/Chovatelia hospodárskych zvierat a dojníc \(okrem hydiny\)/g, ''));
      const text = own(`${v.title} ${v.description}`);
      if (!CATTLE[country].test(text)) continue;
      jobs.push({ src: 'EURES', title: `${label(own(v.title), text, country)} - ${clean(v.title)}`, country, agency: clean(v.employer?.name) || 'Employer not shown', url: eurl(v.id),
        nonEU: null, posts: v.numberOfPosts, posted: new Date(v.creationDate).toISOString().slice(0, 10) });
    }
  }
  return jobs;
}

module.exports = { 'Czech Labour Office': mpsv, EURES: eures };

if (require.main === module) {
  const assert = require('assert'), t = (a, b, c, want) => assert.equal(label(a, b, c), want);
  t('Dojič/ka', '', 'Czech Republic', 'Dairy milker');
  t('ošetřovatel skotu', 'obsluha dojírny', 'Czech Republic', 'Dairy farm worker');
  t('ošetřovatel skotu', 'péče o skot', 'Czech Republic', 'Cattle farm worker');
  t('CHOVATEL SKOTU, KOZ A OVCÍ', '', 'Czech Republic', 'Cattle, goat or sheep keeper');
  assert(!CATTLE['Czech Republic'].test('denní dojíždění, péče o selata') && !CATTLE.Hungary.test('fejlesztés') && !CATTLE.Slovakia.test('starostlivosť o kone'));
  assert.equal(clean('Dojič CZ ISCO 61213, volejte +420 777 123 456 nebo a@b.cz'), 'Dojič CZ ISCO 61213, volejte nebo');
  console.log('ok');
}
