import re, os, glob

alltext = {}
for p in glob.glob('src/**/*.ts*', recursive=True):
    alltext[p.replace(os.sep, '/')] = open(p, encoding='utf-8').read()

export_re = re.compile(r"^export\s+(?:async\s+)?(?:function|const|let|class|interface|type|enum)\s+([A-Za-z0-9_]+)", re.M)
for f in sorted(alltext):
    if '/types/' in f or f.endswith('.d.ts'):
        continue
    text = alltext[f]
    names = export_re.findall(text)
    others = "\n".join(t for p, t in alltext.items() if p != f)
    dead = []
    for n in names:
        if len(n) <= 3:
            continue
        if not re.search(r"\b" + re.escape(n) + r"\b", others):
            dead.append(n)
    if dead:
        print(f"{f}: {', '.join(dead)}")