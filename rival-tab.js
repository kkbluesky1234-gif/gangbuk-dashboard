/* =========================================================
   타사활동 탭 — rival-tab.js
   - 위: 자동 수집 (AI가 기사를 읽고 '이 현장에서 실제 활동 중'인 타사만 표시)
         → GitHub Actions(scripts/rival_scan.py)가 매일 아침 Firebase "dashboard/rival_auto_v1"에 저장
   - 아래: 직접 입력한 타사활동내역 (site.rivalNotes, 저장은 persist())
   app.js의 전역(sites, isAdmin, esc, persist, todayStr, db)을 사용하므로 app.js 뒤에 로드한다.
   ========================================================= */
const RIVAL_TAB_VERSION = "2026-12-03 v1";

const RIVAL_TYPES = ["홍보관", "OS요원", "설명회", "선물·식사", "현수막·전단", "조합 접촉", "입찰 준비", "기타"];
const RIVAL_COMMON_COMPANIES = [
  "현대건설", "삼성물산", "GS건설", "DL이앤씨", "대우건설", "롯데건설", "HDC현대산업개발",
  "SK에코플랜트", "현대엔지니어링", "호반건설", "한화 건설부문", "두산건설", "코오롱글로벌",
  "쌍용건설", "동부건설", "금호건설", "계룡건설", "태영건설", "서희건설", "효성중공업",
];
const RIVAL_STATUS_COLOR = { "선정": "#dc2626", "입찰참여": "#ea580c", "현설참석": "#2f6fed", "홍보·영업": "#7c3aed", "참여의향": "#0d9488" };

// ---- 자동 수집 결과 불러오기 (5분 캐시) ----
let _rivalAuto = null, _rivalAutoAt = 0, _rivalAutoPromise = null;
function loadRivalAuto(force) {
  if (!force && _rivalAuto && Date.now() - _rivalAutoAt < 5 * 60 * 1000) return Promise.resolve(_rivalAuto);
  if (_rivalAutoPromise) return _rivalAutoPromise;
  _rivalAutoPromise = db.collection("dashboard").doc("rival_auto_v1").get()
    .then(snap => {
      let data = { sites: {} };
      if (snap.exists) { try { data = JSON.parse(snap.data().data || "{}"); } catch (e) { } }
      _rivalAuto = data; _rivalAutoAt = Date.now();
      return data;
    })
    .catch(e => { console.warn("타사 자동수집 결과 불러오기 실패", e); return _rivalAuto || { sites: {}, failed: true }; })
    .finally(() => { _rivalAutoPromise = null; });
  return _rivalAutoPromise;
}

function rivalInjectStyle() {
  if (document.getElementById("rival-tab-style")) return;
  const st = document.createElement("style");
  st.id = "rival-tab-style";
  st.textContent = `
    /* 탭이 7개라 좁은 화면에서 옆으로 넘겨 볼 수 있게 */
    .detail-tabs{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:thin;}
    .detail-tabs .dtab{white-space:nowrap;flex:0 0 auto;padding:8px 8px;}
    .rv-hint{font-size:11px;color:var(--slate-500);margin:0 0 10px;line-height:1.5;}
    .rv-chips{display:flex;flex-wrap:wrap;gap:6px;}
    .rv-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--slate-300);background:#fff;
      border-radius:999px;padding:5px 11px;font-size:12px;font-weight:700;color:var(--navy-950);cursor:pointer;font-family:inherit;}
    .rv-chip:hover,.rv-chip.on{border-color:var(--accent);background:#eef3ff;}
    .rv-badge{font-size:10px;font-weight:700;color:#fff;border-radius:999px;padding:1px 7px;}
    .rv-detail{margin-top:10px;border:1px solid var(--slate-100);background:#f8fafc;border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.6;}
    .rv-detail .rv-sum{font-weight:600;color:var(--navy-950);margin-bottom:6px;}
    .rv-detail a{display:block;color:var(--accent);text-decoration:none;font-size:11.5px;padding:2px 0;}
    .rv-detail a:hover{text-decoration:underline;}
    .rv-detail .rv-src{color:var(--slate-500);margin-left:4px;}
    .rv-summary-line{font-size:11.5px;color:var(--slate-500);margin-bottom:8px;}
    .rv-summary-line b{color:var(--navy-950);}
    .rv-item{border-bottom:1px solid var(--slate-100);padding:8px 0;font-size:12px;cursor:pointer;}
    .rv-item-row{display:flex;align-items:center;gap:6px;}
    .rv-item .t-date{color:var(--accent);font-weight:700;white-space:nowrap;}
    .rv-co{font-weight:800;color:var(--navy-950);white-space:nowrap;}
    .rv-type{font-size:10.5px;background:var(--slate-100);color:var(--slate-500);border-radius:4px;padding:1px 6px;white-space:nowrap;}
    .rv-prev{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#334155;}
    .rv-item .t-del{background:none;border:none;color:var(--slate-300);cursor:pointer;font-size:12px;}
    .rv-item .t-del:hover{color:var(--danger);}
    .rv-full{display:none;margin-top:6px;padding:8px 10px;background:#f8fafc;border-radius:6px;white-space:pre-wrap;line-height:1.6;color:#1e293b;}
    .rv-item.open .rv-full{display:block;}
    .rv-item.open .rv-prev{visibility:hidden;}
    .rv-form{display:grid;grid-template-columns:120px 1fr 1fr;gap:6px;margin-top:10px;}
    .rv-form input,.rv-form select,.rv-form textarea{border:1px solid var(--slate-300);border-radius:6px;padding:6px 8px;font-size:12px;font-family:inherit;min-width:0;}
    .rv-form select{background:#fff;color:var(--navy-950);}
    .rv-form textarea{grid-column:1 / -1;min-height:56px;resize:vertical;}
    .rv-form .rv-add-row{grid-column:1 / -1;display:flex;justify-content:flex-end;}
  `;
  document.head.appendChild(st);
}

