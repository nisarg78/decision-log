ctx = new_ctx(b, (390,844), "light"); page = ctx.new_page()
page.goto(BASE + "/#/"); page.locator(".entries").first.wait_for()
print(page.evaluate("() => [...document.querySelectorAll('.private-tag svg')].map(s => { const r = s.getBoundingClientRect(); return [r.width, r.height, getComputedStyle(s).display]; })"))
