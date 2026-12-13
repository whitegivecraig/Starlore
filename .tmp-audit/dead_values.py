import re, os, glob

alltext = {}
for p in glob.glob('src/**/*.ts*', recursive=True):
    alltext[p.replace(os.sep, '/')] = open(p, encoding='utf-8').read()
tests = {}
for p in glob.glob('tests/**/*.ts', recursive=True) + glob.glob('scripts/**/*.mjs', recursive=True):
    tests[p.replace(os.sep, '/')] = open(p, encoding='utf-8', errors='ignore').read()

export_re = re.compile(r"^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_]+)", re.M)
for f in sorted(alltext):
    if f.endswith('.d.ts'):
        continue
    text = alltext[f]
    names = export_re.findall(text)
    dead = []
    for n in names:
        if len(n) <= 3:
            continue
        # occurrences in own file beyond declaration
        own = len(re.findall(r"\b" + re.escape(n) + r"\b", text))
        other = sum(len(re.findall(r"\b" + re.escape(n) + r"\b", t)) for p, t in alltext.items() if p != f)
        if own <= 1 and other == 0:
            dead.append(n + ("*" if any(n in t for t in tests.values()) else ""))
    if dead:
        print(f"{f}:\n    {', '.join(dead)}")