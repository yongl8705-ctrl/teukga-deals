// 쿠팡 파트너스 특가 수집기
// GitHub Actions가 하루 두 번 실행해요. 하는 일:
//  · 아침(main): 골드박스 + 카테고리 17개 베스트 + 쿠팡 PL 상품 (API 19회)
//  · 오후(theme): 오늘의 테마 키워드 검색 (테마 2개 × 키워드 10개 = API 20회)
//  · 매번 상품별 가격을 data/history.json 에 쌓고, 미니앱이 읽을 data/deals.json 을 다시 만들어요
//
// 호출 제한 보호: 최근 1시간 호출 수를 data/runs.json 에 적어두고, 28회를 넘을 것 같으면 실행하지 않아요.
// 실행 방식: --mode=main | --mode=theme | (없으면 auto: 오늘 main 안 했으면 main, 했으면 theme)
//
// 필요한 비밀값 (GitHub 저장소 > Settings > Secrets and variables > Actions):
//  COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY, COUPANG_SUB_ID(채널 아이디, 없으면 정산 제외될 수 있음)

import crypto from 'node:crypto';
import fs from 'node:fs';

const ACCESS = process.env.COUPANG_ACCESS_KEY;
const SECRET = process.env.COUPANG_SECRET_KEY;
const SUB_ID = process.env.COUPANG_SUB_ID || '';
const DRY = process.argv.includes('--sample'); // 키 없이 화면 테스트용 샘플 데이터 만들기
const ARG_MODE = (process.argv.find((a) => a.startsWith('--mode=')) || '').slice(7) || process.env.MODE || 'auto';

const HOST = 'https://api-gateway.coupang.com';
const BASE = '/v2/providers/affiliate_open_api/apis/openapi/v1';

// 미니앱 탭과 쿠팡 카테고리 번호 연결
export const CATS = [
  { id: 'food', cid: 1012, name: '식품' },
  { id: 'living', cid: 1014, name: '생활용품' },
  { id: 'baby', cid: 1011, name: '출산·유아동' },
  { id: 'digital', cid: 1016, name: '가전디지털' },
  { id: 'beauty', cid: 1010, name: '뷰티' },
  { id: 'kitchen', cid: 1013, name: '주방용품' },
  { id: 'health', cid: 1024, name: '헬스·건강식품' },
  { id: 'pet', cid: 1029, name: '반려동물용품' },
  { id: 'toy', cid: 1020, name: '완구·취미' },
  { id: 'sports', cid: 1017, name: '스포츠·레저' },
  { id: 'women', cid: 1001, name: '여성패션' },
  { id: 'men', cid: 1002, name: '남성패션' },
  { id: 'kidsfashion', cid: 1030, name: '유아동패션' },
  { id: 'home', cid: 1015, name: '홈인테리어' },
  { id: 'car', cid: 1018, name: '자동차용품' },
  { id: 'book', cid: 1019, name: '도서·음반' },
  { id: 'office', cid: 1021, name: '문구·오피스' },
];
const PL = { id: 'pl', name: '쿠팡 브랜드' };

// 오늘의 테마: 하루에 2개씩 돌아가며 검색해요. months가 있으면 그 달에만 써요. (계절 바뀌면 여기만 고치면 돼요)
export const THEMES = [
  { id: 'th-cold', name: '한파 대비', months: [11, 12, 1, 2], kw: ['핫팩', '전기요', '온수매트', '가습기', '전기히터', '방한장갑', '넥워머', '수면양말', '문풍지', '롱패딩'] },
  { id: 'th-seol', name: '설 선물', months: [1, 2], kw: ['한우 선물세트', '과일 선물세트', '홍삼 선물세트', '견과 선물세트', '참치 선물세트', '햄 선물세트', '샴푸 선물세트', '커피 선물세트', '건강즙 선물세트', '올리브유 선물세트'] },
  { id: 'th-newyear', name: '새해 운동', months: [12, 1, 2, 3], kw: ['요가매트', '덤벨', '단백질 쉐이크', '폼롤러', '러닝화', '체중계', '스마트워치', '실내자전거', '푸쉬업바', '운동 밴드'] },
  { id: 'th-school', name: '신학기 준비', months: [1, 2, 3], kw: ['책가방', '필통', '학생 책상', 'LED 스탠드', '태블릿', '실내화', '보온병', '무선 이어폰', '공학용 계산기', '독서대'] },
  { id: 'th-snack', name: '집콕 간식', kw: ['과자 대용량', '냉동만두', '컵밥', '즉석밥', '탄산수', '커피믹스', '초콜릿', '떡볶이 밀키트', '견과류', '라면 박스'] },
  { id: 'th-clean', name: '살림 정리', kw: ['수납박스', '압축팩', '옷걸이', '서랍 정리함', '무선 청소기', '물걸레 청소기', '세탁세제', '섬유유연제', '주방세제', '키친타올'] },
  { id: 'th-kids', name: '육아 필수템', kw: ['기저귀', '아기 물티슈', '분유', '유아 로션', '아기 간식', '젖병', '유아 식판', '블록 장난감', '유아 내복', '아기 세제'] },
];
const THEMES_PER_DAY = 2;

