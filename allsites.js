/* =========================================================
   전체사업지 — allsites.js
   - 지도 오른쪽 아래 [전체 · 강서 · 강북 · 강남] 줄에 [전체사업지] 버튼을 붙인다.
   - 누르면 우리 현장 외의 전체 정비사업지를 지도에 점으로 표시하고,
     연도 기준(시공사 선정 예정 / 구역 지정)과 연도(2027년부터 …)로 골라 볼 수 있다.
   - 목록은 관리자가 엑셀로 올린다 → Firebase "dashboard/allsites_v1"에 저장.
     위치(위도·경도)가 없으면 주소 → 사업지명 검색 순으로 카카오 지도에서 자동으로 찾는다.
   app.js의 전역(map, sites, isAdmin, esc, db, renderRegionButtons)을 사용하므로 app.js 뒤에 로드한다.
   ========================================================= */
const ALLSITES_VERSION = "2026-12-07 v10";
const ALLSITES_START_YEAR = 2027;   // '2027년부터' 기본 보기 시작 연도

// 엑셀 양식 머리글 (이 이름 그대로 읽는다)
const ALLSITES_COLUMNS = [
  ["name", "사업지명"], ["province", "시도"], ["district", "시군구"], ["dong", "동"],
  ["bizType", "사업유형"], ["stage", "진행단계"],
  ["zoneYearText", "구역지정연도"], ["orderYearText", "시공사선정예정연도"],
  ["builder", "선정시공사"], ["units", "세대수"], ["address", "주소"],
  ["lat", "위도"], ["lng", "경도"], ["note", "비고"],
  ["method", "사업방법"], ["jaechok", "재정비촉진지구"], ["oldHouseholds", "기존가구수"],
  ["saleUnits", "분양세대"], ["rentUnits", "임대세대"],
  ["dZone", "구역지정일"], ["dCommittee", "추진위승인일"], ["dUnion", "조합설립인가일"], ["dReview", "건축심의일"],
  ["dPermit", "사업시행인가일"], ["dMgmt", "관리처분인가일"], ["dMove", "이주시작일"], ["dStart", "착공일"],
];
// 진행현황 타임라인 (단계 이름, 날짜 칸, 진행단계 값)
const ALLSITES_TIMELINE = [
  ["구역지정", "dZone", "구역지정"], ["추진위원회 승인", "dCommittee", "추진위"], ["조합설립인가", "dUnion", "조합설립"],
  ["건축심의", "dReview", "건축심의"], ["사업시행인가", "dPermit", "사업시행인가"], ["관리처분인가", "dMgmt", "관리처분인가"],
  ["이주", "dMove", "이주"], ["착공", "dStart", "착공"],
];
const ALLSITES_BASIS = { order: "시공사 선정 예정", zone: "구역 지정" };
const ALLSITES_YEAR_COLORS = ["#dc2626", "#ea580c", "#16a34a", "#2563eb", "#7c3aed"]; // 2027, 2028, 2029, 2030, 2031~
// 진행단계 순서와 점 색깔 (재개발닷컴처럼 단계별로 보기)
const ALLSITES_STAGES = [
  ["구역지정", "#64748b"], ["추진위", "#0ea5e9"], ["조합설립", "#16a34a"], ["건축심의", "#84cc16"],
  ["사업시행인가", "#f59e0b"], ["관리처분인가", "#dc2626"], ["사업시행자지정", "#7c3aed"],
];
function asStageKey(st) {
  const s = String(st || "");
  const hit = ALLSITES_STAGES.find(([k]) => s.includes(k.replace("인가", "")));
  return hit ? hit[0] : "기타";
}
function asStageColor(st) { return (ALLSITES_STAGES.find(([k]) => k === asStageKey(st)) || [, "#94a3b8"])[1]; }

let allSites = [];               // 불러온 전체 사업지
let allSitesMeta = {};           // { updatedAt, total, missing:[이름…] }
let allSitesOn = false;          // 버튼 켜짐 여부
let allSitesBasis = "order";     // order | zone
let allSitesYear = "all";        // from(2027~) | all | none(미정) | "2027" …
let allSitesStage = "";          // "" = 전체 단계
let allSitesLayer = [];
let allSitesPopup = null;
let _allSitesLoaded = false;

