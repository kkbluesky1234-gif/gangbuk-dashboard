# 타사활동 자동 수집 — 평일 아침 8시 30분(한국시간)에 자동 실행
# 저장소 상단 Actions 탭 → "타사활동 자동 수집" → Run workflow 버튼으로 바로 실행할 수도 있음
name: 타사활동 자동 수집

on:
  schedule:
    - cron: "30 23 * * 0-4"   # UTC 기준 일~목 23:30 = 한국시간 월~금 08:30
  workflow_dispatch:

jobs:
  scan:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
        with:
          lfs: false
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: pip install requests
      - name: 수집 실행
        env:
          GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}
          NAVER_CLIENT_ID: ${{ secrets.NAVER_CLIENT_ID }}
          NAVER_CLIENT_SECRET: ${{ secrets.NAVER_CLIENT_SECRET }}
        run: python scripts/rival_scan.py
