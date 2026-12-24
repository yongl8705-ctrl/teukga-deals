// 쿠팡 파트너스 특가 수집기
// GitHub Actions가 매일 아침 실행해요. 하는 일:
//  1) 골드박스 + 카테고리 17개의 베스트 상품을 받아오고 (한 번에 API 18회 호출)
//  2) 상품별 가격을 날짜별로 data/history.json 에 쌓고
//  3) 미니앱이 읽을 data/deals.json 을 만들어요 (30일 최저가·평소대비 판정 포함)
//
// 필요한 비밀값 (GitHub 저장소 > Settings > Secrets and variables > Actions):
//  COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY, COUPANG_SUB_ID(채널 아이디, 없으면 정산 제외될 수 있음)

import crypto from 'node:crypto';
import fs from 'node:fs';

const ACCESS = process.env.COUPANG_ACCESS_KEY;
const SECRET = process.env.COUPANG_SECRET_KEY;
const SUB_ID = process.env.COUPANG_SUB_ID || '';
const DRY = process.argv.includes('--sample'); // 키 없이 화면 테스트용 샘플 데이터 만들기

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
const PER_CATEGORY = 100;  // 카테고리당 받아오는 상품 수 (실행 1번에 API 18회)
const KEEP_DAYS = 60;      // 가격 기록 보관 기간
const WINDOW = 30;         // 판정에 쓰는 기간
const MIN_DAYS = 5;        // 이만큼 기록이 쌓여야 판정해요
const MIN_GAP_MIN = 60;    // 마지막 수집 뒤 이 시간(분)이 안 지났으면 건너뛰어요 (API 시간당 호출 제한 보호)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kstDate = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

