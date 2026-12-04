# -*- coding: utf-8 -*-
"""
타사활동 자동 수집 — scripts/rival_scan.py

GitHub Actions가 매일 아침 실행한다. (.github/workflows/rival-scan.yml)
 1) Firebase(dashboard/sites_v1)에서 현장 목록을 읽고, 대상 단계(중점·입찰) 현장만 고른다.
 2) 현장 이름으로 뉴스를 검색한다. (네이버 뉴스 API 키가 있으면 네이버 + 구글뉴스, 없으면 구글뉴스만)
 3) 기사 본문에서 현장 이름이 나온 부분만 잘라 AI(구글 Gemini 무료 등급)에게 보내고,
    "이 현장에서 실제로 활동 중인 시공사"만 골라 달라고 한다.
    - 이름만 잠깐 나온 회사, 다른 구역 이야기, 지난 실적, 순위 나열은 제외
 4) 결과를 Firebase(dashboard/rival_auto_v1)에 저장한다. 대시보드 '타사활동' 탭 위쪽에 표시된다.

무료 한도 절약: 기사 목록이 지난번과 같으면 AI를 다시 부르지 않고 이전 결과를 그대로 쓴다.

필요한 GitHub 비밀값(Settings → Secrets and variables → Actions):
  GEMINI_API_KEY      (필수 — aistudio.google.com 에서 무료로 발급)
  NAVER_CLIENT_ID / NAVER_CLIENT_SECRET   (선택이지만 권장 — 기사 본문을 읽을 수 있어 정확도가 올라감)
"""
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import requests

# ───────── 설정 (필요하면 여기만 바꾸면 됨) ─────────
TARGET_STAGES = ["중점", "입찰"]          # 자동 수집할 파이프라인 단계
EXCLUDE_COMPANIES = ["포스코이앤씨"]       # 결과에서 뺄 회사 (자사)
LOOKBACK_DAYS = 365                       # 최근 몇 일 기사까지 볼지
MAX_ARTICLES = 14                         # 현장당 AI에 보낼 기사 수 상한
RECHECK_DAYS = 7                          # 기사 변화가 없어도 이 기간이 지나면 다시 판단
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "").strip()   # 비워두면 쓸 수 있는 모델을 자동으로 고름

# Firebase 웹 설정값 (firebase-init.js와 같은 공개값)
FB_PROJECT = "gangbuk-dashboard"
FB_API_KEY = "AIzaSyAALBGvYfAZTDsvsbuuTGY4cuDmvrJKYmI"
FS_BASE = f"https://firestore.googleapis.com/v1/projects/{FB_PROJECT}/databases/(default)/documents"
RESULT_DOC = "dashboard/rival_auto_v1"

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
NAVER_ID = os.environ.get("NAVER_CLIENT_ID", "").strip()
NAVER_SECRET = os.environ.get("NAVER_CLIENT_SECRET", "").strip()

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}
KST = timezone(timedelta(hours=9))

# 이름 통일용 (AI에게 참고로 줌)
KNOWN_COMPANIES = [
    "현대건설", "삼성물산", "GS건설", "DL이앤씨", "대우건설", "롯데건설", "HDC현대산업개발",
    "SK에코플랜트", "현대엔지니어링", "포스코이앤씨", "호반건설", "한화 건설부문", "두산건설",
    "코오롱글로벌", "쌍용건설", "동부건설", "금호건설", "계룡건설", "태영건설", "서희건설",
    "효성중공업", "신동아건설", "한양", "제일건설", "대방건설", "중흥토건", "우미건설",
    "반도건설", "진흥기업", "KCC건설", "DL건설", "BS한양", "HL디앤아이한라", "동원개발",
]


def log(*a):
    print(*a, flush=True)


# ───────── Firestore (REST) ─────────
def fs_decode(v):
    if "stringValue" in v: return v["stringValue"]
    if "integerValue" in v: return int(v["integerValue"])
    if "doubleValue" in v: return v["doubleValue"]
    if "booleanValue" in v: return v["booleanValue"]
    if "nullValue" in v: return None
    if "timestampValue" in v: return v["timestampValue"]
    if "mapValue" in v: return {k: fs_decode(x) for k, x in v["mapValue"].get("fields", {}).items()}
    if "arrayValue" in v: return [fs_decode(x) for x in v["arrayValue"].get("values", [])]
    return None


