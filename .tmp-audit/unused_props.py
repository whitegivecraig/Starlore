import re, os, glob

for p in sorted(glob.glob('src/components/**/*.tsx', recursive=True)):
    text = open(p, encoding='utf-8').read()
    for m in re.finditer(r"(?:interface|type)\s+(\w*Props)\s*(?:=\s*)?\{([^}]*)\}", text, re.S):
        name, body = m.group(1), m.group(2)
        fields = re.findall(r"^\s*(\w+)\??\s*:", body, re.M)
        unused = []
        for f in fields:
            # count occurrences outside the interface block
            outside = text[:m.start()] + text[m.end():]
            if not re.search(r"\b" + re.escape(f) + r"\b", outside):
                unused.append(f)
        if unused:
            print(f"{p} :: {name} -> {', '.join(unused)}")