#!/usr/bin/env python3
"""Copy the your12nerves books from Google Drive to Cloudflare R2, ready for the fast reader.

For every Drive PDF linked from the blog that R2 doesn't have yet:
  1. download it from Drive,
  2. rebuild its page tree as a balanced tree and linearize it ("fast web view"),
     so the browser can open any page after fetching a few hundred KB,
  3. upload it to R2 as <drive id>.pdf.
The site looks for <drive id>.pdf in R2 and falls back to the Drive viewer when a book isn't there.
"""
import json, os, re, subprocess, sys, tempfile, time, urllib.request, pathlib
import boto3, pikepdf

BLOG = os.environ.get('BLOG', 'https://your12nerves.blogspot.com')
BUCKET = os.environ['R2_BUCKET']
s3 = boto3.client('s3', endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                  aws_access_key_id=os.environ['R2_KEY'], aws_secret_access_key=os.environ['R2_SECRET'], region_name='auto')
DRIVE_RE = re.compile(r'drive\.google\.com/(?:file/d/|open\?id=|uc\?(?:.*&)?id=)([\w-]{20,})')
ONLY = set(filter(None, os.environ.get('ONLY', '').split(',')))
LIMIT = int(os.environ.get('LIMIT', '0') or 0)


def feed_books():
    books, start = {}, 1
    while True:
        url = f'{BLOG}/feeds/posts/default?alt=json&max-results=150&start-index={start}'
        data = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=60))
        entries = data['feed'].get('entry', [])
        for e in entries:
            m = DRIVE_RE.search(e.get('content', {}).get('$t', ''))
            if m and m.group(1) not in books:
                books[m.group(1)] = e['title']['$t']
        if len(entries) < 150:
            return books
        start += 150


def in_r2():
    have, tok = set(), None
    while True:
        kw = {'Bucket': BUCKET, **({'ContinuationToken': tok} if tok else {})}
        r = s3.list_objects_v2(**kw)
        have |= {o['Key'] for o in r.get('Contents', [])}
        if not r.get('IsTruncated'):
            return have
        tok = r['NextContinuationToken']


def download(fid, dst):
    if os.environ.get('RCLONE_DRIVE'):          # signed in as the owner: also works for files with downloads turned off
        subprocess.run(['rclone', 'backend', 'copyid', os.environ['RCLONE_DRIVE'] + ':', fid, str(dst)], check=True)
    else:                                       # public "anyone with the link" files
        subprocess.run(['gdown', '--quiet', '--fuzzy', f'https://drive.google.com/file/d/{fid}/view', '-O', str(dst)], check=True)
    with open(dst, 'rb') as f:
        if f.read(5) != b'%PDF-':
            raise RuntimeError('Drive did not return a PDF (downloads may be turned off for this file)')


def optimize(src, dst, fan=16):
    with pikepdf.open(src) as pdf:
        pages = [p.obj for p in pdf.pages]
        root, level = pdf.Root.Pages, pages
        while len(level) > fan:                 # a flat page tree makes viewers read every page to find the last one
            nxt = []
            for i in range(0, len(level), fan):
                grp = level[i:i + fan]
                node = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Pages, Kids=pikepdf.Array(grp),
                                                            Count=sum(int(g.get('/Count', 1)) for g in grp)))
                for g in grp:
                    g.Parent = node
                nxt.append(node)
            level = nxt
        root.Kids = pikepdf.Array(level)
        for g in level:
            g.Parent = root
        root.Count = len(pages)
        pdf.save(dst, linearize=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
        return len(pages)


def main():
    books = feed_books()
    have = in_r2()
    todo = [(fid, t) for fid, t in books.items() if f'{fid}.pdf' not in have and (not ONLY or fid in ONLY)]
    if LIMIT:
        todo = todo[:LIMIT]
    print(f'{len(books)} books on the blog, {len(have)} already in R2, {len(todo)} to copy', flush=True)
    done, failed = [], []
    for fid, title in todo:
        t0 = time.time()
        with tempfile.TemporaryDirectory() as d:
            raw, out = pathlib.Path(d, 'raw.pdf'), pathlib.Path(d, 'fast.pdf')
            try:
                download(fid, raw)
                n = optimize(raw, out)
                s3.upload_file(str(out), BUCKET, f'{fid}.pdf', ExtraArgs={
                    'ContentType': 'application/pdf', 'CacheControl': 'public, max-age=31536000, immutable'})
                mb = out.stat().st_size / 1e6
                done.append(title)
                print(f'ok    {title} | {n} pages, {mb:.0f} MB, {time.time() - t0:.0f}s', flush=True)
            except Exception as e:
                failed.append((title, fid, str(e)[:200]))
                print(f'FAIL  {title} ({fid}): {e}', flush=True)
    summary = f'### Books\n{len(done)} copied, {len(failed)} failed, {len(have)} were already there\n'
    for t, fid, e in failed:
        summary += f'- {t} (`{fid}`): {e}\n'
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        open(os.environ['GITHUB_STEP_SUMMARY'], 'a').write(summary)
    print(summary)


if __name__ == '__main__':
    main()
