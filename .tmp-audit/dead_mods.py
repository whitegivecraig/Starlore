import re, os, glob

alltext = {}
for p in glob.glob('src/**/*.ts*', recursive=True):
    pn = p.replace(os.sep, '/')
    alltext[pn] = open(p, encoding='utf-8').read()

mods = glob.glob('src/utils/*.ts') + glob.glob('src/hooks/*.ts') + glob.glob('src/components/**/*.tsx', recursive=True)
for f in sorted(mods):
    f = f.replace(os.sep, '/')
    base = os.path.basename(f)
    base = base[:-3] if base.endswith('.ts') else base[:-4]
    pat = re.compile(r"from ['\"][^'\"]*/" + re.escape(base) + r"(\.tsx?)?['\"]")
    users = [p for p, t in alltext.items() if p != f and pat.search(t)]
    if not users:
        print(f"NEVER IMPORTED: {f}  ({len(alltext[f])} chars)")