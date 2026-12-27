"""Add canonical URLs, instant refresh and a plain link only in the Pages staging area."""
from pathlib import Path
import csv
import re
import sys
from xml.etree import ElementTree as ET

OLD = 'https://tfqys680-jpg.github.io/home-coffee-guide/'
ROOT = Path(__file__).resolve().parents[2]


def prepare(output):
    if output == ROOT or output.name != '_site' or not (output / '.nojekyll').is_file():
        raise ValueError('Use only the collected _site folder')
    with Path(__file__).with_name('guide-url-map.tsv').open(encoding='utf-8') as stream:
        rows = list(csv.DictReader(stream, delimiter='\t'))
    routes = {r['old_url']: r['new_url'] for r in rows}
    urls = {loc.text for loc in ET.parse(output/'sitemap.xml').iter('{http://www.sitemaps.org/schemas/sitemap/0.9}loc')}
    if urls != set(routes) or len(rows) != len(urls) or len(set(routes.values())) != len(rows):
        raise ValueError('Update guide-url-map.tsv for every published URL')
    pages = {}
    for src, dst in routes.items():
        if not src.startswith(OLD) or not re.fullmatch(r'https://365story\.jp/guide(?:-[a-z0-9-]+)?\.html', dst):
            raise ValueError('Unexpected domain or target')
        rel = src[len(OLD):] + ('index.html' if src.endswith('/') else '')
        page = (output / rel).resolve()
        if output not in page.parents or page.suffix != '.html' or page in pages:
            raise ValueError('Unexpected path')
        html = page.read_text(encoding='utf-8')
        canonical = f'<link rel="canonical" href="{src}">'
        og = f'<meta property="og:url" content="{src}">'
        body = '<body class="home-editorial">' if rel == 'index.html' else '<body>'
        if any(html.count(tag) != 1 for tag in (canonical, og, body)) or 'http-equiv="refresh"' in html.lower():
            raise ValueError(f'Check the template of {rel}')
        notice = f'<p lang="ja">このページは「一杯の物語」に移転しました。<a href="{dst}">移転先のページを開く</a></p>'
        pages[page] = html.replace(canonical, f'<link rel="canonical" href="{dst}">\n<meta http-equiv="refresh" content="0; url={dst}">').replace(og, og.replace(src, dst)).replace(body, body + '\n' + notice)
    return pages


if __name__ == '__main__':
    pages = prepare(Path(sys.argv[1]).resolve())
    for path, html in pages.items():
        path.write_text(html, encoding='utf-8')
    print('365story migration pages:', len(pages))
