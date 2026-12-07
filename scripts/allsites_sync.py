# -*- coding: utf-8 -*-
"""
전체사업지 자동 갱신 — scripts/allsites_sync.py

GitHub Actions가 매주 월요일 아침 실행한다. (.github/workflows/allsites-sync.yml)
 1) 공공데이터포털 오픈API에서 최신 정비사업 목록을 받는다.
    - 국토교통부_전국 도시정비사업 통합 데이터 (15160169) → 서울·경기·인천
    - 서울특별시_도시정비사업 통계 (15097425) → 서울 상세(주소·단계·날짜 등, 있으면 사용)
 2) Firebase "dashboard/allsites_v1"(대시보드 [전체사업지] 목록)과 합친다.
    - 같은 사업지(시도+이름)는 단계·세대수·날짜만 새 값으로 바꾸고,
      JOO가 넣은 값(시공사선정예정연도·선정시공사·비고·위치)은 그대로 둔다.
    - 새 사업지는 추가하고 카카오 지도 검색으로 위치를 찾는다.
    - 착공 단계로 넘어간 곳은 목록에서 뺀다(시공사선정예정연도를 넣어 둔 곳은 남김).
 3) 바뀐 내용(단계 변경·신규·제외)을 기록해 대시보드 패널에 보여준다.

필요한 GitHub 비밀값:
  DATA_GO_KR_KEY  : 공공데이터포털 일반 인증키(Decoding)  — 두 데이터 모두 '활용신청' 필요
  KAKAO_REST_KEY  : 카카오 REST API 키 (위치 찾기)
"""
import json, os, re, sys, time
from datetime import datetime, timedelta, timezone
import requests

KST = timezone(timedelta(hours=9))
DATA_KEY = os.environ.get("DATA_GO_KR_KEY", "").strip()
KAKAO_KEY = os.environ.get("KAKAO_REST_KEY", "").strip()
FB_PROJECT = "gangbuk-dashboard"
FB_API_KEY = "AIzaSyAALBGvYfAZTDsvsbuuTGY4cuDmvrJKYmI"   # firebase-init.js와 같은 공개값
FS_BASE = f"https://firestore.googleapis.com/v1/projects/{FB_PROJECT}/databases/(default)/documents"
DOC = "dashboard/allsites_v1"
PROVINCES = ["서울특별시", "경기도", "인천광역시"]

DATE_KEYS = [  # (대시보드 칸, 원본 열 이름에 들어가는 말)
    ("dZone", ["구역지정"]), ("dCommittee", ["추진위"]), ("dUnion", ["조합설립"]),
    ("dReview", ["건축심의"]), ("dPermit", ["사업시행"]), ("dMgmt", ["관리처분"]),
    ("dMove", ["이주"]), ("dStart", ["착공"]),
]


def log(*a): print(*a, flush=True)


DATE_WORDS = ("일", "최초", "변경", "인가일", "지정일")


# ───────── 공통 ─────────
def norm(n):
    return re.sub(r"\s|\(.*?\)|재개발|재건축|정비|사업|구역|지구|주택|일대", "", str(n or ""))


def stage_of(v):
    s = re.sub(r"^\d+\)", "", str(v or "")).strip()
    for k, out in [("착공", "착공"), ("준공", "착공"), ("이주", "관리처분인가"), ("관리처분", "관리처분인가"),
                   ("사업시행자", "사업시행자지정"), ("사업시행", "사업시행인가"), ("건축심의", "건축심의"),
                   ("조합", "조합설립"), ("추진위", "추진위"), ("구역지정", "구역지정"), ("정비구역", "구역지정")]:
        if k in s: return out
    return s


def ymd(v):
    s = str(v or "").strip()
    m = re.search(r"(19|20)\d{2}[-./]?\d{1,2}[-./]?\d{1,2}", s)
    if not m: return ""
    d = re.sub(r"\D", "", m.group(0))
    if len(d) == 8: return f"{d[:4]}-{d[4:6]}-{d[6:]}"
    parts = re.split(r"[-./]", m.group(0))
    return f"{parts[0]}-{int(parts[1]):02d}-{int(parts[2]):02d}" if len(parts) == 3 else ""


def pick(rec, *words, exclude=()):
    """열 이름에 words가 모두 들어간 첫 값 (열 이름이 데이터 버전마다 조금씩 달라서)"""
    for k, v in rec.items():
        if all(w in k for w in words) and not any(x in k for x in exclude):
            return v
    return ""


def num(v):
    s = re.sub(r"[^\d]", "", str(v or ""))
    return s if s and s != "0" else ""


