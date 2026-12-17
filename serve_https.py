"""Serve web/ over HTTPS on your local network, so a phone on the same Wi-Fi can use the camera.

Phone browsers only give camera access to secure (https) pages. This makes a self-signed certificate
for this computer's addresses the first time it runs (certs/), then serves web/ on port 8443.

    python serve_https.py            # then open https://<this-computer's-ip>:8443 on the phone
    python serve_https.py --port 9443

The phone will warn that the certificate is not trusted (it was made here, not by a public authority).
That's expected: choose "Advanced -> Proceed" (Android Chrome) or "Show details -> visit this website" (iPhone Safari).
Needs: pip install cryptography
"""
import argparse, datetime, functools, http.server, ipaddress, os, socket, ssl, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
CERT_DIR = os.path.join(ROOT, "certs")
CERT, KEY = os.path.join(CERT_DIR, "cert.pem"), os.path.join(CERT_DIR, "key.pem")


def local_ips():
    ips = set()
    try:  # the address used to reach the internet = the Wi-Fi/LAN address
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith(("127.", "169.254.")))


def make_cert(ips):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "FrontEye local dev")])
    alt = [x509.DNSName("localhost"), x509.DNSName(socket.gethostname()),
           x509.IPAddress(ipaddress.ip_address("127.0.0.1"))] + [x509.IPAddress(ipaddress.ip_address(i)) for i in ips]
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=397))
            .add_extension(x509.SubjectAlternativeName(alt), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(key, hashes.SHA256()))
    os.makedirs(CERT_DIR, exist_ok=True)
    with open(KEY, "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    with open(CERT, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))


def cert_covers(ips):
    try:
        from cryptography import x509
        c = x509.load_pem_x509_certificate(open(CERT, "rb").read())
        have = {str(i) for i in c.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
                .get_values_for_type(x509.IPAddress)}
        return set(ips) <= have and c.not_valid_after_utc > datetime.datetime.now(datetime.timezone.utc)
    except Exception:
        return False


def read_headers_file():
    """Parse web/_headers (Cloudflare Pages / Netlify format) so local testing sends the same security headers."""
    rules, cur = [], None
    path = os.path.join(WEB, "_headers")
    if not os.path.exists(path):
        return rules
    for line in open(path, encoding="utf-8"):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line[0].isspace():
            cur = (line.strip(), [])
            rules.append(cur)
        elif line.strip().startswith("!"):
            continue   # "! Header" detaches a header the host adds; nothing to do locally
        elif cur and ":" in line:
            k, v = line.strip().split(":", 1)
            cur[1].append((k.strip(), v.strip()))
    return rules


HEADER_RULES = read_headers_file()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".mjs": "text/javascript", ".onnx": "application/octet-stream"}

    def do_GET(self):
        if self.path.split("?")[0].lstrip("/").startswith("_headers"):
            self.send_error(404)
            return
        super().do_GET()

    def end_headers(self):
        p = self.path.split("?")[0]
        for pattern, headers in HEADER_RULES:
            if p == pattern or (pattern.endswith("*") and p.startswith(pattern[:-1])):
                for k, v in headers:
                    if k.lower() == "strict-transport-security" and not isinstance(self.connection, ssl.SSLSocket):
                        continue
                    self.send_header(k, v)
        self.send_header("Cache-Control", "no-cache")   # local testing: never keep old app.js / model
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (ConnectionError, ssl.SSLError, TimeoutError)):
            return   # phone dropped the connection or rejected the certificate on first visit: not a server fault
        super().handle_error(request, client_address)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8443)
    ap.add_argument("--new-cert", action="store_true", help="make a fresh certificate")
    ap.add_argument("--plain", action="store_true", help="plain http on 127.0.0.1 only (this computer), with the production headers")
    a = ap.parse_args()
    if a.plain:
        srv = Server(("127.0.0.1", a.port), functools.partial(Handler, directory=WEB))
        print(f"Serving web/ on http://localhost:{a.port}/ (this computer only). Ctrl+C to stop.", flush=True)
        srv.serve_forever()
        return
    ips = local_ips()
    if a.new_cert or not (os.path.exists(CERT) and cert_covers(ips)):
        make_cert(ips)
        print("made a new certificate in certs/ for:", ", ".join(ips + ["localhost"]))
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(CERT, KEY)
    srv = Server(("0.0.0.0", a.port), functools.partial(Handler, directory=WEB))
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print("Serving web/ over HTTPS. Open on your phone (same Wi-Fi):")
    for ip in ips:
        print(f"   https://{ip}:{a.port}/")
    print(f"   (this computer: https://localhost:{a.port}/)   Ctrl+C to stop.", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
