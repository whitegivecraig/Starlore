import re, os, glob

store = open('src/store/useAppStore.ts', encoding='utf-8').read()
# extract AppStoreContextValue interface body
m = re.search(r"export interface AppStoreContextValue extends PersistedState \{([\s\S]*?)\n\}", store)
body = m.group(1)
names = re.findall(r"^\s{2}(\w+)\s*[?:]?\s*[:(]", body, re.M)
ui_text = ""
for p in glob.glob('src/components/**/*.tsx', recursive=True) + glob.glob('src/hooks/*.ts') + glob.glob('src/App.tsx'):
    ui_text += open(p, encoding='utf-8').read()

for n in dict.fromkeys(names):
    if len(n) <= 3:
        continue
    if not re.search(r"\b" + re.escape(n) + r"\b", ui_text):
        print("UI-NEVER-USES:", n)