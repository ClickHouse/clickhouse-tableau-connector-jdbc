#!/usr/bin/env python3
"""Stand-in for ClickHouse Cloud's JWT authentication, for local tests (stdlib only).

Open-source ClickHouse rejects `Authorization: Bearer` (JWT auth is Cloud-only), so this proxy
sits in front of a real ClickHouse server and does what Cloud does:
  * `Authorization: Bearer <jwt>`: verifies the HS256 signature and `exp`, then forwards the
    request as the user named in `sub` (that user must exist upstream, with no password).
    An invalid or expired token gets HTTP 403 with ClickHouse's AUTHENTICATION_FAILED (516) error.
  * Any other request (e.g. Basic auth) is forwarded unchanged, so username/password still works.

  serve: fake_jwt_proxy.py serve --listen 18125 --upstream 127.0.0.1:18124 --key SECRET
  mint:  fake_jwt_proxy.py mint --key SECRET --sub tableau_jwt [--exp-seconds 3600]
"""
import argparse, base64, hashlib, hmac, http.client, http.server, json, sys, time

HOP_BY_HOP = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te',
              'trailers', 'transfer-encoding', 'upgrade', 'host', 'content-length'}


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def b64url_decode(s):
    return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))


def mint(key, sub, exp_seconds):
    now = int(time.time())
    header = b64url(json.dumps({'alg': 'HS256', 'typ': 'JWT'}).encode())
    payload = b64url(json.dumps({'sub': sub, 'iat': now, 'exp': now + exp_seconds}).encode())
    sig = hmac.new(key.encode(), f'{header}.{payload}'.encode(), hashlib.sha256).digest()
    return f'{header}.{payload}.{b64url(sig)}'


def verify(key, token):
    """Returns the `sub` claim, or raises ValueError with the reason."""
    try:
        header, payload, sig = token.split('.')
    except ValueError:
        raise ValueError('malformed token')
    expected = hmac.new(key.encode(), f'{header}.{payload}'.encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expected, b64url_decode(sig)):
        raise ValueError('bad signature')
    claims = json.loads(b64url_decode(payload))
    if not isinstance(claims, dict):
        raise ValueError('payload is not a JSON object')
    if claims.get('exp', 0) <= time.time():
        raise ValueError('token expired')
    if not claims.get('sub'):
        raise ValueError('no sub claim')
    return claims['sub']


def make_handler(upstream, key, log):
    host, port = upstream.split(':')

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, fmt, *args):
            if log:
                sys.stderr.write('proxy: ' + fmt % args + '\n')

        def handle(self):
            try:
                super().handle()
            except (ConnectionResetError, BrokenPipeError):
                pass  # client (JVM) closed its pooled keep-alive connection on exit

        def read_body(self):
            if self.headers.get('Transfer-Encoding', '').lower() == 'chunked':
                body = b''
                while True:
                    size = int(self.rfile.readline().split(b';')[0], 16)
                    if size == 0:
                        self.rfile.readline()
                        return body
                    body += self.rfile.read(size)
                    self.rfile.readline()
            return self.rfile.read(int(self.headers.get('Content-Length') or 0))

        def reply(self, status, headers, body):
            self.send_response(status)
            for k, v in headers:
                if k.lower() not in HOP_BY_HOP:
                    self.send_header(k, v)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def handle_any(self):
            body = self.read_body()
            headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP_BY_HOP}
            auth = self.headers.get('Authorization', '')
            if auth.lower().startswith('bearer '):
                try:
                    user = verify(key, auth[7:].strip())
                except ValueError as e:
                    msg = f'Code: 516. DB::Exception: Invalid JWT: {e}. (AUTHENTICATION_FAILED)\n'
                    self.log_message('rejected token: %s', e)
                    return self.reply(403, [('X-ClickHouse-Exception-Code', '516'),
                                            ('Content-Type', 'text/plain; charset=UTF-8')],
                                      msg.encode())
                headers = {k: v for k, v in headers.items()
                           if k.lower() not in ('authorization', 'x-clickhouse-user', 'x-clickhouse-key')}
                headers['X-ClickHouse-User'] = user
            conn = http.client.HTTPConnection(host, int(port), timeout=60)
            try:
                conn.request(self.command, self.path, body=body if body or self.command == 'POST' else None,
                             headers=headers)
                resp = conn.getresponse()
                self.reply(resp.status, resp.getheaders(), resp.read())
            finally:
                conn.close()

        do_GET = do_POST = do_HEAD = handle_any

    return Handler


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('serve')
    s.add_argument('--listen', type=int, required=True)
    s.add_argument('--upstream', required=True)
    s.add_argument('--key', required=True)
    s.add_argument('--bind', default='127.0.0.1', help='address to listen on (0.0.0.0 inside a container)')
    s.add_argument('--log', action='store_true')
    m = sub.add_parser('mint')
    m.add_argument('--key', required=True)
    m.add_argument('--sub', required=True)
    m.add_argument('--exp-seconds', type=int, default=3600)
    a = ap.parse_args()
    if a.cmd == 'mint':
        print(mint(a.key, a.sub, a.exp_seconds))
        return
    server = http.server.ThreadingHTTPServer((a.bind, a.listen), make_handler(a.upstream, a.key, a.log))
    server.serve_forever()


if __name__ == '__main__':
    main()
