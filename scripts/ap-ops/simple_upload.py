"""Upload an existing dist/ to IONOS over the pinned SFTP session, overwriting in place.

No lock, journal or staging, so a rerun is idempotent. After every file is verified,
files under inmuebles/ that the build no longer has (a withdrawn listing) are deleted;
nothing outside inmuebles/ is ever deleted. A failure prints its phase, the relative file, the exception class
and errno, never the exception text, host, user or remote root (logs are public).
"""
import argparse
from http.client import HTTPException
import json
import os
from pathlib import Path
import posixpath
import re
import stat
import time

from sftp_session import http_get, open_sftp, read, require, safe_path

CATALOGUE = 'inmuebles'
PUBLISHED = CATALOGUE+'/publicadas.json'
INCOMING = CATALOGUE+'/publicadas.nueva.json'
PUBLIC_EXTENSIONS = {'.html','.css','.js','.mjs','.json','.xml','.txt','.svg','.png',
                     '.jpg','.jpeg','.webp','.gif','.ico','.woff','.woff2','.ttf',
                     '.otf','.mp4','.webm','.mp3','.pdf','.avif','.map'}


def public_name(name):
    require(isinstance(name,str) and name and not name.startswith('/')
            and len(name)<=512)
    require(name=='.htaccess' or
            all(re.fullmatch(r'[A-Za-z0-9_@.-]+',p) and not p.startswith('.')
                and p not in ('.','..') for p in name.split('/'))
            and Path(name).suffix.lower() in PUBLIC_EXTENSIONS)
    return name


def collect(source):
    require(not source.is_symlink())
    source=source.resolve(strict=True)
    require(source.is_dir())
    files={}
    total=0
    # Root dotfiles and dot-folders stay local; only the Apache configuration ships.
    for path in sorted(source.rglob('*')):
        relative=path.relative_to(source)
        require(not path.is_symlink() and (path.is_file() or path.is_dir()))
        if relative.parts[0].startswith('.') and str(relative)!='.htaccess':
            continue
        if path.is_file():
            public_name(relative.as_posix())
            require(not path.stat().st_mode & 0o111 and path.stat().st_size<=64*1024*1024)
            data=path.read_bytes()
            total+=len(data); require(total<=256*1024*1024)
            files[relative.as_posix()]=data
    require(files.get('index.html') and len(files)<=4096)
    return files


class Failed(Exception):
    def __init__(self, phase, file=None, **extra):
        super().__init__(phase)
        self.report = {'status': 'refused', 'phase': phase, 'file': file, **extra}


def order(name):
    # Assets precede the pages that reference them; then the sitemap. The record of what is live
    # goes last: an interrupted upload must not claim listings the server does not have yet.
    return (3 if name==PUBLISHED else 2 if name.endswith('.xml') else 1 if name.endswith('.html') else 0, name)


def prune(files, sftp, root, log=print):
    # A build without the catalogue page is broken, not a withdrawal of everything.
    if CATALOGUE+'/index.html' not in files:
        return 0
    needed=set()
    for name in files:
        folder=posixpath.dirname(name)
        while folder:
            needed.add(folder); folder=posixpath.dirname(folder)
    removed=0

    def walk(folder):
        nonlocal removed
        for entry in sftp.listdir_attr(posixpath.join(root,folder)):
            name=folder+'/'+entry.filename
            if entry.filename.startswith('.'):
                continue
            try:
                if stat.S_ISDIR(entry.st_mode):
                    walk(name)
                    path=posixpath.join(root,name)
                    if name not in needed and not sftp.listdir_attr(path):
                        sftp.rmdir(path)
                elif stat.S_ISREG(entry.st_mode) and name not in files:
                    sftp.remove(posixpath.join(root,name))
                    removed+=1
                    log(f'removed {name}', flush=True)
            except Failed:
                raise
            except Exception as exc:
                raise Failed('prune', name) from exc

    walk(CATALOGUE)
    return removed


def recorded(sftp, root):
    """Ids the site says it publishes, or None before it first says so."""
    try:
        sftp.lstat(posixpath.join(root, PUBLISHED))
    except FileNotFoundError:
        return None
    record=json.loads(read(sftp, posixpath.join(root, PUBLISHED)))
    return set(record['authored'])|{listing['publicId'] for listing in record['listings']}