// ---- 연도 읽기: "2027", "2027년", "27년", "2027.03", "2027 상반기" → 2027 ----
function asParseYear(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  let m = s.match(/(20\d{2})/);
  if (m) return Number(m[1]);
  m = s.match(/^'?(\d{2})\s*년?/);
  if (m) return 2000 + Number(m[1]);
  if (typeof v === "number" && v > 30000 && v < 80000) {   // 엑셀 날짜 숫자
    return new Date(Math.round((v - 25569) * 86400000)).getFullYear();
  }
  return null;
}
function asYearColor(y) {
  if (!y) return "#94a3b8";
  const i = Math.min(Math.max(y - ALLSITES_START_YEAR, 0), ALLSITES_YEAR_COLORS.length - 1);
  return y < ALLSITES_START_YEAR ? "#64748b" : ALLSITES_YEAR_COLORS[i];
}
function asYearOf(s) { return allSitesBasis === "zone" ? s.zoneYear : s.orderYear; }
function asNorm(n) { return String(n || "").replace(/\s|\(.*?\)|재개발|재건축|정비|사업|구역|지구|주택/g, ""); }

// ---- 불러오기 / 저장 ----
async function loadAllSites(force) {
  if (_allSitesLoaded && !force) return;
  try {
    const snap = await db.collection("dashboard").doc("allsites_v1").get();
    if (snap.exists) {
      const d = JSON.parse(snap.data().data || "{}");
      allSites = d.sites || [];
      allSitesMeta = d.meta || {};
    }
    _allSitesLoaded = true;
  } catch (e) {
    console.warn("전체사업지 불러오기 실패", e);
    alert("전체사업지 목록을 불러오지 못했습니다. 잠시 후 다시 눌러 주세요.");
  }
}
async function saveAllSites() {
  await db.collection("dashboard").doc("allsites_v1").set({
    data: JSON.stringify({ sites: allSites, meta: allSitesMeta }),
    updatedAt: new Date().toISOString(),
  });
}

// ---- [전체사업지] 버튼 붙이기 (지역 버튼이 다시 그려질 때마다 같이 붙임) ----
(function hookRegionButtons() {
  if (typeof renderRegionButtons !== "function") return;
  const orig = renderRegionButtons;
  renderRegionButtons = function () {
    orig.apply(this, arguments);
    const box = document.getElementById("regionButtons");
    if (!box || box.querySelector(".allsites-btn")) return;
    const btn = document.createElement("button");
    btn.className = "region-btn allsites-btn" + (allSitesOn ? " active" : "");
    btn.textContent = "전체사업지";
    btn.addEventListener("click", toggleAllSites);
    box.appendChild(btn);
  };
  // 이미 그려져 있으면 한 번 더 그려서 버튼을 붙인다
  if (document.getElementById("regionButtons")?.children.length) renderRegionButtons();
})();

// ---- 전체사업지를 켜면 우리 현장 표시(점·이름·구역)와 구 색칠을 끄고, 끄면 다시 그린다 ----
function asHideOurLayers() {
  if (typeof markerLayer !== "undefined") markerLayer.forEach(m => m.overlay && m.overlay.setMap(null));
  if (typeof districtLayer !== "undefined") districtLayer.forEach(o => o.setMap(null));
}
(function hookRenderMarkers() {
  if (typeof renderMarkers !== "function") return;
  const orig = renderMarkers;
  renderMarkers = function () {
    if (allSitesOn) { asHideOurLayers(); return; }   // 전체사업지 보는 동안에는 우리 현장을 다시 그리지 않음
    return orig.apply(this, arguments);
  };
})();

async function toggleAllSites() {
  allSitesOn = !allSitesOn;
  asInjectStyle();
  document.querySelectorAll(".allsites-btn").forEach(b => b.classList.toggle("active", allSitesOn));
  if (!allSitesOn) {
    asClearLayer();
    document.getElementById("allSitesPanel")?.remove();
    document.getElementById("asInfo")?.remove();
    renderMarkers();   // 우리 현장 다시 표시
    return;
  }
  asHideOurLayers();
  await loadAllSites();
  renderAllSitesPanel();
  renderAllSitesMarkers(true);
}

// ---- 패널 (지도 왼쪽 아래) ----
function asFiltered() {
  return allSites.filter(s => {
    if (s.lat == null || s.lng == null) return false;
    if (allSitesStage && asStageKey(s.stage) !== allSitesStage) return false;
    const y = asYearOf(s);
    if (allSitesYear === "all") return true;
    if (allSitesYear === "none") return !y;
    if (allSitesYear === "from") return y && y >= ALLSITES_START_YEAR;
    return y === Number(allSitesYear);
  });
}

function renderAllSitesPanel() {
  const wrap = document.getElementById("mapWrap");
  if (!wrap) return;
  let panel = document.getElementById("allSitesPanel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "allSitesPanel";
    panel.className = "as-panel";
    wrap.appendChild(panel);
  }

  const years = [...new Set(allSites.map(asYearOf).filter(y => y && y >= ALLSITES_START_YEAR))].sort();
  const stageOk = s => !allSitesStage || asStageKey(s.stage) === allSitesStage;
  const hasYears = allSites.some(s => asYearOf(s));
  const stageCnt = k => allSites.filter(s => s.lat != null && (!k || asStageKey(s.stage) === k)).length;
  const cnt = key => allSites.filter(s => s.lat != null && stageOk(s) && (
    key === "all" ? true : key === "none" ? !asYearOf(s) : key === "from" ? asYearOf(s) >= ALLSITES_START_YEAR : asYearOf(s) === Number(key)
  )).length;
  const chips = [
    ["from", `${ALLSITES_START_YEAR}년부터`],
    ...years.map(y => [String(y), `${y}`]),
    ["none", "연도 미정"],
    ["all", "전체"],
  ];
  const missing = (allSitesMeta.missing || []);
  const upd = (allSitesMeta.updatedAt || "").slice(0, 10);
  const ls = allSitesMeta.lastSync;
  const syncLine = allSitesMeta.syncedAt ? `<details class="as-sync"><summary>자동 갱신 ${esc(allSitesMeta.syncedAt.slice(0, 10))} · 단계 변경 ${ls?.changes?.length || 0} · 신규 ${ls?.added?.length || 0} · 착공 제외 ${ls?.dropped?.length || 0}</summary>
      ${(ls?.changes || []).slice(0, 40).map(c => `<div>🔄 ${esc(c.name)} : ${esc(c.from || "-")} → <b>${esc(c.to)}</b></div>`).join("")}
      ${(ls?.added || []).slice(0, 40).map(n => `<div>🆕 ${esc(n)}</div>`).join("")}
      ${(ls?.dropped || []).slice(0, 40).map(n => `<div>🏗 ${esc(n)} (착공)</div>`).join("")}
    </details>` : "";

  panel.innerHTML = `
    <div class="as-head">
      <b>전체사업지</b>
      <span class="as-count">지도 표시 ${asFiltered().length}곳 / 전체 ${allSites.length}곳</span>
      <button class="as-x" title="닫기">✕</button>
    </div>
    ${allSites.length ? `
    <div class="as-lbl" style="margin-bottom:5px">진행단계</div>
    <div class="as-chips">
      <button data-stage="" class="${!allSitesStage ? "on" : ""}">전체 <em>${stageCnt("")}</em></button>
      ${ALLSITES_STAGES.filter(([k]) => stageCnt(k)).map(([k, c]) => `<button data-stage="${k}" class="${allSitesStage === k ? "on" : ""}"><i style="background:${c}"></i>${k} <em>${stageCnt(k)}</em></button>`).join("")}
    </div>
    <div class="as-row">
      <span class="as-lbl">연도 기준</span>
      <div class="as-seg">
        ${Object.entries(ALLSITES_BASIS).map(([k, v]) => `<button data-basis="${k}" class="${allSitesBasis === k ? "on" : ""}">${v}</button>`).join("")}
      </div>
    </div>
    ${!hasYears ? `<p class="as-hint">아직 ${ALLSITES_BASIS[allSitesBasis]} 연도가 들어간 사업지가 없습니다. 엑셀의 '${allSitesBasis === "zone" ? "구역지정연도" : "시공사선정예정연도"}' 칸을 채워 올리면 연도별로 볼 수 있어요.</p>` : ""}
    <div class="as-chips" ${!hasYears ? 'style="display:none"' : ""}>
      ${chips.map(([k, label]) => `<button data-year="${k}" class="${allSitesYear === k ? "on" : ""}">
        ${/^\d+$/.test(k) ? `<i style="background:${asYearColor(Number(k))}"></i>` : ""}${esc(label)} <em>${cnt(k)}</em></button>`).join("")}
    </div>
    <div class="as-legend">
      <span>점 색깔 = 진행단계</span>
      <span><i class="ours"></i>우리 현장(굵은 테두리)</span>
      <span>확대하면 구역도·이름표가 보여요 (점선 = 위치로 추정한 구역)</span>
    </div>` : `<p class="as-empty">아직 등록된 전체사업지 목록이 없습니다.${isAdmin ? "<br>아래 <b>양식 받기</b>로 엑셀을 채워 <b>엑셀 올리기</b>를 눌러 주세요." : "<br>관리자가 목록을 올리면 표시됩니다."}</p>`}
    ${syncLine}
    ${missing.length ? `<p class="as-warn" title="${esc(missing.join(", "))}">위치를 찾지 못한 사업지 ${missing.length}곳 (마우스를 올리면 이름이 보입니다. 엑셀에 주소나 위도·경도를 넣어 다시 올려 주세요)</p>` : ""}
    <div class="as-foot">
      ${upd ? `<span>목록 갱신 ${esc(upd)}</span>` : "<span></span>"}
      ${isAdmin ? `<span class="as-admin">
        <button class="as-tpl">양식 받기</button>
        <button class="as-up">엑셀 올리기</button>
        <input type="file" class="as-file" accept=".xlsx,.xls" hidden>
      </span>` : ""}
    </div>
    <div class="as-ver">전체사업지 버전 ${ALLSITES_VERSION}</div>
  `;

  panel.querySelector(".as-x").addEventListener("click", toggleAllSites);
  panel.querySelectorAll("[data-basis]").forEach(b => b.addEventListener("click", () => {
    allSitesBasis = b.dataset.basis; allSitesYear = "all";
    renderAllSitesPanel(); renderAllSitesMarkers(true);
  }));
  panel.querySelectorAll("[data-stage]").forEach(b => b.addEventListener("click", () => {
    allSitesStage = b.dataset.stage;
    renderAllSitesPanel(); renderAllSitesMarkers(true);
  }));
  panel.querySelectorAll("[data-year]").forEach(b => b.addEventListener("click", () => {
    allSitesYear = b.dataset.year;
    renderAllSitesPanel(); renderAllSitesMarkers(true);
  }));
  panel.querySelector(".as-tpl")?.addEventListener("click", downloadAllSitesTemplate);
  const file = panel.querySelector(".as-file");
  panel.querySelector(".as-up")?.addEventListener("click", () => file.click());
  file?.addEventListener("change", e => { const f = e.target.files[0]; e.target.value = ""; if (f) uploadAllSitesExcel(f); });
}

// ---- 지도 표시 ----
function asClearLayer() {
  allSitesLayer.forEach(o => o.setMap(null));
  allSitesLayer = [];
  _asPolys.forEach(p => p.setMap(null));
  _asPolys = [];
  _asClusters.forEach(c => c.setMap(null));
  _asClusters = [];
  if (allSitesPopup) { allSitesPopup.setMap(null); allSitesPopup = null; }
}

// ---- 정비구역 경계에서 사업지 위치가 들어가는 구역 찾기 ----
//  zones-sgi.geojson : 국토부 정비구역·재정비촉진지구 (서울·경기·인천, 2026.11 기준)
//  seoul-zones.geojson : 기존 서울 정비구역 (빠진 곳 보완용)
let _asZones = null, _asZonesPromise = null;
function asLoadZones() {
  if (_asZones) return Promise.resolve(_asZones);
  if (_asZonesPromise) return _asZonesPromise;
  const addFeatures = gj => (gj.features || []).forEach(f => {
    const g = f.geometry || {};
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    const total = Number(f.properties?.a ?? f.properties?.area_m2) || 0;
    polys.forEach(poly => {
      const ring = poly[0] || [];
      if (ring.length < 3) return;
      let a = 180, b = 90, c = -180, d = -90;
      ring.forEach(([x, y]) => { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; });
      const cx = ring.reduce((t, p) => t + p[0], 0) / ring.length, cy = ring.reduce((t, p) => t + p[1], 0) / ring.length;
      _asZones.push({ ring, box: [a, b, c, d], area: total || (c - a) * (d - b) * 1e10, cx, cy,
        nameN: asNorm(f.properties?.name || "") });
    });
  });
  const get = url => fetch(url).then(r => r.ok ? r.json() : { features: [] }).catch(() => ({ features: [] }));
  _asZonesPromise = Promise.all([get("zones-sgi.geojson"), get("seoul-zones.geojson")]).then(([a, b]) => {
    _asZones = [];
    addFeatures(a); addFeatures(b);
    return _asZones;
  });
  return _asZonesPromise;
}
function asInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// 위치가 들어가는 구역 중 가장 작은 것 (큰 촉진지구 안의 개별 구역을 고르기 위해)
function asFindZone(lat, lng) {
  if (!_asZones) return null;
  let best = null;
  for (const z of _asZones) {
    const [a, b, c, d] = z.box;
    if (lng < a || lng > c || lat < b || lat > d) continue;
    if (z.area > 3e6) continue;   // 300만㎡ 넘는 큰 지구 경계는 제외
    if (asInRing(lng, lat, z.ring) && (!best || z.area < best.area)) best = z;
  }
  return best;
}

// 점이 구역 안에 없을 때: ① 이름이 같은 구역(3km 이내) ② 가장 가까운 구역(400m 이내, 다른 사업지가 안 쓴 것)
function asDistM(lat, lng, z) { return Math.hypot((z.cy - lat) * 111000, (z.cx - lng) * 88000); }
// '수지1'이 '수지12'에 걸리지 않도록 숫자로 끝나면 뒤에 숫자가 이어지지 않는지 확인
function asHasName(hay, needle) {
  let i = hay.indexOf(needle);
  while (i >= 0) {
    const next = hay[i + needle.length] || "";
    if (!(/\d$/.test(needle) && /\d/.test(next))) return true;
    i = hay.indexOf(needle, i + 1);
  }
  return false;
}
function asGuessZone(s, used) {
  if (!_asZones) return null;
  const bare = asNorm(String(s.name || "").replace(/\(.*?\)/g, ""));
  const inner = asNorm((String(s.name || "").match(/\((.*?)\)/) || [])[1] || "");
  let best = null, bd = 1e9;
  for (const z of _asZones) {
    if (!z.nameN || z.area > 3e6) continue;
    if ((bare.length >= 2 && !/^[\d\-]+$/.test(bare) && asHasName(z.nameN, bare)) || (inner.length >= 3 && asHasName(z.nameN, inner))) {
      const d = asDistM(s.lat, s.lng, z);
      if (d < 3000 && d < bd) { best = z; bd = d; }
    }
  }
  if (best) return best;
  for (const z of _asZones) {
    if (z.area > 3e5 || used.has(z)) continue;
    const d = asDistM(s.lat, s.lng, z);
    if (d < 400 && d < bd) { best = z; bd = d; }
  }
  return best;
}

let _asPolys = [];   // 구역도 (가까이 볼 때만 표시)
let _asClusters = [];   // 구·시별 개수 표시 (멀리 볼 때만 표시)

// '수원영통구' → '영통구'처럼 화면에 보일 구·시 이름
function asGroupName(s) {
  const d = String(s.district || "").trim();
  if (!d) return s.province || "기타";
  const m = d.match(/^(수원|성남|고양|용인|안양|안산|부천|청주|천안|전주|포항|창원)(.+구)$/);
  return m ? m[2] : d;
}
async function renderAllSitesMarkers(fit) {
  if (typeof map === "undefined" || !map) return;
  asClearLayer();
  const ours = new Set((typeof sites !== "undefined" ? sites : []).map(s => asNorm(s.name)));
  const list = asFiltered();
  const bounds = new kakao.maps.LatLngBounds();
  await asLoadZones();
  if (!allSitesOn) return;

  // 구역 찾기: 먼저 점이 안에 들어가는 구역, 못 찾은 곳만 추정
  const zoneOf = new Map(), used = new Set();
  list.forEach(s => { const z = asFindZone(s.lat, s.lng); if (z) { zoneOf.set(s, { z, guess: false }); used.add(z); } });
  list.forEach(s => {
    if (zoneOf.has(s)) return;
    const z = asGuessZone(s, used);
    if (z) { zoneOf.set(s, { z, guess: true }); used.add(z); }
  });

  list.forEach(s => {
    const zinfo = zoneOf.get(s);
    // 추정 구역이면 이름표를 구역 가운데로 옮긴다
    const pos = zinfo && zinfo.guess ? new kakao.maps.LatLng(zinfo.z.cy, zinfo.z.cx) : new kakao.maps.LatLng(s.lat, s.lng);
    bounds.extend(pos);
    const y = asYearOf(s);
    const color = asStageColor(s.stage);
    const isOurs = ours.has(asNorm(s.name));

    // 구역도
    const zone = zinfo ? zinfo.z : null;
    if (zone) {
      const poly = new kakao.maps.Polygon({
        path: zone.ring.map(([x, yy]) => new kakao.maps.LatLng(yy, x)),
        strokeWeight: isOurs ? 4 : 2.5, strokeColor: color, strokeOpacity: 1,
        strokeStyle: zinfo.guess ? "shortdash" : "solid",
        fillColor: color, fillOpacity: zinfo.guess ? 0.2 : 0.32, zIndex: 0,
      });
      kakao.maps.event.addListener(poly, "click", () => showAllSitePopup(s, pos, zone));
      _asPolys.push(poly);
    }

    // 이름표 (가까이: 이름 + 단계 상자 / 멀리: 점)
    const el = document.createElement("div");
    el.className = "as-pin" + (isOurs ? " ours" : "");
    el.innerHTML = `<i style="background:${color}"></i>
      <div class="as-tag"><b style="background:${color}">${esc(s.name)}${y ? ` <em>${String(y).slice(2)}년</em>` : ""}</b><small>${esc(asStageKey(s.stage) === "기타" ? (s.stage || "-") : asStageKey(s.stage))}</small></div>`;
    el.addEventListener("click", ev => { ev.stopPropagation(); showAllSitePopup(s, pos, zone); });
    const ov = new kakao.maps.CustomOverlay({ position: pos, content: el, xAnchor: 0.5, yAnchor: 0.5, zIndex: 1 });
    ov.setMap(map);
    allSitesLayer.push(ov);
  });
  // 구·시별 개수 상자
  const groups = {};
  list.forEach(s => {
    const k = (s.province || "") + "|" + asGroupName(s);
    (groups[k] = groups[k] || { name: asGroupName(s), items: [] }).items.push(s);
  });
  Object.values(groups).forEach(g => {
    const lat = g.items.reduce((t, s) => t + s.lat, 0) / g.items.length;
    const lng = g.items.reduce((t, s) => t + s.lng, 0) / g.items.length;
    const el = document.createElement("div");
    el.className = "as-cluster";
    el.innerHTML = `<b>${esc(g.name)}</b><span>${g.items.length}</span>`;
    el.addEventListener("click", ev => {
      ev.stopPropagation();
      const bb = new kakao.maps.LatLngBounds();
      g.items.forEach(s => bb.extend(new kakao.maps.LatLng(s.lat, s.lng)));
      map.setBounds(bb, 60, 60, 60, 60);
      if (map.getLevel() > 8) map.setLevel(8);
    });
    _asClusters.push(new kakao.maps.CustomOverlay({ position: new kakao.maps.LatLng(lat, lng), content: el, xAnchor: 0.5, yAnchor: 0.5, zIndex: 5 }));
  });

  asUpdateLabelZoom();
  if (fit && list.length) map.setBounds(bounds, 40, 40, 40, 40);
}

// 확대 정도에 따라: 가까이(레벨 6 이하) 구역도+이름표 / 중간(7~8) 점 / 멀리(9 이상) 구·시별 개수
function asUpdateLabelZoom() {
  if (typeof map === "undefined" || !map) return;
  const lv = map.getLevel();
  const far = lv > 6, cluster = lv >= 9;
  document.body.classList.toggle("as-zoom-far", far);
  document.body.classList.toggle("as-zoom-cluster", cluster && allSitesOn);
  _asPolys.forEach(p => p.setMap(!far && allSitesOn ? map : null));
  _asClusters.forEach(c => c.setMap(cluster && allSitesOn ? map : null));
}
(function waitMapForZoom() {
  if (typeof map !== "undefined" && map && kakao?.maps?.event) {
    kakao.maps.event.addListener(map, "zoom_changed", asUpdateLabelZoom);
  } else setTimeout(waitMapForZoom, 800);
})();

function showAllSitePopup(s, pos, zone) {
  if (allSitesPopup) { allSitesPopup.setMap(null); allSitesPopup = null; }
  const wrap = document.getElementById("mapWrap");
  let el = document.getElementById("asInfo");
  if (!el) { el = document.createElement("div"); el.id = "asInfo"; el.className = "as-info"; wrap.appendChild(el); }
  const row = (k, v) => v ? `<tr><th>${k}</th><td>${v}</td></tr>` : "";
  const num = v => (v === "" || v == null) ? "" : Number(v).toLocaleString("ko-KR");
  const color = asStageColor(s.stage);
  const units = s.units ? `${num(s.units)}세대` + (s.saleUnits || s.rentUnits ? ` <small>(분양 ${num(s.saleUnits) || "-"} · 임대 ${num(s.rentUnits) || "-"})</small>` : "") : "";
  const curIdx = ALLSITES_TIMELINE.findIndex(t => asStageKey(s.stage) === t[2] || String(s.stage || "").includes(t[2]));
  const hasDates = ALLSITES_TIMELINE.some(t => s[t[1]]);
  const q = encodeURIComponent([s.district, s.name.replace(/\(.*?\)/g, "")].filter(Boolean).join(" "));
  el.innerHTML = `
    <div class="as-info-head">
      <div><b>${esc(s.name)}</b><span>${esc([s.province, s.district, s.dong].filter(Boolean).join(" "))}</span></div>
      <button class="as-info-x" title="닫기">✕</button>
    </div>
    <div class="as-info-badges">
      <em style="background:${color}">${esc(asStageKey(s.stage) === "기타" ? (s.stage || "단계 미상") : asStageKey(s.stage))}</em>
      ${s.bizType ? `<em class="lt">${esc(s.bizType)}</em>` : ""}
      ${s.jaechok ? `<em class="lt">재정비촉진지구</em>` : ""}
      ${s.isNew ? `<em style="background:#db2777">신규 ${esc(s.isNew)}</em>` : ""}
      ${zone ? "" : `<em class="lt warn">구역도 없음</em>`}
    </div>
    <h5>사업 정보</h5>
    <table>
      ${row("사업방법", esc(s.method))}
      ${row("공급세대", units)}
      ${row("기존가구수", s.oldHouseholds ? num(s.oldHouseholds) + "가구" : "")}
      ${row("구역면적", zone && zone.area && zone.area < 3e6 ? `${num(Math.round(zone.area))}㎡ <small>(${num(Math.round(zone.area / 3.3058))}평, 경계 기준)</small>` : "")}
      ${row("선정시공사", esc(s.builder))}
      ${row("시공사선정 예정", esc(s.orderYearText || (s.orderYear ? s.orderYear + "년" : "")))}
      ${row("주소", esc(s.address))}
      ${row("비고", esc(s.note))}
    </table>
    <h5>진행현황</h5>
    ${hasDates || curIdx >= 0 ? `<ol class="as-tl">
      ${ALLSITES_TIMELINE.map(([label, key], i) => {
        const done = !!s[key] || (curIdx >= 0 && i < curIdx);
        const cur = i === curIdx;
        return `<li class="${cur ? "cur" : done ? "done" : ""}"><i></i><span>${label}</span><time>${esc(s[key] || (cur ? "진행 중" : ""))}</time></li>`;
      }).join("")}
    </ol>` : `<p class="as-hint">진행 날짜 정보가 없습니다.</p>`}
    ${!hasDates && s.province !== "서울특별시" ? `<p class="as-hint">경기·인천은 공공데이터에 단계별 날짜가 없어 현재 단계만 표시돼요.</p>` : ""}
    <h5>고시·공고 / 뉴스</h5>
    <div class="as-links">
      <a href="https://search.naver.com/search.naver?where=news&sort=1&query=${q}" target="_blank" rel="noopener noreferrer">📰 최신 뉴스</a>
      <a href="https://search.naver.com/search.naver?query=${q}%20%EA%B3%A0%EC%8B%9C" target="_blank" rel="noopener noreferrer">📋 고시·공고 검색</a>
      <a href="https://www.eum.go.kr/web/gs/gv/gvGosiList.jsp" target="_blank" rel="noopener noreferrer">🗺 토지이음 고시정보</a>
      ${s.province === "서울특별시" ? `<a href="https://cleanup.seoul.go.kr/" target="_blank" rel="noopener noreferrer">🏢 정비사업 정보몽땅</a>` : ""}
    </div>
    ${isAdmin ? `<div class="as-pop-act"></div>` : ""}
    <p class="as-info-src">출처: 서울시 정비사업 추진현황·국토교통부 도시정비사업 통합 데이터 (공공데이터, 참고용)</p>`;
  el.querySelector(".as-info-x").addEventListener("click", () => el.remove());
  asRenderPopupActions(el.querySelector(".as-pop-act"), s, zone);
}

// ---- 팝업 버튼: 내 현장으로 추가 / 내 현장에 구역도 넣기 / 내 현장 열기 ----
function asRenderPopupActions(box, s, zone) {
  if (!box) return;
  const mine = (typeof sites !== "undefined" ? sites : []).find(x => asNorm(x.name) === asNorm(s.name));
  const ring = zone ? zone.ring.map(([x, y]) => [Number(y.toFixed(6)), Number(x.toFixed(6))]) : [];
  const btn = (cls, label) => `<button class="${cls}">${label}</button>`;
  if (mine) {
    box.innerHTML = (ring.length > 2 && !(mine.boundary && mine.boundary.length > 2) ? btn("as-act-bnd", "내 현장에 구역도 넣기") : "") + btn("as-act-open", "내 현장 열기");
  } else {
    box.innerHTML = btn("as-act-add", "내 현장으로 추가") + (ring.length > 2 ? "" : `<small>구역도 없이 위치만 추가돼요</small>`);
  }
  box.querySelector(".as-act-add")?.addEventListener("click", () => {
    if (!confirm(`'${s.name}'을(를) 내 현장(모니터링 단계)으로 추가할까요?` + (ring.length > 2 ? "\n구역도도 함께 들어갑니다." : ""))) return;
    const site = {
      id: uid(), labelOffset: { x: 0, y: -34 },
      name: s.name, city: s.province || "", district: s.district || "", dong: s.dong || "", office: "",
      pipelineStage: "모니터링", stage: s.stage || "", status: s.bizType || "", bizType: s.bizType || "",
      newUnits: s.units || "", address: s.address || "", lat: s.lat, lng: s.lng,
      boundary: ring.length > 2 ? ring : [],
      note: "전체사업지에서 추가" + (s.note ? ` (${s.note})` : ""),
      updatedAt: new Date().toISOString(),
    };
    sites.push(site);
    persist();
    asGoToMySite(site.id);
  });
  box.querySelector(".as-act-bnd")?.addEventListener("click", () => {
    if (!confirm(`내 현장 '${mine.name}'에 이 구역도를 넣을까요?`)) return;
    mine.boundary = ring; mine.updatedAt = new Date().toISOString();
    persist();
    asGoToMySite(mine.id);
  });
  box.querySelector(".as-act-open")?.addEventListener("click", () => asGoToMySite(mine.id));
}
// 전체사업지를 끄고 내 현장 화면에서 그 현장을 열어 구역도에 맞춰 확대
function asGoToMySite(id) {
  if (allSitesOn) toggleAllSites();
  if (typeof refreshAll === "function") refreshAll();
  openSiteDetail(id);
  const site = sites.find(x => x.id === id);
  if (site && map) {
    const bb = new kakao.maps.LatLngBounds();
    (site.boundary && site.boundary.length > 2 ? site.boundary : [[site.lat, site.lng]])
      .forEach(([la, ln]) => bb.extend(new kakao.maps.LatLng(la, ln)));
    setTimeout(() => map.setBounds(bb, 80, 80, 80, 80), 150);
  }
}

// ---- 엑셀 양식 / 올리기 ----
function downloadAllSitesTemplate() {
  const head = ALLSITES_COLUMNS.map(c => c[1]);
  const sample = ["예시) 홍길동1구역", "서울특별시", "성북구", "길동", "재개발", "조합설립인가", "2024", "2027 상반기", "", "1200", "서울 성북구 길동 123", "", "", "예시 행은 지우고 쓰세요"];
  const ws = XLSX.utils.aoa_to_sheet([head, sample]);
  ws["!cols"] = head.map(h => ({ wch: Math.max(10, h.length * 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "전체사업지");
  XLSX.writeFile(wb, "전체사업지_양식.xlsx");
}

async function uploadAllSitesExcel(file) {
  if (!isAdmin) return;
  let rows;
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
  } catch (e) { alert("엑셀을 읽지 못했습니다: " + e.message); return; }

  const list = rows.map(r => {
    const s = {};
    ALLSITES_COLUMNS.forEach(([k, label]) => {
      let v = r[label] ?? "";
      if (k.startsWith("d") && typeof v === "number" && v > 20000) v = new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
      s[k] = String(v).trim();
    });
    if (!s.name || s.name.startsWith("예시)")) return null;
    s.zoneYear = asParseYear(r["구역지정연도"]);
    s.orderYear = asParseYear(r["시공사선정예정연도"]);
    const la = parseFloat(s.lat), ln = parseFloat(s.lng);
    s.lat = isFinite(la) ? la : null; s.lng = isFinite(ln) ? ln : null;
    return s;
  }).filter(Boolean);

  if (!list.length) { alert("읽을 사업지가 없습니다. 첫 줄 머리글이 양식과 같은지 확인해 주세요.\n(필수: 사업지명)"); return; }
  if (!confirm(`${list.length}곳을 읽었습니다. 기존 전체사업지 목록을 이 엑셀로 바꿀까요?\n(우리 현장 데이터는 바뀌지 않습니다)`)) return;

  const panel = document.getElementById("allSitesPanel");
  const status = document.createElement("div");
  status.className = "as-progress";
  panel?.appendChild(status);

  // 위치 찾기: ① 이전 목록에 같은 이름+주소가 있으면 재사용 ② 주소 검색 ③ '시군구 사업지명' 장소 검색
  const prev = new Map(allSites.filter(s => s.lat != null).map(s => [s.name + "|" + s.address, s]));
  const geocoder = new kakao.maps.services.Geocoder();
  const places = new kakao.maps.services.Places();
  const addrSearch = q => new Promise(res => geocoder.addressSearch(q, (r, st) => res(st === kakao.maps.services.Status.OK ? r[0] : null)));
  const kwSearch = q => new Promise(res => places.keywordSearch(q, (r, st) => res(st === kakao.maps.services.Status.OK ? r[0] : null)));
  const missing = [];

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    status.textContent = `위치 찾는 중… ${i + 1} / ${list.length}`;
    if (s.lat != null && s.lng != null) continue;
    const p = prev.get(s.name + "|" + s.address);
    if (p) { s.lat = p.lat; s.lng = p.lng; continue; }
    let hit = null;
    if (s.address) hit = await addrSearch(s.address);
    const bare = s.name.replace(/\(.*?\)/g, "").trim();
    const inner = (s.name.match(/\((.*?)\)/) || [])[1];
    if (!hit && !/^[\d\-\s]+$/.test(bare)) hit = await kwSearch([s.district, bare].filter(Boolean).join(" "));
    if (!hit && inner) hit = await kwSearch([s.district, inner].filter(Boolean).join(" "));
    if (!hit && s.dong) hit = await addrSearch([s.province, s.district, s.dong].filter(Boolean).join(" "));
    if (hit) { s.lat = Number(hit.y); s.lng = Number(hit.x); s.approx = !s.address; }
    else missing.push(s.name);
    await new Promise(r => setTimeout(r, 120));   // 카카오 검색 과부하 방지
  }

  allSites = list;
  allSitesMeta = { updatedAt: new Date().toISOString(), total: list.length, missing };
  status.textContent = "저장 중…";
  try { await saveAllSites(); }
  catch (e) { alert("저장 실패: " + e.message); status.remove(); return; }
  status.remove();
  _allSitesLoaded = true;
  renderAllSitesPanel();
  renderAllSitesMarkers(true);
  alert(`전체사업지 ${list.length}곳 저장 완료` + (missing.length ? `\n위치를 찾지 못한 곳 ${missing.length}곳: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " …" : ""}` : ""));
}

// ---- 스타일 ----
function asInjectStyle() {
  if (document.getElementById("allsites-style")) return;
  const st = document.createElement("style");
  st.id = "allsites-style";
  st.textContent = `
    .region-btn.allsites-btn{margin-left:4px;border-color:#fecaca;color:#b91c1c;}
    .region-btn.allsites-btn.active{background:#b91c1c;color:#fff;}
    .as-panel{position:absolute;left:16px;bottom:16px;z-index:25;width:330px;max-height:calc(100% - 32px);overflow:auto;
      background:#fff;border-radius:10px;box-shadow:var(--shadow);padding:12px 14px;font-size:12px;color:var(--navy-950);}
    .as-head{display:flex;align-items:center;gap:8px;margin-bottom:10px;}
    .as-head b{font-size:14px;}
    .as-count{flex:1;color:var(--slate-500);font-size:11.5px;}
    .as-x{border:none;background:none;cursor:pointer;color:var(--slate-500);font-size:13px;}
    .as-row{display:flex;align-items:center;gap:8px;margin-bottom:8px;}
    .as-lbl{font-size:11px;color:var(--slate-500);font-weight:700;white-space:nowrap;}
    .as-seg{display:flex;border:1px solid var(--slate-300);border-radius:6px;overflow:hidden;}
    .as-seg button{border:none;background:#fff;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;color:var(--navy-950);}
    .as-seg button.on{background:var(--navy-900);color:#fff;}
    .as-chips{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;}
    .as-chips button{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--slate-300);background:#fff;border-radius:999px;
      padding:4px 9px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;color:var(--navy-950);}
    .as-chips button.on{border-color:var(--navy-900);background:var(--navy-900);color:#fff;}
    .as-chips em{font-style:normal;font-weight:600;opacity:.7;}
    .as-chips i,.as-legend i{display:inline-block;width:9px;height:9px;border-radius:50%;}
    .as-legend{display:flex;flex-wrap:wrap;gap:8px;font-size:10.5px;color:var(--slate-500);margin-bottom:6px;}
    .as-legend span{display:inline-flex;align-items:center;gap:3px;}
    .as-legend i.ours{background:#fff;border:2px solid #1e293b;}
    .as-hint{color:var(--slate-500);background:#f8fafc;border-radius:6px;padding:6px 8px;margin:0 0 8px;line-height:1.5;}
    .as-empty{color:var(--slate-500);line-height:1.6;margin:4px 0 8px;}
    .as-warn{color:#b45309;background:#fffbeb;border-radius:6px;padding:6px 8px;margin:6px 0;line-height:1.5;cursor:help;}
    .as-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;color:var(--slate-500);font-size:11px;}
    .as-admin{display:flex;gap:5px;}
    .as-admin button{border:1px solid var(--slate-300);background:#fff;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;}
    .as-admin .as-up{background:var(--navy-900);color:#fff;border-color:var(--navy-900);}
    .as-progress{margin-top:8px;padding:6px 8px;background:#eef3ff;border-radius:6px;color:var(--accent);font-weight:700;}
    .as-ver{margin-top:6px;font-size:10px;color:var(--slate-300);text-align:right;}
    .as-pin{position:relative;cursor:pointer;display:flex;flex-direction:column;align-items:center;}
    .as-pin > i{display:none;width:10px;height:10px;border-radius:50%;border:1.5px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.25);}
    .as-pin.ours > i{width:12px;height:12px;border:2.5px solid #1e293b;}
    .as-tag{display:flex;flex-direction:column;align-items:center;border-radius:5px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.25);
      font-family:inherit;white-space:nowrap;}
    .as-tag b{color:#fff;font-size:12px;font-weight:800;padding:3px 8px;width:100%;text-align:center;box-sizing:border-box;}
    .as-tag b em{font-style:normal;font-weight:600;opacity:.85;font-size:10.5px;}
    .as-tag small{background:#fff;color:#1e293b;font-size:11px;font-weight:600;padding:2px 8px;width:100%;text-align:center;box-sizing:border-box;}
    .as-pin.ours .as-tag{outline:2.5px solid #1e293b;}
    .as-pin:hover{z-index:10;}
    body.as-zoom-far .as-pin > i{display:block;}
    body.as-zoom-far .as-pin .as-tag{display:none;position:absolute;bottom:14px;}
    body.as-zoom-far .as-pin:hover .as-tag{display:flex;}
    body.as-zoom-cluster .as-pin{display:none;}
    .as-cluster{display:flex;flex-direction:column;align-items:center;border-radius:6px;overflow:hidden;cursor:pointer;
      box-shadow:0 2px 6px rgba(0,0,0,.3);font-family:inherit;min-width:44px;}
    .as-cluster b{background:#fff;color:#111827;font-size:12px;font-weight:700;padding:3px 8px;white-space:nowrap;width:100%;text-align:center;box-sizing:border-box;}
    .as-cluster span{background:#1f2937;color:#fff;font-size:13px;font-weight:800;padding:2px 8px;width:100%;text-align:center;box-sizing:border-box;}
    .as-cluster:hover{transform:scale(1.06);}
    .as-pop{background:#fff;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.18);padding:10px 12px;min-width:240px;max-width:300px;font-size:12px;}
    .as-sync{margin:6px 0;font-size:11px;color:#334155;background:#f0fdf4;border-radius:6px;padding:6px 8px;}
    .as-sync summary{cursor:pointer;font-weight:700;color:#15803d;}
    .as-sync div{padding:2px 0;}
    .as-info{position:absolute;top:16px;right:200px;z-index:30;width:340px;max-height:calc(100% - 90px);overflow:auto;background:#fff;
      border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:14px 16px;font-size:12.5px;color:#1e293b;}
    .as-info-head{display:flex;justify-content:space-between;gap:8px;}
    .as-info-head b{display:block;font-size:16px;color:var(--navy-950);}
    .as-info-head span{font-size:11.5px;color:var(--slate-500);}
    .as-info-x{border:none;background:none;cursor:pointer;color:var(--slate-500);font-size:14px;align-self:flex-start;}
    .as-info-badges{display:flex;flex-wrap:wrap;gap:5px;margin:8px 0 4px;}
    .as-info-badges em{font-style:normal;color:#fff;font-size:11px;font-weight:700;border-radius:999px;padding:2px 9px;}
    .as-info-badges em.lt{background:var(--slate-100);color:#334155;}
    .as-info-badges em.warn{background:#fffbeb;color:#b45309;}
    .as-info h5{margin:14px 0 6px;font-size:12.5px;color:var(--navy-950);border-bottom:1px solid var(--slate-100);padding-bottom:4px;}
    .as-info table{border-collapse:collapse;width:100%;}
    .as-info th{text-align:left;color:var(--slate-500);font-weight:600;padding:4px 10px 4px 0;white-space:nowrap;vertical-align:top;width:92px;}
    .as-info td{padding:4px 0;word-break:keep-all;}
    .as-info td small{color:var(--slate-500);}
    .as-tl{list-style:none;margin:0;padding:0 0 0 4px;}
    .as-tl li{position:relative;display:flex;align-items:center;gap:8px;padding:4px 0 4px 16px;color:var(--slate-300);}
    .as-tl li::before{content:"";position:absolute;left:4px;top:0;bottom:0;width:2px;background:var(--slate-100);}
    .as-tl li:first-child::before{top:50%;} .as-tl li:last-child::before{bottom:50%;}
    .as-tl li i{position:absolute;left:0;width:10px;height:10px;border-radius:50%;background:#e2e8f0;border:2px solid #fff;box-shadow:0 0 0 1px #cbd5e1;}
    .as-tl li span{flex:1;font-weight:600;}
    .as-tl li time{font-size:11.5px;}
    .as-tl li.done{color:#334155;} .as-tl li.done i{background:#64748b;box-shadow:0 0 0 1px #64748b;}
    .as-tl li.cur{color:var(--navy-950);} .as-tl li.cur span{font-weight:800;}
    .as-tl li.cur i{background:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,.25);}
    .as-tl li.cur time{color:#dc2626;font-weight:700;}
    .as-links{display:grid;grid-template-columns:1fr 1fr;gap:6px;}
    .as-links a{display:block;border:1px solid var(--slate-300);border-radius:6px;padding:6px 8px;color:var(--navy-950);text-decoration:none;font-size:11.5px;font-weight:600;}
    .as-links a:hover{background:#eef3ff;border-color:var(--accent);}
    .as-info-src{margin:10px 0 0;font-size:10px;color:var(--slate-300);}
    .as-pop-act{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid var(--slate-100);}
    .as-pop-act button{border:none;background:var(--navy-900);color:#fff;border-radius:6px;padding:6px 10px;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;}
    .as-pop-act button.as-act-open{background:#fff;color:var(--navy-900);border:1px solid var(--slate-300);}
    .as-pop-act small{color:var(--slate-500);font-size:10.5px;}
    .as-pop-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;}
    .as-pop-head b{font-size:13.5px;color:var(--navy-950);}
    .as-pop-head button{border:none;background:none;cursor:pointer;color:var(--slate-500);}
    .as-pop table{border-collapse:collapse;width:100%;}
    .as-pop th{text-align:left;color:var(--slate-500);font-weight:600;padding:3px 8px 3px 0;white-space:nowrap;vertical-align:top;}
    .as-pop td{padding:3px 0;color:#1e293b;word-break:keep-all;}
  `;
  document.head.appendChild(st);
}
