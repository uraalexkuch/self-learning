#!/usr/bin/env python3
"""Експорт контенту посібника (dist/index.html) у content/guide.json. Потребує playwright + chrome."""
import json, sys, os
from playwright.sync_api import sync_playwright
src = sys.argv[1]; out = sys.argv[2]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(); pg.goto('file://' + os.path.abspath(src)); pg.wait_for_selector('#view')
    data = pg.evaluate("""() => JSON.parse(JSON.stringify({
      chapters: G.chapters, lessons: G.lessons, quiz: G.quiz,
      themes: LIB.themes, cards: LIB.cards, paths: G.paths, problems: G.problems }))""")
    b.close()
json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print({k: len(v) for k, v in data.items()})