def fs_get(path):
    r = requests.get(f"{FS_BASE}/{path}", params={"key": FB_API_KEY}, timeout=30)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return {k: fs_decode(v) for k, v in r.json().get("fields", {}).items()}


def fs_put_json(path, obj):
    body = {"fields": {
        "data": {"stringValue": json.dumps(obj, ensure_ascii=False)},
        "updatedAt": {"stringValue": datetime.now(KST).isoformat(timespec="seconds")},
    }}
    r = requests.patch(f"{FS_BASE}/{path}", params={"key": FB_API_KEY}, json=body, timeout=30)
    if r.status_code >= 300:
        raise RuntimeError(f"Firebase 저장 실패 {r.status_code}: {r.text[:300]}")


# ───────── 검색어 ─────────
def name_variants(name):
    """'공덕7구역' → ['공덕7구역', '공덕제7구역'] / 괄호 설명은 제거"""
    base = re.sub(r"\(.*?\)", "", name or "").strip()
    out = [base]
    alt = re.sub(r"([^\d제\s])(\d+)(구역|지구)", r"\1제\2\3", base)
    if alt != base: out.append(alt)
    alt2 = re.sub(r"제(\d+)(구역|지구)", r"\1\2", base)
    if alt2 != base and alt2 not in out: out.append(alt2)
    return out


def mention_regex(name):
    """본문에서 현장 언급을 찾는 정규식 — '공덕7구역', '공덕제7구역', '공덕7 재개발' 등"""
    base = re.sub(r"\(.*?\)", "", name or "").strip()
    m = re.match(r"^(.*?)(제)?(\d+)(구역|지구)?(.*)$", base)
    if m and m.group(1):
        head = re.escape(m.group(1).strip())
        return re.compile(rf"{head}\s*(제)?\s*{m.group(3)}(?!\d)")
    return re.compile(re.escape(base))


