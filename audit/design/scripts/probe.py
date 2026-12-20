import sys, json
sys.path.insert(0, "/tmp/design")
from lib import *
from playwright.sync_api import sync_playwright
code = open(sys.argv[1]).read()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    exec(code)
    b.close()