const PER_CATEGORY = 100;  // 카테고리당 받아오는 상품 수 (API 최대값)
const PL_LIMIT = 100;      // 쿠팡 PL 상품 수 (API 최대값)
const SEARCH_LIMIT = 10;   // 검색 1회당 상품 수 (API 최대값)
const MAX_CALLS_HOUR = 28; // 알려진 제한은 시간당 30회. 여유를 두고 28회까지만
const KEEP_DAYS = 60;      // 가격 기록 보관 기간
const WINDOW = 30;         // 판정에 쓰는 기간
const MIN_DAYS = 5;        // 이만큼 기록이 쌓여야 판정해요

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kstDate = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const kstMonth = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).getUTCMonth() + 1;

// 쿠팡 HMAC 서명: signed-date(yyMMddTHHmmssZ, GMT) + method + path + query
function authHeader(method, path, query) {
  const iso = new Date().toISOString(); // 2026-12-09T11:22:33.000Z
  const signed = iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10) + 'T' + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19) + 'Z';
  const sig = crypto.createHmac('sha256', SECRET).update(signed + method + path + query).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${ACCESS}, signed-date=${signed}, signature=${sig}`;
}

let CALLS = 0; // 이번 실행에서 실제로 부른 API 횟수
async function call(path, params) {
  // 한글 검색어도 서명과 주소가 똑같이 되도록 직접 인코딩 (공백은 %20)
  const query = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  CALLS++;
  const res = await fetch(HOST + path + (query ? '?' + query : ''), {
    headers: { Authorization: authHeader('GET', path, query), 'Content-Type': 'application/json;charset=UTF-8' },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  if (String(json.rCode) !== '0') throw new Error(`rCode ${json.rCode} ${json.rMessage}`);
  const d = json.data;
  return Array.isArray(d) ? d : d?.productData || []; // 검색 API는 data.productData 에 상품이 있어요
}

function common() {
  const p = { imageSize: '512x512' };
  if (SUB_ID) p.subId = SUB_ID;
  return p;
}

async function fetchMain() {
  const lists = [];
  try {
    const gold = await call(`${BASE}/products/goldbox`, common());
    lists.push({ src: 'gold', items: gold });
    console.log(`골드박스 ${gold.length}개`);
  } catch (e) {
    console.error('골드박스 실패:', e.message);
  }
  for (const c of CATS) {
    await sleep(2500); // 호출 간격 두기
    try {
      const items = await call(`${BASE}/products/bestcategories/${c.cid}`, { ...common(), limit: String(PER_CATEGORY) }); // 실패해도 재시도 없이 넘어가요 (호출 수 보호)
      lists.push({ src: c.id, items });
      console.log(`${c.name} ${items.length}개`);
    } catch (e) {
      console.error(`${c.name} 실패:`, e.message);
    }
  }
  await sleep(2500);
  try {
    const items = await call(`${BASE}/products/coupangPL`, { ...common(), limit: String(PL_LIMIT) });
    lists.push({ src: PL.id, items });
    console.log(`${PL.name} ${items.length}개`);
  } catch (e) {
    console.error(`${PL.name} 실패:`, e.message);
  }
  return lists;
}

function todayThemes(today) {
  const month = kstMonth();
  const pool = THEMES.filter((t) => !t.months || t.months.includes(month));
  const day = Math.floor(Date.parse(today) / 864e5);
  const n = Math.min(THEMES_PER_DAY, pool.length);
  const start = (day * THEMES_PER_DAY) % pool.length;
  return Array.from({ length: n }, (_, i) => pool[(start + i) % pool.length]);
}

async function fetchTheme(themes) {
  const lists = [];
  for (const t of themes) {
    const items = [];
    for (const kw of t.kw) {
      await sleep(2500);
      try {
        const got = await call(`${BASE}/products/search`, { keyword: kw, limit: String(SEARCH_LIMIT), ...common() });
        items.push(...got);
      } catch (e) {
        console.error(`'${kw}' 검색 실패:`, e.message);
      }
    }
    lists.push({ src: t.id, items });
    console.log(`테마 ${t.name} ${items.length}개`);
  }
  return lists;
}

// 키 없이 화면을 확인할 수 있는 샘플
function sampleMain() {
  const names = {
    food: ['제주 감귤 5kg', '무항생제 계란 30구', '그릭요거트 4개', '견과 믹스 50봉'],
    living: ['롤화장지 30롤', '드럼 세탁세제 3L', '물티슈 10팩', '수건 10장'],
    baby: ['기저귀 팬티형 4팩', '아기 바디워시 2개', '원목 블록', '사운드북 세트'],
    digital: ['블루투스 이어폰', '보조배터리 20000mAh', '27인치 모니터', '무선 키보드'],
    beauty: ['시트마스크 30매', '선크림 2개', '약산성 샴푸 2개', '수분 크림'],
    kitchen: ['프라이팬 28cm', '유리 밀폐용기', '핸디 블렌더', '조리도구 7종'],
    pl: ['[PL] 생수 2L 12병', '[PL] 키친타올 6롤'],
  };
  return mkSample(names, 900000);
}
function sampleTheme(themes) {
  const names = Object.fromEntries(themes.map((t) => [t.id, t.kw.slice(0, 4).map((k) => k + ' 인기상품')]));
  return mkSample(names, 950000);
}
function mkSample(names, base) {
  let id = base;
  const lists = Object.entries(names).map(([src, arr]) => ({
    src,
    items: arr.map((n, i) => ({
      productId: ++id, productName: '[샘플] ' + n, productPrice: 9900 + ((id * 7919) % 90) * 1000,
      productImage: '', productUrl: 'https://www.coupang.com', isRocket: i % 3 !== 2, isFreeShipping: true,
      categoryName: CATS.find((c) => c.id === src)?.name || '',
    })),
  }));
  if (base === 900000) lists.unshift({ src: 'gold', items: lists.map((l) => l.items[0]) });
  return lists;
}

function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 예전 deals.json 만 있을 때(이 버전 첫 실행) 아침 목록을 되살려요
function listsFromDeals(prev) {
  if (!prev?.items?.length) return [];
  const bySrc = new Map();
  for (const it of prev.items) {
    const srcs = [...(it.gold ? ['gold'] : []), ...(it.cats || []).filter((c) => !c.startsWith('th-'))];
    for (const s of srcs) {
      if (!bySrc.has(s)) bySrc.set(s, []);
      bySrc.get(s).push(it);
    }
  }
  return [...bySrc.entries()].map(([src, items]) => ({ src, items: items.sort((a, b) => a.rank - b.rank) }));
}

async function main() {
  if (!DRY && (!ACCESS || !SECRET)) {
    console.error('COUPANG_ACCESS_KEY / COUPANG_SECRET_KEY 가 없어요. GitHub Secrets에 넣어주세요.');
    process.exit(1);
  }
  const P = (name) => `data/${name}${DRY ? '.sample' : ''}.json`;
  const today = kstDate();
  const now = Date.now();
  const prev = load(P('deals'), null);
  const runs = load(P('runs'), { log: [] });
  runs.log = (runs.log || []).filter((r) => now - Date.parse(r.t) < 24 * 3600e3);
  if (!runs.log.length && prev?.updatedAt && now - Date.parse(prev.updatedAt) < 24 * 3600e3) runs.log.push({ t: prev.updatedAt, n: 18, mode: 'main' }); // 예전 버전 실행분
  if (!runs.main && prev?.date && !prev.sample) runs.main = prev.date;

  let mode = ARG_MODE;
  if (mode === 'auto') mode = runs.main !== today ? 'main' : runs.theme !== today ? 'theme' : null;
  if (!mode) { console.log('오늘 아침·오후 수집을 모두 마쳤어요. 이번엔 건너뛸게요.'); return; }

  const themes = todayThemes(today);
  const planned = mode === 'main' ? 2 + CATS.length : themes.reduce((a, t) => a + t.kw.length, 0);
  const used = runs.log.filter((r) => now - Date.parse(r.t) < 65 * 60e3).reduce((a, r) => a + r.n, 0);
  if (!DRY && used + planned > MAX_CALLS_HOUR) {
    console.log(`최근 1시간에 ${used}회 불렀어요. 이번(${planned}회)까지 하면 ${MAX_CALLS_HOUR}회를 넘어서 건너뛸게요.`);
    return;
  }
  console.log(`${mode === 'main' ? '아침' : '오후 테마'} 수집 시작 (예정 ${planned}회${mode === 'theme' ? ', 테마: ' + themes.map((t) => t.name).join(', ') : ''})`);

  const fresh = mode === 'main' ? (DRY ? sampleMain() : await fetchMain()) : (DRY ? sampleTheme(themes) : await fetchTheme(themes));
  if (!DRY) runs.log.push({ t: new Date().toISOString(), n: CALLS, mode });
  const total = fresh.reduce((a, l) => a + l.items.length, 0);
  if (!total) {
    fs.writeFileSync(P('runs'), JSON.stringify(runs));
    console.error('받아온 상품이 없어요. 기존 데이터는 그대로 둘게요.');
    process.exit(1);
  }
  runs[mode] = today;

  // 아침 목록과 테마 목록은 각각 따로 보관하고, 매번 둘을 합쳐 deals.json 을 만들어요
  let rawMain = load(P('raw-main'), null);
  let rawTheme = load(P('raw-theme'), null);
  if (mode === 'main') rawMain = { date: today, lists: fresh };
  else rawTheme = { date: today, themes: themes.map(({ id, name }) => ({ id, name })), lists: fresh };
  if (!rawMain) rawMain = { date: prev?.date, lists: listsFromDeals(prev) };
  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync(P('raw-main'), JSON.stringify(rawMain));
  if (rawTheme) fs.writeFileSync(P('raw-theme'), JSON.stringify(rawTheme));

  const cutoff = kstDate(new Date(now - KEEP_DAYS * 864e5));
  const winStart = kstDate(new Date(now - WINDOW * 864e5));
  const hist = load(P('history'), {});

  // 오늘 가격 기록 (이번에 새로 받은 상품만)
  for (const l of fresh) for (const p of l.items) {
    const k = String(p.productId);
    const h = (hist[k] ||= { n: p.productName, p: {} });
    h.n = p.productName;
    h.p[today] = p.productPrice;
  }
  for (const k of Object.keys(hist)) {
    for (const d of Object.keys(hist[k].p)) if (d < cutoff) delete hist[k].p[d];
    if (!Object.keys(hist[k].p).length) delete hist[k];
  }

  // 상품 합치기: 이번에 받은 목록을 먼저 넣어서 가격이 최신이 되게
  const cached = mode === 'main' ? rawTheme?.lists || [] : rawMain.lists;
  const map = new Map();
  for (const l of [...fresh, ...cached]) {
    l.items.forEach((p, i) => {
      const k = String(p.productId);
      if (!map.has(k)) map.set(k, { p, cats: new Set(), gold: false, rank: 999 });
      const m = map.get(k);
      if (l.src === 'gold') m.gold = true; else m.cats.add(l.src);
      m.rank = Math.min(m.rank, i + 1);
    });
  }

  const items = [...map.entries()].map(([k, { p, cats, gold, rank }]) => {
    const ph = hist[k]?.p || { [today]: p.productPrice };
    const dates = Object.keys(ph).filter((d) => d >= winStart).sort();
    const series = dates.map((d) => ph[d]);
    const past = dates.filter((d) => d < today).map((d) => ph[d]);
    const price = p.productPrice;
    const o = {
      productId: p.productId, productName: p.productName, productPrice: price,
      productImage: String(p.productImage || '').replace(/^http:/, 'https:'),
      productUrl: p.productUrl, isRocket: !!p.isRocket, isFreeShipping: !!p.isFreeShipping,
      categoryName: p.categoryName || '', cats: [...cats], gold, rank,
      hist: series, days: past.length,
      ago: dates.map((d) => Math.round((Date.parse(today) - Date.parse(d)) / 864e5)), // 며칠 전 가격인지 (그래프 터치용)
    };
    if (past.length) {
      o.min = Math.min(...past);
      o.max = Math.max(...past);
      o.avg = Math.round(past.reduce((a, b) => a + b, 0) / past.length / 10) * 10;
      o.real = Math.round((1 - price / o.avg) * 100);
    }
    o.grade = past.length < MIN_DAYS ? 'new' : (price <= o.min && o.real >= 3) ? 'low' : o.real >= 8 ? 'good' : 'meh';
    return o;
  });

  // 탭 순서: 오늘의 테마 → 카테고리 17개 → 쿠팡 브랜드 (상품이 있는 것만). 앱은 이 순서대로 탭을 그려요
  const has = (id) => items.some((it) => it.cats.includes(id));
  const cats = [
    ...(rawTheme?.themes || []).filter((t) => has(t.id)).map((t) => ({ id: t.id, name: t.name, theme: true })),
    ...CATS.map(({ id, name }) => ({ id, name })),
    ...(has(PL.id) ? [{ id: PL.id, name: PL.name }] : []),
  ];

  fs.writeFileSync(P('history'), JSON.stringify(hist));
  fs.writeFileSync(P('runs'), JSON.stringify(runs));
  const out = { updatedAt: new Date().toISOString(), date: today, themeDate: rawTheme?.date || null, sample: DRY, cats, count: items.length, items };
  fs.writeFileSync(P('deals'), JSON.stringify(out));
  console.log(`완료(${mode}): API ${CALLS}회, 상품 ${items.length}개, 기록 중인 상품 ${Object.keys(hist).length}개`);
}

main().catch((e) => { console.error(e); process.exit(1); });