# ───────── 뉴스 수집 ─────────
def clean(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def search_naver(query):
    if not (NAVER_ID and NAVER_SECRET):
        return []
    try:
        r = requests.get("https://openapi.naver.com/v1/search/news.json",
                         params={"query": f'"{query}"', "display": 50, "sort": "date"},
                         headers={"X-Naver-Client-Id": NAVER_ID, "X-Naver-Client-Secret": NAVER_SECRET}, timeout=20)
        r.raise_for_status()
        out = []
        for it in r.json().get("items", []):
            try: dt = parsedate_to_datetime(it.get("pubDate"))
            except Exception: dt = None
            out.append({"title": clean(it.get("title")), "url": it.get("originallink") or it.get("link"),
                        "alt_url": it.get("link"), "desc": clean(it.get("description")), "dt": dt, "source": ""})
        return out
    except Exception as e:
        log("  네이버 검색 실패:", e)
        return []


def search_google(query):
    try:
        q = urllib.parse.quote(f'"{query}" when:1y')
        r = requests.get(f"https://news.google.com/rss/search?q={q}&hl=ko&gl=KR&ceid=KR:ko", headers=UA, timeout=20)
        r.raise_for_status()
        root = ET.fromstring(r.content)
        out = []
        for it in root.iter("item"):
            title = clean(it.findtext("title"))
            src = clean(it.findtext("source"))
            if src and title.endswith(" - " + src): title = title[: -len(src) - 3]
            try: dt = parsedate_to_datetime(it.findtext("pubDate"))
            except Exception: dt = None
            out.append({"title": title, "url": it.findtext("link"), "alt_url": None, "desc": "", "dt": dt, "source": src})
        return out
    except Exception as e:
        log("  구글뉴스 검색 실패:", e)
        return []


def fetch_body(url):
    """기사 페이지 텍스트 (실패하면 빈 문자열)"""
    if not url or "news.google.com" in url:
        return ""
    try:
        r = requests.get(url, headers=UA, timeout=15)
        if r.status_code >= 400: return ""
        if not r.encoding or r.encoding.lower() in ("iso-8859-1", "ascii"):
            r.encoding = r.apparent_encoding
        t = r.text
        t = re.sub(r"(?is)<(script|style|noscript|header|footer|nav|aside)[^>]*>.*?</\1>", " ", t)
        return clean(t)
    except Exception:
        return ""


def snippets(text, rx, width=450, limit=2200):
    """본문에서 현장 이름이 나온 부분 앞뒤만 잘라냄"""
    parts, last_end = [], -1
    for m in rx.finditer(text):
        s, e = max(0, m.start() - width), min(len(text), m.end() + width)
        if s <= last_end and parts:
            parts[-1] = (parts[-1][0], e)
        else:
            parts.append((s, e))
        last_end = e
    out = " … ".join(text[s:e] for s, e in parts)
    return out[:limit]


def collect_articles(site):
    rx = mention_regex(site["name"])
    since = datetime.now(timezone.utc) - timedelta(days=LOOKBACK_DAYS)
    raw = []
    for q in name_variants(site["name"]):
        raw += search_naver(q)
        raw += search_google(q)
        time.sleep(0.3)

    seen, items = set(), []
    for a in raw:
        if a["dt"] and a["dt"] < since: continue
        key = re.sub(r"\W", "", a["title"])[:40]
        if not key or key in seen: continue
        seen.add(key)
        items.append(a)
    items.sort(key=lambda a: a["dt"] or since, reverse=True)

    picked = []
    for a in items:
        if len(picked) >= MAX_ARTICLES: break
        body = fetch_body(a["url"]) or fetch_body(a.get("alt_url"))
        text = snippets(body, rx) if body else ""
        head = f"{a['title']} {a['desc']}"
        if not text and not rx.search(head):
            continue  # 현장 이름이 안 나오는 기사는 버림
        picked.append({
            "title": a["title"], "url": a["url"], "source": a["source"],
            "date": a["dt"].astimezone(KST).strftime("%Y-%m-%d") if a["dt"] else "",
            "text": text or a["desc"] or "(본문 없음 — 제목만)",
        })
    return picked


# ───────── AI 판단 (Gemini) ─────────
PROMPT = """당신은 재개발·재건축 시공사 수주 동향을 분석하는 담당자입니다.
아래 기사들은 '{site}' 이름으로 검색한 결과입니다. 이 현장에서 **실제로 수주 활동을 하고 있는 시공사**만 골라 주세요.

[활동 중으로 인정 — 기사에 그 회사가 이 현장에 대해 직접 무언가를 했다고 나와야 함]
- 시공자 선정, 입찰 참여·입찰서 제출, 단독 입찰
- 현장설명회 참석 (참석사 명단에 이름이 있음)
- 홍보관·홍보요원(OS) 운영, 조합원 대상 홍보·설명, 사업제안 발표
- 입찰 참여 의향 표명, 공식 수주 의지 밝힘, 조합과의 접촉·물밑 영업이 구체적으로 보도됨
- 수주전·맞대결·2파전 등으로 이 현장 경쟁 당사자로 보도됨

[제외]
- 다른 구역·다른 현장 이야기 (예: 인근 ○○구역은 ○○건설이 시공)
- 지난 실적, 회사 순위·실적 기사에서 이름만 나열
- "거론된다", "물망에 오른다", "관심이 예상된다"처럼 추측만 있는 경우
- 시공사가 아닌 회사 (정비업체, 설계사, 신탁사, 감정평가사 등)
- 다음 회사는 결과에서 빼세요: {exclude}

[회사 이름] 아래 목록에 있으면 그 표기를 쓰세요: {known}

[출력] 다른 말 없이 JSON 하나만:
{{"companies":[{{"company":"회사명","status":"선정|입찰참여|현설참석|홍보·영업|참여의향 중 하나","summary":"근거를 25~60자 한 문장으로 직접 요약 (기사 문장 그대로 베끼지 말 것)","lastDate":"근거 기사 중 가장 최근 날짜 YYYY-MM-DD","articles":[근거 기사 번호]}}]}}
활동 근거가 있는 회사가 없으면 {{"companies":[]}}.

[기사]
{articles}
"""


GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
_model_cache = []


def gemini_models():
    """쓸 수 있는 Gemini 모델 목록 (이름이 자주 바뀌어서 매번 조회해 고름)"""
    if _model_cache: return _model_cache
    if GEMINI_MODEL:
        _model_cache.append(GEMINI_MODEL if GEMINI_MODEL.startswith("models/") else "models/" + GEMINI_MODEL)
    try:
        r = requests.get(f"{GEMINI_BASE}/models", headers={"x-goog-api-key": GEMINI_API_KEY},
                         params={"pageSize": 200}, timeout=30)
        r.raise_for_status()
        names = [m["name"] for m in r.json().get("models", [])
                 if "generateContent" in m.get("supportedGenerationMethods", [])
                 and not re.search(r"image|tts|audio|live|embed|vision|robot|computer|native|learnlm|gemma|aqa", m["name"])]
    except Exception as e:
        log("  모델 목록 조회 실패:", e)
        names = []

    def rank(n):
        # 무료 등급에서 잘 되는 순서: flash-latest → 일반 flash → flash-lite → omni → pro. 같은 등급이면 최신 먼저
        if "flash-latest" in n: g = 0
        elif "omni" in n: g = 3
        elif "flash" in n and "lite" not in n: g = 1
        elif "flash" in n: g = 2
        elif "pro" in n: g = 4
        else: g = 5
        return (g, 1 if ("preview" in n or "exp" in n) else 0)
    names.sort(key=lambda n: n, reverse=True)
    names.sort(key=rank)
    for n in names:
        if n not in _model_cache: _model_cache.append(n)
    return _model_cache


_bad_models = set()   # 무료 한도가 없는 모델(429)은 이번 실행 동안 다시 시도하지 않음


def call_ai(prompt):
    body = {"contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json"}}
    last = ""
    models = [m for m in gemini_models() if m not in _bad_models][:10]
    if not models:
        raise RuntimeError("사용할 수 있는 Gemini 모델이 없습니다. API 키를 확인해 주세요.")
    for model in models:
        r = None
        for wait in (0, 20, 40):            # 503(사용자 많음)은 잠시 기다렸다 최대 3번 시도
            if wait: time.sleep(wait)
            try:
                r = requests.post(f"{GEMINI_BASE}/{model}:generateContent", timeout=120,
                                  headers={"x-goog-api-key": GEMINI_API_KEY, "content-type": "application/json"}, json=body)
            except requests.RequestException as e:   # 응답 지연(타임아웃) 등 → 같은 모델 재시도 후 다른 모델로
                log(f"  {model.replace('models/', '')}: 응답 지연/연결 오류 ({type(e).__name__})")
                r = None
                continue
            if r.status_code not in (500, 503): break
        if r is None:
            last = f"{model} 응답 지연"
            continue
        if r.status_code == 429:
            _bad_models.add(model)
            log(f"  {model.replace('models/', '')}: 무료 한도 없음/초과 → 다른 모델 사용")
            last = f"{model} 429"
            continue
        if r.status_code >= 300:
            last = f"{model} {r.status_code}: {r.text[:150]}"
            log(f"  {model.replace('models/', '')}: 응답 실패({r.status_code}) → 다른 모델 사용")
            continue
        if _model_cache and _model_cache[0] != model:
            _model_cache.remove(model); _model_cache.insert(0, model)   # 성공한 모델을 다음부터 먼저 사용
        cands = r.json().get("candidates") or []
        text = "".join(p.get("text", "") for c in cands[:1] for p in (c.get("content") or {}).get("parts", []))
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            last = "응답에서 JSON을 찾지 못함: " + text[:200]
            continue
        log(f"  사용 모델: {model.replace('models/', '')}")
        time.sleep(5)   # 무료 등급 분당 한도 여유
        return json.loads(m.group(0))
    raise RuntimeError("Gemini 호출 실패 — " + last)