// ---- 탭 그리기 ----
function renderRivalTab(site) {
  rivalInjectStyle();
  const panel = document.querySelector('#siteDetailPanel [data-panel="rival"]');
  if (!panel) return;

  panel.innerHTML = `
    <div class="detail-card">
      <div class="detail-card-head">
        <h4>활동 중인 타사 <span style="font-weight:600;color:var(--slate-500);font-size:11px">· 자동 수집</span></h4>
        <button class="btn btn-outline btn-sm rv-refresh" title="최신 결과 다시 불러오기">새로고침</button>
      </div>
      <p class="rv-hint">AI가 최근 1년 언론 기사를 읽고, 이 현장에서 <b>실제 활동(현설 참석·입찰·홍보 등)이 확인된 회사만</b> 표시합니다. 회사 이름을 누르면 근거 기사가 보입니다.</p>
      <div class="rv-auto"><p class="hint">불러오는 중…</p></div>
    </div>

    <div class="detail-card">
      <div class="detail-card-head"><h4>타사활동내역 <span style="font-weight:600;color:var(--slate-500);font-size:11px">· 직접 입력</span></h4></div>
      <div class="rv-manual"></div>
      ${isAdmin ? `
      <div class="rv-form">
        <input type="date" id="rvDate" value="${todayStr()}">
        <input type="text" id="rvCompany" list="rvCompanyList" placeholder="시공사 (예: GS건설)">
        <select id="rvType">${RIVAL_TYPES.map(t => `<option>${esc(t)}</option>`).join("")}</select>
        <textarea id="rvText" placeholder="활동 내용 (예: 공덕역 인근 홍보관 개관, OS요원 10여 명 조합원 방문)"></textarea>
        <div class="rv-add-row"><button id="rvAdd" class="btn btn-primary btn-sm">추가</button></div>
      </div>
      <datalist id="rvCompanyList"></datalist>` : ""}
      <p style="margin:10px 0 0;font-size:10.5px;color:var(--slate-300);text-align:right">타사활동 버전 ${RIVAL_TAB_VERSION}</p>
    </div>
  `;

  renderRivalManual(site);
  renderRivalAuto(site, false);

  panel.querySelector(".rv-refresh").addEventListener("click", () => renderRivalAuto(site, true));
  panel.querySelector("#rvAdd")?.addEventListener("click", () => {
    const date = panel.querySelector("#rvDate").value;
    const company = panel.querySelector("#rvCompany").value.trim();
    const type = panel.querySelector("#rvType").value;
    const text = panel.querySelector("#rvText").value.trim();
    if (!company) { alert("시공사를 입력하세요."); return; }
    if (!text) { alert("활동 내용을 입력하세요."); return; }
    site.rivalNotes = site.rivalNotes || [];
    site.rivalNotes.push({ id: "r_" + Date.now().toString(36), date, company, type, text, createdAt: new Date().toISOString() });
    site.updatedAt = new Date().toISOString();
    persist();
    panel.querySelector("#rvCompany").value = "";
    panel.querySelector("#rvText").value = "";
    renderRivalManual(site);
  });
}