def check_catalogue(files, sftp, root, withdrawals):
    """Compare the real listing directories before the first overwrite, not just the authored IDs.

    A page outside the record of what is live was left by an interrupted run and goes away with the prune.
    """
    if not files.get('inmuebles/index.html') or not any(
        re.fullmatch(r'inmuebles/[a-z0-9-]+-ap-[a-z0-9]{4,6}/index.html', name) for name in files
    ):
        raise Failed('catalogue-check')
    try:
        live=recorded(sftp, root)
        for entry in sftp.listdir_attr(posixpath.join(root, CATALOGUE)):
            route = entry.filename
            if not stat.S_ISDIR(entry.st_mode) or route.startswith('.') or route == 'media':
                continue
            if f'inmuebles/{route}/index.html' in files or route in withdrawals:
                continue
            known = re.search(r'(?:^|-)(ap-[a-z0-9]{4,6})$', route)
            if live is not None and known and known.group(1) not in live:
                continue
            if any(child.filename == 'index.html'
                   for child in sftp.listdir_attr(posixpath.join(root, CATALOGUE, route))):
                raise Failed('withdrawal', f'inmuebles/{route}/index.html')
    except Failed:
        raise
    except Exception as exc:
        raise Failed('catalogue-check') from exc


def patient(http):
    """IONOS answers some requests with a passing 5xx although the file is there, so those are asked again.

    Every file shares the same waits: a real outage still fails in about two minutes.
    """
    waits = iter((2, 3, 5, 10, 15, 20, 30, 30))

    def get(name):
        while True:
            try:
                status, body = http(name)
                if status < 500:
                    return status, body
                problem = None
            except (OSError, HTTPException) as exc:
                problem = exc
            wait = next(waits, None)
            if wait is None:
                if problem:
                    raise problem
                return status, body
            time.sleep(wait)
    return get


def replace(sftp, written, target):
    """A record cut short would stop every later run; a missing one only means nothing is withdrawn."""
    try:
        sftp.remove(target)
    except FileNotFoundError:
        pass
    sftp.rename(written, target)


def upload(files, sftp, root, http=http_get, log=print, *, withdrawals=None):
    http = patient(http)
    try:
        same_root = http('index.html') == (200, read(sftp, posixpath.join(root, 'index.html')))
    except Exception as exc:
        raise Failed('root-check', 'index.html') from exc
    if not same_root:
        raise Failed('root-check', 'index.html')
    if withdrawals is not None:
        check_catalogue(files, sftp, root, withdrawals)
    names = sorted(files, key=order)
    for index, name in enumerate(names, 1):
        try:
            target = safe_path(sftp, root, name, create_parents=True)
            written = posixpath.join(root, INCOMING) if name==PUBLISHED else target
            with sftp.file(written, 'wb') as stream:
                stream.set_pipelined(True)
                stream.write(files[name])
            if written != target:
                replace(sftp, written, target)
        except Exception as exc:
            raise Failed('write', name) from exc
        log(f'{index}/{len(names)} {name}', flush=True)
    mismatches = []
    for name in names:
        if name == '.htaccess':
            continue
        try:
            status, body = http(name)
        except Exception as exc:
            raise Failed('http-verify', name) from exc
        if (status, body) != (200, files[name]):
            mismatches.append([name, status])
    if mismatches:
        raise Failed('http-verify', mismatches=mismatches[:20])
    return {'status': 'uploaded', 'files': len(names), 'pruned': prune(files, sftp, root, log)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True, help='Existing dist artifact')
    parser.add_argument('--apply', action='store_true', help='Connect and overwrite the live files')
    parser.add_argument('--office', action='store_true', help='Check existing listing routes before writing')
    parser.add_argument('--withdraw', action='append', default=[], metavar='ROUTE', help='Explicitly unchecked office route (requires --office)')
    args = parser.parse_args(argv)
    if args.withdraw and (not args.office or not all(re.fullmatch(r'[a-z0-9-]+-ap-[a-z0-9]{4,6}', name) for name in args.withdraw)):
        parser.error('expected --office and a listing route for --withdraw')
    try:
        try:
            files = collect(args.source)
        except Exception as exc:
            raise Failed('collect') from exc
        if not args.apply:
            result = {'status': 'planned', 'files': len(files)}
        else:
            try:
                with open_sftp(os.environ) as session:
                    result = upload(files, session.sftp, session.root, http_get,
                                    withdrawals=set(args.withdraw) if args.office else None)
            except Failed:
                raise
            except Exception as exc:
                # upload() wraps its own errors, so this is opening or closing the session.
                raise Failed('connect') from exc
        code = 0
    except Failed as failure:
        cause = failure.__cause__
        result = dict(failure.report, error=type(cause).__name__ if cause else None,
                      errno=getattr(cause, 'errno', None))
        # The office run tells this refusal apart: nothing was written and the Sheet can explain it.
        code = 3 if failure.report['phase'] == 'withdrawal' else 1
    print(json.dumps(result), flush=True)
    return code


if __name__ == '__main__':
    raise SystemExit(main())
