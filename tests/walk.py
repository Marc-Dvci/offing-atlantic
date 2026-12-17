"""Drive the app like a visitor and save a screenshot of each step: python tests/walk.py <folder> [url] [area]

Opens an area, reads its tabs, plays its drift, makes the evidence sheet and its Word file, asks for a better boundary, moves a corner,
opens the result again from its link, saves and compares, draws a new area, then opens one by clicking the map.
Prints browser errors and answers that do not match. Exits with 1 if there were any.
"""
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
url = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8090/"
area = sys.argv[3] if len(sys.argv) > 3 else "Charlie-Gibbs South"
problems = []

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, args=["--mute-audio", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    context = b.new_context(viewport={"width": 1600, "height": 900}, accept_downloads=True, permissions=["clipboard-read", "clipboard-write"])
    pg = context.new_page()
    pg.on("console", lambda m: problems.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: problems.append(f"page error: {e}"))

    def shot(name, settle=1800):
        pg.wait_for_timeout(settle)
        pg.screenshot(path=str(out / f"{name}.png"))

    def wait_answer():
        t = time.time()
        pg.wait_for_function("document.getElementById('hint').hidden || document.getElementById('hint').classList.contains('bad')", timeout=120000)
        print(f"  answer in {time.time() - t:.1f} s; hint: {pg.locator('#hint').inner_text() if pg.locator('#hint').is_visible() else 'none'}")

    def tab(name):
        pg.locator(f'#tabs button[data-tab="{name}"]').click()

    pg.goto(url)
    pg.wait_for_selector("body[data-ready]", timeout=120000)
    shot("01_start", 4000)
    pg.locator("#area-list button", has_text=area).first.click()
    wait_answer()
    shot("02_summary", 3500)
    if pg.locator("#tab .fact").count() < 4:
        problems.append("the summary lacks lines")
    for name in ("holds", "fishing", "drift"):
        tab(name)
        shot(f"03_{name}", 2500)
    if pg.locator("#playbar").is_visible():  # watch 90 days, then go back to the map of shares
        pg.locator("#watch").click()
        pg.wait_for_function("+document.getElementById('day').value >= 30", timeout=120000)
        shot("03_film", 0)
        pg.wait_for_function("document.getElementById('watch').textContent === 'Watch again'", timeout=90000)
        shot("03_film_end", 300)
        if len(pg.locator("#tab .seg[data-key=layer] button").all()):
            pg.locator("#tab .seg[data-key=layer] button").nth(1).click()
            shot("03_deep", 2500)
    else:
        problems.append("no film of the drift")
    for name in ("states", "future"):
        tab(name)
        shot(f"03_{name}", 2500)
    if pg.locator("#species tr").count() > 1:
        pg.locator("#species tr").nth(1).click()
        shot("04_species", 2500)
    pg.evaluate("() => { const y = document.getElementById('year'); y.value = 0; y.dispatchEvent(new Event('input')); }")
    shot("05_species_1993", 1200)

    # The evidence sheet opens in its own tab.
    with pg.context.expect_page() as info:
        pg.locator("#sheet").click()
    sheet = info.value
    sheet.wait_for_selector("h1")
    sheet.wait_for_timeout(600)
    sheet.screenshot(path=str(out / "10_sheet.png"), full_page=True)
    sheet.pdf(path=str(out / "10_sheet.pdf"), format="A4", margin={"top": "16mm", "bottom": "16mm", "left": "16mm", "right": "16mm"})
    with sheet.expect_download() as word:
        sheet.locator("#word").click()
    word.value.save_as(str(out / "10_sheet.docx"))
    sheet.close()

    # A better boundary.
    pg.locator("#better").click()
    shot("05_better_form", 600)
    if pg.locator("#tool button.primary").count():
        pg.locator("#tool button.primary").first.click()
        wait_answer()
        shot("05_better_answer", 3000)

    # Save it, then compare the saved areas.
    pg.locator("#save").click()
    pg.wait_for_timeout(500)

    # Move one corner 150 px up, then test the new boundary.
    pg.locator("#move").click()
    pg.wait_for_timeout(600)
    x, y = pg.evaluate("() => { const r = draw.ring.slice().sort((a, b) => b[1] - a[1])[0], q = map.project(r); return [q.x, q.y]; }")
    pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + 20, y - 80, steps=6); pg.mouse.move(x + 30, y - 150, steps=6); pg.mouse.up()
    shot("06_moving", 600)
    pg.locator("#done").click()
    wait_answer()
    shot("07_moved_future", 3000)
    tab("holds")
    shot("08_moved_holds")
    tab("summary")
    shot("08_moved_summary")
    here = pg.locator("#tab").inner_text()
    pg.locator("#share").click()
    pg.wait_for_timeout(400)
    link = pg.evaluate("navigator.clipboard.readText()")
    other = context.new_page()  # a colleague opens the link
    other.on("pageerror", lambda e: problems.append(f"page error: {e}"))
    other.goto(link)
    other.wait_for_selector("body[data-ready]", timeout=120000)
    if other.locator("#tab").inner_text() != here:
        problems.append("the link does not show the same answers")
    other.close()

    # The moved boundary beside the original.
    pg.locator("#save").click()
    pg.locator("#answer [data-back]").click()
    pg.locator("#compare-open").click()
    shot("08_compare", 800)
    if pg.locator("#compare-body th").count() < 3:
        problems.append("the comparison does not show two areas")

    # Draw a new area by clicking corners.
    pg.locator("#compare [data-back]").click()
    pg.wait_for_timeout(1500)
    pg.locator("#draw").click()
    for dx, dy in ((0, 0), (120, -20), (150, 80), (20, 100)):
        pg.mouse.move(880 + dx, 420 + dy); pg.mouse.click(880 + dx, 420 + dy); pg.wait_for_timeout(350)
    pg.mouse.dblclick(885, 505)
    pg.wait_for_timeout(400)
    pg.locator("#done").click()
    wait_answer()
    shot("09_drawn", 3000)

    other = context.new_page()
    other.on("pageerror", lambda e: problems.append(f"page error: {e}"))
    other.goto(url.rstrip("/") + "/about.html")
    other.wait_for_selector(".tests", timeout=20000)
    other.screenshot(path=str(out / "12_about.png"), full_page=True)
    other.close()

    # Open an area from the map.
    pg.locator("#answer [data-back]").click()
    pg.wait_for_timeout(1500)
    x, y = pg.evaluate("() => { const p = map.project([-38, 47]); return [p.x, p.y]; }")
    pg.mouse.move(x, y)
    shot("11_pointer", 500)
    pg.mouse.click(x, y)
    pg.wait_for_selector("#answer:not([hidden])", timeout=30000)
    wait_answer()
    if "Evlanov" not in pg.locator("#area-name").inner_text():
        problems.append("the click on the map opened " + pg.locator("#area-name").inner_text())
    shot("11_from_map", 2500)
    b.close()
print("browser problems:", problems or "none")
sys.exit(1 if problems else 0)