// ---- 위: 자동 수집 ----
function renderRivalAuto(site, force) {
  const box = document.querySelector('#siteDetailPanel [data-panel="rival"] .rv-auto');
  if (!box) return;
  if (force) box.innerHTML = `<p class="hint">불러오는 중…</p>`;
  loadRivalAuto(force).then(data => {
    if (currentDetailId !== site.id) return;
    const r = (data.sites || {})[site.id];
    const stages = (data.stages || ["중점", "입찰"]).join("·");

    // 직접 입력 칸 회사 목록에도 자동 수집 회사 넣기
    const dl = document.getElementById("rvCompanyList");
    if (dl) {
      const names = [...new Set([...(r?.companies || []).map(c => c.company), ...RIVAL_COMMON_COMPANIES])];
      dl.innerHTML = names.map(n => `<option value="${esc(n)}">`).join("");
    }

    if (data.failed && !r) { box.innerHTML = `<p class="hint">자동 수집 결과를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.</p>`; return; }
    if (!r) {
      box.innerHTML = `<p class="hint">아직 자동 수집 대상이 아닙니다. 파이프라인 단계가 <b>${esc(stages)}</b>인 현장을 평일 아침마다 자동으로 확인합니다.</p>`;
      return;
    }
    const checked = (r.checkedAt || "").slice(0, 10);
    const list = r.companies || [];
    const foot = `<p class="rv-hint" style="margin:10px 0 0">마지막 확인 ${esc(checked || "-")} · 검토한 기사 ${r.articleCount ?? 0}건 · 언론 보도 기준${r.error ? ` · <span style="color:var(--danger)">최근 확인 중 오류</span>` : ""}</p>`;
    if (!list.length) {
      box.innerHTML = `<p class="hint">최근 1년 기사에서 이 현장 활동이 확인된 타사가 없습니다.</p>${foot}`;
      return;
    }
    box.innerHTML = `
      <div class="rv-chips">
        ${list.map((c, i) => `<button class="rv-chip" data-i="${i}">${esc(c.company)}
          ${c.status ? `<span class="rv-badge" style="background:${RIVAL_STATUS_COLOR[c.status] || "#64748b"}">${esc(c.status)}</span>` : ""}</button>`).join("")}
      </div>
      <div class="rv-detail" style="display:none"></div>
      ${foot}`;
    const detail = box.querySelector(".rv-detail");
    box.querySelectorAll(".rv-chip").forEach(btn => btn.addEventListener("click", () => {
      const on = btn.classList.contains("on");
      box.querySelectorAll(".rv-chip").forEach(b => b.classList.remove("on"));
      if (on) { detail.style.display = "none"; return; }
      btn.classList.add("on");
      const c = list[Number(btn.dataset.i)];
      detail.innerHTML = `
        <div class="rv-sum">${esc(c.summary || "")}${c.lastDate ? ` <span style="color:var(--slate-500);font-weight:500">(${esc(c.lastDate)})</span>` : ""}</div>
        ${(c.articles || []).map(a => /^https?:\/\//.test(a.url || "")
          ? `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">📰 ${esc(a.date || "")} ${esc(a.title || "기사")}${a.source ? `<span class="rv-src">${esc(a.source)}</span>` : ""}</a>`
          : `<div style="font-size:11.5px">📰 ${esc(a.date || "")} ${esc(a.title || "")}</div>`).join("")}`;
      detail.style.display = "block";
    }));
  });
}

// ---- 아래: 직접 입력 ----
function renderRivalManual(site) {
  const box = document.querySelector('#siteDetailPanel [data-panel="rival"] .rv-manual');
  if (!box) return;
  const notes = (site.rivalNotes || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  if (!notes.length) { box.innerHTML = `<p class="hint">등록된 타사활동이 없습니다.</p>`; return; }

  const byCo = {};
  notes.forEach(n => { byCo[n.company] = (byCo[n.company] || 0) + 1; });
  const summary = Object.entries(byCo).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<b>${esc(k)}</b> ${v}건`).join(" · ");

  box.innerHTML = `<div class="rv-summary-line">회사별: ${summary}</div>` + notes.map((n, i) => `
    <div class="rv-item" data-i="${i}">
      <div class="rv-item-row">
        <span class="t-date">${esc(n.date || "")}</span>
        <span class="rv-co">${esc(n.company || "")}</span>
        ${n.type ? `<span class="rv-type">${esc(n.type)}</span>` : ""}
        <span class="rv-prev">${esc(n.text || "")}</span>
        ${isAdmin ? `<button class="t-del" title="삭제">✕</button>` : ""}
      </div>
      <div class="rv-full">${esc(n.text || "")}</div>
    </div>`).join("");

  box.querySelectorAll(".rv-item").forEach(el => {
    el.addEventListener("click", e => {
      if (e.target.closest(".t-del")) return;
      el.classList.toggle("open");
    });
    el.querySelector(".t-del")?.addEventListener("click", () => {
      const n = notes[Number(el.dataset.i)];
      if (!confirm(`${n.date || ""} ${n.company || ""} 활동 기록을 삭제할까요?`)) return;
      site.rivalNotes = (site.rivalNotes || []).filter(x => x !== n);
      site.updatedAt = new Date().toISOString();
      persist();
      renderRivalManual(site);
    });
  });
}