def judge(site_name, articles):
    blocks = []
    for i, a in enumerate(articles, 1):
        blocks.append(f"<기사 번호=\"{i}\" 날짜=\"{a['date']}\" 출처=\"{a['source']}\">\n제목: {a['title']}\n내용: {a['text']}\n</기사>")
    prompt = PROMPT.format(site=site_name, exclude=", ".join(EXCLUDE_COMPANIES),
                           known=", ".join(KNOWN_COMPANIES), articles="\n\n".join(blocks))
    res = call_ai(prompt)
    out = []
    excl = [re.sub(r"\s", "", x) for x in EXCLUDE_COMPANIES]
    for c in res.get("companies", []):
        name = (c.get("company") or "").strip()
        if not name or re.sub(r"\s", "", name) in excl: continue
        idxs = [int(i) for i in c.get("articles", []) if str(i).isdigit() and 1 <= int(i) <= len(articles)]
        if not idxs: continue  # 근거 기사 없는 결과는 버림
        out.append({
            "company": name, "status": c.get("status", ""), "summary": c.get("summary", ""),
            "lastDate": c.get("lastDate", ""),
            "articles": [{k: articles[i - 1][k] for k in ("title", "url", "date", "source")} for i in idxs],
        })
    out.sort(key=lambda c: c.get("lastDate", ""), reverse=True)
    return out