# ───────── 공공데이터포털 (odcloud) ─────────
def odcloud_rows(ns):
    """파일데이터 자동변환 API: 최신 버전 경로를 찾아 전체 행을 받는다"""
    doc = requests.get(f"https://infuser.odcloud.kr/oas/docs?namespace={ns}/v1", timeout=30).json()
    paths = list((doc.get("paths") or {}).items())
    if not paths: raise RuntimeError(f"{ns}: API 경로를 찾지 못함")
    def ver(item):
        summ = json.dumps(item[1], ensure_ascii=False)
        ds = re.findall(r"20\d{6}", summ)
        return max(ds) if ds else ""
    path, _ = max(paths, key=ver)
    log(f"  {ns}: {path} (기준 {ver((path, _)) or '?'})")
    rows, page = [], 1
    while True:
        r = requests.get(f"https://api.odcloud.kr/api{path}", timeout=60,
                         params={"page": page, "perPage": 1000, "returnType": "JSON", "serviceKey": DATA_KEY})
        if r.status_code != 200:
            raise RuntimeError(f"{ns}: {r.status_code} {r.text[:200]} — 공공데이터포털에서 '활용신청'을 했는지 확인")
        j = r.json(); data = j.get("data") or []
        rows += data
        if len(rows) >= int(j.get("totalCount") or 0) or not data: break
        page += 1
    return rows


def from_molit(rows):
    out = []
    for r in rows:
        sido = str(pick(r, "시도")).strip()
        if sido not in PROVINCES: continue
        out.append({
            "name": str(pick(r, "구역")).strip(), "province": sido, "district": str(pick(r, "시군구")).strip(),
            "stage": stage_of(pick(r, "단계")),
            "bizType": re.sub(r"^\d+\)", "", str(pick(r, "사업유형"))).strip(),
            "units": num(pick(r, "세대")),
            "actor": re.sub(r"^\d+\)", "", str(pick(r, "시행자"))).strip(),
        })
    return out


def from_seoul(rows):
    out = []
    for r in rows:
        gu = str(pick(r, "자치구")).strip()
        name = str(pick(r, "구역명")).strip()
        if not name: continue
        jibun = str(pick(r, "지번")).strip()
        jibun = re.sub(r"(동|가)(\d)", r"\1 \2", re.sub(r"\s*번지.*$", "", jibun))
        road = str(pick(r, "도로명")).strip()
        rec = {
            "name": name, "province": "서울특별시", "district": gu,
            "stage": stage_of(r.get("사업추진단계") or r.get("추진단계") or pick(r, "단계", exclude=DATE_WORDS)),
            "bizType": str(pick(r, "사업유형")).strip(),
            "method": str(pick(r, "사업방법") or pick(r, "공공")).strip(),
            "address": f"서울특별시 {gu} {jibun}".strip() if jibun else (f"서울특별시 {gu} {road}" if road else ""),
            "units": num(pick(r, "건립", "세대") or pick(r, "총", "세대") or pick(r, "공급", "세대")),
            "saleUnits": num(pick(r, "분양")), "rentUnits": num(pick(r, "임대")),
            "oldHouseholds": num(pick(r, "기존")),
        }
        if "재촉" in json.dumps(r, ensure_ascii=False): rec["jaechok"] = "재촉"
        for key, words in DATE_KEYS:
            v = ymd(pick(r, *words, exclude=("종료",)))
            if v: rec[key] = v
        out.append(rec)
    return out


# ───────── 카카오 위치 찾기 ─────────
def kakao(kind, q):
    if not KAKAO_KEY or not q: return None
    try:
        r = requests.get(f"https://dapi.kakao.com/v2/local/search/{kind}.json", params={"query": q, "size": 1},
                         headers={"Authorization": f"KakaoAK {KAKAO_KEY}"}, timeout=15)
        docs = r.json().get("documents") or []
        return (float(docs[0]["y"]), float(docs[0]["x"])) if docs else None
    except Exception:
        return None


def locate(s):
    hit = kakao("address", s.get("address"))
    bare = re.sub(r"\(.*?\)", "", s["name"]).strip()
    inner = (re.search(r"\((.*?)\)", s["name"]) or [None, None])[1]
    if not hit and not re.fullmatch(r"[\d\-\s]+", bare): hit = kakao("keyword", f"{s.get('district', '')} {bare}".strip())
    if not hit and inner: hit = kakao("keyword", f"{s.get('district', '')} {inner}".strip())
    time.sleep(0.1)
    return hit


# ───────── Firebase ─────────
def fs_get():
    r = requests.get(f"{FS_BASE}/{DOC}", params={"key": FB_API_KEY}, timeout=30)
    if r.status_code == 404: return {"sites": [], "meta": {}}
    r.raise_for_status()
    s = (r.json().get("fields", {}).get("data") or {}).get("stringValue") or "{}"
    d = json.loads(s); d.setdefault("sites", []); d.setdefault("meta", {})
    return d


