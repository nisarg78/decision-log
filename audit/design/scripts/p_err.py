for scheme in ["light", "dark"]:
    ctx = new_ctx(b, (390, 844), scheme); page = ctx.new_page()
    page.goto(BASE + "/#/d/00000000-0000-4000-8000-000000000000"); page.wait_for_timeout(2500)
    shot(page, (390, 844), scheme, "error-state", full=False)
    print(scheme, page.evaluate("() => [document.querySelector('.topbar h1')?.textContent, document.querySelector('main')?.innerText.slice(0,200), document.activeElement.tagName]"))
    # loading state: delay the API
    page.route("**/api/decisions", lambda r: (time.sleep(2.5), r.continue_()))
    page.goto(BASE + "/#/wisdom"); page.wait_for_timeout(800)
    page.evaluate("() => { location.hash = '#/'; }"); page.wait_for_timeout(600)
    shot(page, (390, 844), scheme, "loading-state", full=False)
    ctx.close()