# ───────── 실행 ─────────
def main():
    if not GEMINI_API_KEY:
        log("GEMINI_API_KEY가 없습니다. GitHub 저장소 Settings → Secrets에 등록해 주세요.")
        sys.exit(1)
    if not (NAVER_ID and NAVER_SECRET):
        log("참고: 네이버 API 키가 없어 구글뉴스 제목만으로 판단합니다. (키를 넣으면 본문까지 읽어 더 정확해짐)")

    doc = fs_get("dashboard/sites_v1") or {}
    sites = [s for s in (doc.get("sites") or []) if s.get("pipelineStage") in TARGET_STAGES and s.get("name")]
    log(f"대상 현장 {len(sites)}곳 ({', '.join(TARGET_STAGES)})")
    log("AI 모델 후보:", ", ".join(m.replace("models/", "") for m in gemini_models()[:10]) or "없음")

    prev_doc = fs_get(RESULT_DOC) or {}
    try: prev = json.loads(prev_doc.get("data") or "{}").get("sites", {})
    except Exception: prev = {}

    now = datetime.now(KST)
    result = {}
    for s in sites:
        sid, name = s.get("id"), s["name"]
        log(f"▶ {name}")
        try:
            arts = collect_articles(s)
            key = hashlib.sha1("|".join(sorted(a["url"] or a["title"] for a in arts)).encode()).hexdigest()[:16]
            old = prev.get(sid) or {}
            fresh = old.get("checkedAt") and (now - datetime.fromisoformat(old["checkedAt"])).days < RECHECK_DAYS
            if old.get("articleKey") == key and fresh and "companies" in old:
                log(f"  기사 변화 없음 ({len(arts)}건) → 이전 결과 유지")
                result[sid] = {**old, "name": name}
                continue
            log(f"  관련 기사 {len(arts)}건 수집")
            companies = judge(name, arts) if arts else []
            log(f"  기사 {len(arts)}건 → 활동 타사: {', '.join(c['company'] for c in companies) or '없음'}")
            result[sid] = {"name": name, "checkedAt": now.isoformat(timespec="seconds"),
                           "articleCount": len(arts), "articleKey": key, "companies": companies}
        except Exception as e:
            log("  오류:", e)
            if sid in prev:
                result[sid] = {**prev[sid], "name": name, "error": str(e)[:200]}
            else:
                result[sid] = {"name": name, "checkedAt": now.isoformat(timespec="seconds"),
                               "companies": [], "error": str(e)[:200]}

    fs_put_json(RESULT_DOC, {"updatedAt": now.isoformat(timespec="seconds"),
                             "stages": TARGET_STAGES, "sites": result})
    log("저장 완료 →", RESULT_DOC)


if __name__ == "__main__":
    main()
