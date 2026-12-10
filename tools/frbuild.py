import json, glob
D = {}; T = {}
for f in sorted(glob.glob('tools/fr/*.tsv')):
    for line in open(f, encoding='utf-8'):
        line = line.rstrip('\n')
        if not line.strip(): continue
        p = line.split('\t')
        if len(p) == 3: zh, en, fr = p
        elif len(p) == 2: zh, fr = p; en = ''
        else: continue
        zh = ' '.join(zh.split())
        if not fr.strip(): continue
        (T if '{0}' in zh else D)[zh] = [en, fr]
out = ['// 12-10 Frank「法语直接改」：全站扫出来的界面文字（中文 → [英文, 法文]）。英文空着的显示中文。',
       '// 生成：e2e/frscan.py 扫页面 → 翻译 → e2e/frbuild.py。新页面的词照旧加进 i18n.js 的 D。',
       'export const FR = ' + json.dumps(D, ensure_ascii=False, indent=0) + ';',
       '// 带数字的整句：数字换成 {0} {1}… 再查',
       'export const FRT = ' + json.dumps(T, ensure_ascii=False, indent=0) + ';', '']
open('src/lib/i18n-fr.js', 'w', encoding='utf-8').write('\n'.join(out))
print(len(D), len(T))
