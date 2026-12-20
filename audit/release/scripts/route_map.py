import re,glob,sys,os
root=sys.argv[1]
routes=[]
for f in sorted(glob.glob(root+'/src/*.ts')):
    t=open(f).read()
    for m in re.finditer(r'method:\s*"(\w+)",\s*pattern:\s*(/\^\\/api[^ ]*?\$/|new RegExp\(`\^/api[^`]*`\))',t):
        line=t[:m.start()].count('\n')+1
        p=m.group(2)
        p=p.replace('\\/','/').replace('/^','').replace('$/','').replace('new RegExp(`^','').replace('$`)','').replace('${ID}',':id')
        routes.append((m.group(1),p,os.path.basename(f),line))
    for m in re.finditer(r'r\("(\w+)",\s*"([\w-]+)"',t):
        line=t[:m.start()].count('\n')+1
        routes.append((m.group(1),'/api/decisions/:id/'+m.group(2),os.path.basename(f),line))
tests={os.path.basename(f):open(f).read() for f in glob.glob(root+'/test/*.ts')}
def tre(path):
    segs=path.split('/')
    out=[]
    for s in segs:
        out.append(r'(\$\{[^}]+\}|[0-9a-f-]{36})' if s==':id' else re.escape(s))
    return re.compile('/'.join(out)+r'(?![\w/-])')
for meth,path,f,line in routes:
    rx=tre(path)
    hits=[]
    for tf,t in tests.items():
        for m in rx.finditer(t):
            # find method near the match (same line)
            ln=t[:m.start()].count('\n')+1
            text=t.splitlines()[ln-1]
            hits.append((tf,ln,text))
    def meth_ok(text):
        if meth=='GET': return not re.search(r'method:\s*"(POST|PUT|DELETE)"|body:',text) or 'cookie: null' in text
        return f'"{meth}"' in text or (meth=='POST' and 'body:' in text) or ('send(' in text and meth=='POST')
    ok=[h for h in hits if meth_ok(h[2])]
    files=sorted(set(h[0] for h in ok))
    print(f"{meth:6} {path:45} {f}:{line:<4} tests={len(ok):<3} {','.join(files)}")
