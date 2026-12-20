import re,sys,glob,os
root=sys.argv[1]
css=open(root+'/public/css/app.css').read()
css_nc=re.sub(r'/\*.*?\*/','',css,flags=re.S)
# class selectors and ids with line numbers
classes={}; ids={}
for m in re.finditer(r'\.([A-Za-z_][\w-]*)',css_nc):
    # skip numbers inside declarations: only consider text in selector part (before '{')
    pass
# parse rules: selector { body }
pos=0
lines_of=lambda i: css_nc[:i].count('\n')+1
for m in re.finditer(r'([^{}]+)\{',css_nc):
    sel=m.group(1)
    if sel.strip().startswith('@'): continue
    for c in re.finditer(r'\.([A-Za-z_][\w-]*)',sel):
        classes.setdefault(c.group(1),lines_of(m.start(1)+c.start()))
    for c in re.finditer(r'#([A-Za-z_][\w-]*)',sel):
        ids.setdefault(c.group(1),lines_of(m.start(1)+c.start()))
srcs=glob.glob(root+'/public/js/*.js')+[root+'/public/index.html']
text='\n'.join(open(f).read() for f in srcs)
tokens=set(re.findall(r'[A-Za-z_][\w-]*',text))
# dynamic prefixes like "impact-${" or 'note-' + 
prefixes=set(re.findall(r'([A-Za-z_][\w-]*-)\$\{',text))
print("CSS classes:",len(classes),"ids:",len(ids))
print("dynamic prefixes in JS:",sorted(prefixes))
for name,line in sorted(classes.items(),key=lambda x:x[1]):
    if name in tokens: continue
    dyn=[p for p in prefixes if name.startswith(p)]
    print(f"UNUSED? .{name}\tapp.css:{line}\t{'(dynamic prefix '+dyn[0]+')' if dyn else ''}")
for name,line in sorted(ids.items(),key=lambda x:x[1]):
    if name not in tokens: print(f"UNUSED? #{name}\tapp.css:{line}")
# reverse: classes used in markup but not styled
used=set()
for m in re.finditer(r'class(?:Name)?\s*=\s*[\\]?["\']([^"\']*)["\']',text):
    for t in re.findall(r'[A-Za-z_][\w-]*',re.sub(r'\$\{[^}]*\}','',m.group(1))): used.add(t)
for m in re.finditer(r'classList\.(?:add|toggle|remove)\(\s*["\']([\w-]+)',text): used.add(m.group(1))
for m in re.finditer(r'(?:primary|lock|danger|quiet|outline):\s*"([^"]+)"',text):
    used.update(m.group(1).split())
print("Classes in markup with no CSS rule:",sorted(u for u in used if u not in classes))
