#!/usr/bin/env python3
"""A stand-in Usenet provider (TLS): signs in only the user and password given. nntp.py PORT USER PASSWORD CERT.pem"""
import socketserver, ssl, sys

port, user, password, cert = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert)


class H(socketserver.StreamRequestHandler):
    def setup(self):
        self.request = ctx.wrap_socket(self.request, server_side=True)
        super().setup()

    def handle(self):
        name = None
        self.wfile.write(b'200 ready\r\n')
        for raw in self.rfile:
            line = raw.decode('utf8', 'replace').rstrip('\r\n')
            if line.startswith('AUTHINFO USER '):
                name = line[14:]
                self.wfile.write(b'381 password?\r\n')
            elif line.startswith('AUTHINFO PASS '):
                self.wfile.write(b'281 welcome\r\n' if (name, line[14:]) == (user, password) else b'481 refused\r\n')
            elif line == 'QUIT':
                self.wfile.write(b'205 bye\r\n')
                return
            else:
                self.wfile.write(b'500 what?\r\n')


class S(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True

    def handle_error(self, request, client_address):
        pass  # a client that hangs up or dislikes the certificate


S(('0.0.0.0', port), H).serve_forever()
