import re,os,sys,glob
root=sys.argv[1]
files=glob.glob(root+'/src/*.ts')+glob.glob(root+'/public/js/*.js')
tests=glob.glob(root+'/test/*.ts')
src={f:open(f).read() for f in files}
tst={f:open(f).read() for f in tests}
pat=re.compile(r'^export\s+(?:async\s+)?(?:function\*?|const|let|class|interface|type)\s+([A-Za-z_$][\w$]*)',re.M)
for f,txt in sorted(src.items()):
    for m in pat.finditer(txt):
        name=m.group(1)
        line=txt[:m.start()].count('\n')+1
        word=re.compile(r'\b'+re.escape(name)+r'\b')
        other=[g for g,t in src.items() if g!=f and word.search(t)]
        intest=[g for g,t in tst.items() if word.search(t)]
        uses_in_self=len(word.findall(txt))-1
        if not other:
            print(f"{os.path.relpath(f,root)}:{line}\t{name}\tself_uses={uses_in_self}\ttests={len(intest)}")