def fs_put(obj):
    body = {"fields": {"data": {"stringValue": json.dumps(obj, ensure_ascii=False)},
                       "updatedAt": {"stringValue": datetime.now(KST).isoformat(timespec="seconds")}}}
    r = requests.patch(f"{FS_BASE}/{DOC}", params={"key": FB_API_KEY}, json=body, timeout=60)
    if r.status_code >= 300: raise RuntimeError(f"Firebase 저장 실패 {r.status_code}: {r.text[:300]}")


# ───────── 합치기 ─────────
def merge(existing, incoming):
    idx = {(s.get("province"), norm(s.get("name"))): s for s in existing}
    seen, changes, added, dropped = set(), [], [], []
    for inc in incoming:
        key = (inc["province"], norm(inc["name"]))
        if not key[1] or key in seen: continue
        seen.add(key)
        cur = idx.get(key)
        if inc["stage"] == "착공":
            if cur and not cur.get("orderYear"):
                dropped.append(cur["name"]); existing.remove(cur); idx.pop(key, None)
            continue
        if cur:
            if inc["stage"] and cur.get("stage") != inc["stage"]:
                changes.append({"name": cur["name"], "from": cur.get("stage", ""), "to": inc["stage"]})
                cur["stage"] = inc["stage"]
            for k in ["bizType", "units", "method", "saleUnits", "rentUnits", "oldHouseholds", "jaechok",
                      "dZone", "dCommittee", "dUnion", "dReview", "dPermit", "dMgmt", "dMove", "dStart"]:
                if inc.get(k): cur[k] = inc[k]
            if inc.get("address") and not cur.get("address"): cur["address"] = inc["address"]
            if inc.get("dZone") and not cur.get("zoneYearText"):
                cur["zoneYear"] = int(inc["dZone"][:4])
        else:
            new = {k: v for k, v in inc.items() if k != "actor"}
            new.update({"dong": "", "zoneYearText": "", "orderYearText": "", "builder": "", "zoneYear": None,
                        "orderYear": None, "lat": None, "lng": None, "isNew": datetime.now(KST).strftime("%Y-%m-%d"),
                        "note": f"시행자 {inc['actor']}" if inc.get("actor") else ""})
            if inc.get("dZone"): new["zoneYear"] = int(inc["dZone"][:4])
            existing.append(new); idx[key] = new; added.append(new)
    return changes, added, dropped


def main():
    if not DATA_KEY:
        log("DATA_GO_KR_KEY가 없습니다. GitHub 저장소 Settings → Secrets에 등록해 주세요."); sys.exit(1)
    if not KAKAO_KEY: log("참고: KAKAO_REST_KEY가 없어 새 사업지 위치를 찾지 못합니다.")

    incoming = []
    seoul_ok = False
    try:
        seoul = from_seoul(odcloud_rows("15097425"))
        log(f"서울 상세 {len(seoul)}곳"); incoming += seoul; seoul_ok = len(seoul) > 50
    except Exception as e:
        log("서울 상세 데이터 실패(국토부 자료로 대신함):", e)
    try:
        molit = from_molit(odcloud_rows("15160169"))
        if seoul_ok: molit = [m for m in molit if m["province"] != "서울특별시"]
        log(f"국토부 통합 {len(molit)}곳 (서울 {'제외' if seoul_ok else '포함'})"); incoming += molit
    except Exception as e:
        log("국토부 통합 데이터 실패:", e)
    if not incoming:
        log("받은 데이터가 없어 저장하지 않습니다."); sys.exit(1)

    doc = fs_get()
    sites = doc["sites"]
    before = len(sites)
    changes, added, dropped = merge(sites, incoming)

    located = 0
    for s in sites:
        if s.get("lat") is None or s.get("lng") is None:
            hit = locate(s)
            if hit: s["lat"], s["lng"] = hit; located += 1
    missing = [s["name"] for s in sites if s.get("lat") is None]

    now = datetime.now(KST).isoformat(timespec="seconds")
    doc["meta"].update({"updatedAt": now, "syncedAt": now, "total": len(sites), "missing": missing,
                        "lastSync": {"changes": changes[:200], "added": [a["name"] for a in added][:200],
                                     "dropped": dropped[:200]}})
    fs_put(doc)
    log(f"완료: {before}곳 → {len(sites)}곳 | 단계 변경 {len(changes)} · 신규 {len(added)} · 착공으로 제외 {len(dropped)} · 위치 찾음 {located} · 위치 없음 {len(missing)}")
    for c in changes[:30]: log(f"  단계 변경: {c['name']} {c['from']} → {c['to']}")
    for a in added[:30]: log(f"  신규: {a['province']} {a.get('district', '')} {a['name']} ({a['stage']})")


if __name__ == "__main__":
    main()
