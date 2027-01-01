"""A made-up WebDAV server for damaged.sh: two 64 MB files. bad.mkv is cut off 24 MB in, the way AltMount ends its answer
when a piece of a copy is damaged or gone; good.mkv is whole."""
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SIZE, BAD = 64 << 20, 24 << 20
FILES = ('bad.mkv', 'good.mkv')


def entry(path, size=None):
    kind = '<D:resourcetype><D:collection/></D:resourcetype>' if size is None else f'<D:getcontentlength>{size}</D:getcontentlength><D:resourcetype/>'
    return (f'<D:response><D:href>{path}</D:href><D:propstat><D:prop>{kind}<D:getlastmodified>Fri, 01 Jan 2027 11:43:27 GMT</D:getlastmodified>'
            '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>')


class Origin(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def do_PROPFIND(self):
        self.rfile.read(int(self.headers.get('Content-Length') or 0))
        name = self.path.strip('/')
        if name and name not in FILES:
            self.send_response(404)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        found = entry('/' + name, SIZE) if name else entry('/') + ''.join(entry('/' + f, SIZE) for f in FILES)
        body = f'<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">{found}</D:multistatus>'.encode()
        self.send_response(207)
        self.send_header('Content-Type', 'application/xml')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        m = re.match(r'bytes=(\d+)-(\d*)', self.headers.get('Range') or 'bytes=0-')
        at, last = int(m[1]), int(m[2] or SIZE - 1)
        self.send_response(206)
        self.send_header('Content-Length', str(last - at + 1))
        self.send_header('Content-Range', f'bytes {at}-{last}/{SIZE}')
        self.end_headers()
        stop = BAD if 'bad' in self.path and at <= BAD <= last else last + 1
        while at < stop:
            n = min(1 << 18, stop - at)
            self.wfile.write(b'x' * n)
            at += n
        self.close_connection = stop <= last


ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Origin).serve_forever()