// 쿠팡 HMAC 서명: signed-date(yyMMddTHHmmssZ, GMT) + method + path + query
function authHeader(method, path, query) {
  const iso = new Date().toISOString(); // 2026-12-09T11:22:33.000Z
  const signed = iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10) + 'T' + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19) + 'Z';
  const sig = crypto.createHmac('sha256', SECRET).update(signed + method + path + query).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${ACCESS}, signed-date=${signed}, signature=${sig}`;
}

async function call(path, params) {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(HOST + path + (query ? '?' + query : ''), {
    headers: { Authorization: authHeader('GET', path, query), 'Content-Type': 'application/json;charset=UTF-8' },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  if (String(json.rCode) !== '0') throw new Error(`rCode ${json.rCode} ${json.rMessage}`);
  return json.data || [];
}

function common() {
  const p = { imageSize: '512x512' };
  if (SUB_ID) p.subId = SUB_ID;
  return p;
}

async function fetchAll() {
  const lists = [];
  try {
    const gold = await call(`${BASE}/products/goldbox`, common());
    lists.push({ src: 'gold', items: gold });
    console.log(`골드박스 ${gold.length}개`);
  } catch (e) {
    console.error('골드박스 실패:', e.message);
  }
  for (const c of CATS) {
    await sleep(2500); // 호출 간격 두기 (시간당 호출 제한 보호)
    try {
      const path = `${BASE}/products/bestcategories/${c.cid}`;
      const items = await call(path, { ...common(), limit: String(PER_CATEGORY) }); // 실패해도 재시도 없이 넘어가요 (호출 수 보호)
      lists.push({ src: c.id, items });
      console.log(`${c.name} ${items.length}개`);
    } catch (e) {
      console.error(`${c.name} 실패:`, e.message);
    }
  }
  return lists;
}

// 키 없이 화면을 확인할 수 있는 샘플
function sampleLists() {
  const names = {
    food: ['제주 감귤 5kg', '무항생제 계란 30구', '그릭요거트 4개', '견과 믹스 50봉'],
    living: ['롤화장지 30롤', '드럼 세탁세제 3L', '물티슈 10팩', '수건 10장'],
    baby: ['기저귀 팬티형 4팩', '아기 바디워시 2개', '원목 블록', '사운드북 세트'],
    digital: ['블루투스 이어폰', '보조배터리 20000mAh', '27인치 모니터', '무선 키보드'],
    beauty: ['시트마스크 30매', '선크림 2개', '약산성 샴푸 2개', '수분 크림'],
    kitchen: ['프라이팬 28cm', '유리 밀폐용기', '핸디 블렌더', '조리도구 7종'],
  };
  let id = 900000;
  const lists = Object.entries(names).map(([src, arr]) => ({
    src,
    items: arr.map((n, i) => ({
      productId: ++id, productName: '[샘플] ' + n, productPrice: 9900 + ((id * 7919) % 90) * 1000,
      productImage: '', productUrl: 'https://www.coupang.com', isRocket: i % 3 !== 2, isFreeShipping: true,
      categoryName: CATS.find((c) => c.id === src).name,
    })),
  }));
  lists.unshift({ src: 'gold', items: lists.map((l) => l.items[0]) });
  return lists;
}

function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

async function main() {
  if (!DRY && (!ACCESS || !SECRET)) {
    console.error('COUPANG_ACCESS_KEY / COUPANG_SECRET_KEY 가 없어요. GitHub Secrets에 넣어주세요.');
    process.exit(1);
  }
  if (!DRY) {
    const prev = load('data/deals.json', null);
    const gap = prev?.updatedAt ? (Date.now() - Date.parse(prev.updatedAt)) / 60e3 : Infinity;
    if (gap < MIN_GAP_MIN) {
      console.log(`마지막 수집 후 ${Math.round(gap)}분밖에 안 지나서 이번엔 건너뛸게요 (API 호출 제한 보호)`);
      return;
    }
  }
  const lists = DRY ? sampleLists() : await fetchAll();
  const total = lists.reduce((a, l) => a + l.items.length, 0);
  if (!total) { console.error('받아온 상품이 없어요. 기존 데이터는 그대로 둘게요.'); process.exit(1); }

  const today = kstDate();
  const cutoff = kstDate(new Date(Date.now() - KEEP_DAYS * 864e5));
  const winStart = kstDate(new Date(Date.now() - WINDOW * 864e5));
  const histFile = DRY ? 'data/history.sample.json' : 'data/history.json';
  const hist = load(histFile, {});

  // 상품 합치기 (같은 상품이 여러 목록에 있으면 한 번만)
  const map = new Map();
  for (const l of lists) {
    l.items.forEach((p, i) => {
      const k = String(p.productId);
      if (!map.has(k)) map.set(k, { p, cats: new Set(), gold: false, rank: 999 });
      const m = map.get(k);
      if (l.src === 'gold') m.gold = true; else m.cats.add(l.src);
      m.rank = Math.min(m.rank, i + 1);
    });
  }

  // 오늘 가격 기록
  for (const [k, { p }] of map) {
    const h = (hist[k] ||= { n: p.productName, p: {} });
    h.n = p.productName;
    h.p[today] = p.productPrice;
  }
  // 오래된 기록 정리
  for (const k of Object.keys(hist)) {
    for (const d of Object.keys(hist[k].p)) if (d < cutoff) delete hist[k].p[d];
    if (!Object.keys(hist[k].p).length) delete hist[k];
  }

  const items = [...map.entries()].map(([k, { p, cats, gold, rank }]) => {
    const dates = Object.keys(hist[k].p).filter((d) => d >= winStart).sort();
    const series = dates.map((d) => hist[k].p[d]);
    const past = dates.filter((d) => d < today).map((d) => hist[k].p[d]);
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

  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync(histFile, JSON.stringify(hist));
  const out = {
    updatedAt: new Date().toISOString(), date: today, sample: DRY,
    cats: CATS.map(({ id, name }) => ({ id, name })), count: items.length, items,
  };
  fs.writeFileSync(DRY ? 'data/deals.sample.json' : 'data/deals.json', JSON.stringify(out));
  console.log(`완료: 상품 ${items.length}개, 기록 중인 상품 ${Object.keys(hist).length}개`);
}

main().catch((e) => { console.error(e); process.exit(1); });
