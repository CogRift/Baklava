from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ipaddress
import os
import subprocess
import ssl
import threading
import webbrowser
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
REPOSITORY_ROOT = ROOT.parent
HOST = os.environ.get("BAKLAVA_HOST", "0.0.0.0")
HTTP_PORT = int(os.environ.get("BAKLAVA_HTTP_PORT", os.environ.get("BAKLAVA_PORT", "8765")))
HTTPS_PORT = int(os.environ.get("BAKLAVA_HTTPS_PORT", str(HTTP_PORT + 1)))
TLS_DIR = Path(os.environ.get("BAKLAVA_TLS_DIR", str(Path.home() / ".config/baklava/certs")))
CERT_FILE = Path(os.environ.get("BAKLAVA_CERT", str(TLS_DIR / "baklava.pem")))
KEY_FILE = Path(os.environ.get("BAKLAVA_KEY", str(TLS_DIR / "baklava-key.pem")))


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        request_path = urlsplit(path).path
        if request_path in ("", "/", "/index.html", "/web/index.html"):
            return str(REPOSITORY_ROOT / "index.html")
        if request_path == "/service-worker.js":
            return str(REPOSITORY_ROOT / "service-worker.js")
        # Keep the prototype as the only runtime root while allowing the
        # repository-level entrypoint to reference its files explicitly.
        if request_path.startswith("/prototype/"):
            path = request_path[len("/prototype"):]
        return super().translate_path(path)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        print("[Baklava HTTP]", fmt % args, flush=True)

    def end_headers(self):
        # Frontend modules form one ESM dependency graph. Revalidate executable
        # assets on every page load so stale browser cache entries cannot mix
        # incompatible Application API and RPC schema versions.
        path = self.path.split("?", 1)[0].lower()
        if path.endswith((".html", ".js", ".css")):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404, "Directory listing disabled")
        return None


def lan_addresses():
    """Return private IPv4 addresses of physical LAN interfaces."""
    candidates = []
    try:
        result = subprocess.run(
            ["ip", "-4", "-o", "addr", "show", "scope", "global"],
            check=True, capture_output=True, text=True, timeout=2
        )
        for line in result.stdout.splitlines():
            parts = line.split()
            if len(parts) < 4 or parts[2] != "inet":
                continue
            interface = parts[1].split("@", 1)[0]
            address = parts[3].split("/", 1)[0]
            try:
                parsed = ipaddress.ip_address(address)
            except ValueError:
                continue
            if not parsed.is_private or parsed.is_loopback or parsed.is_link_local:
                continue
            if interface.startswith(("tun", "tap", "wg", "docker", "br-", "veth")):
                continue
            if interface in {"happ-xray", "tailscale0", "zt"}:
                continue
            physical = interface.startswith(("wl", "wlan", "wlp", "eth", "enp", "eno", "ens", "enx"))
            candidates.append((0 if physical else 1, interface, address))
    except (OSError, subprocess.SubprocessError):
        pass
    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    return [(interface, address) for _, interface, address in candidates]


class TLSHTTPServer(ThreadingHTTPServer):
    """Keep slow TLS handshakes from blocking the shared accept loop."""

    tls_handshake_timeout = 8.0

    def get_request(self):
        request, client_address = super().get_request()
        request.settimeout(self.tls_handshake_timeout)
        return request, client_address


def bind_server(port, use_tls=False):
    server_type = TLSHTTPServer if use_tls else ThreadingHTTPServer
    server = server_type((HOST, port), Handler)
    server.daemon_threads = True
    server.allow_reuse_address = True
    if use_tls:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(certfile=str(CERT_FILE), keyfile=str(KEY_FILE))
        # Defer the handshake until the per-connection handler thread runs.
        # A client that connects but never sends ClientHello can then time out
        # without preventing the server from accepting healthy connections.
        server.socket = context.wrap_socket(
            server.socket, server_side=True, do_handshake_on_connect=False
        )
    return server


def main():
    if not (REPOSITORY_ROOT / "index.html").is_file():
        raise FileNotFoundError(f"Repository entrypoint is missing: {REPOSITORY_ROOT / 'index.html'}")
    http = bind_server(HTTP_PORT)
    servers = [("HTTP", http)]
    try:
        if CERT_FILE.is_file() and KEY_FILE.is_file():
            try:
                servers.append(("HTTPS", bind_server(HTTPS_PORT, use_tls=True)))
            except OSError as error:
                print(f"HTTPS listener unavailable: {error}", flush=True)
        else:
            print(f"HTTPS disabled: TLS files missing ({CERT_FILE}, {KEY_FILE})", flush=True)

        addresses = lan_addresses() if HOST in ("0.0.0.0", "::") else []
        print(f"Baklava local HTTP: http://127.0.0.1:{HTTP_PORT}/", flush=True)
        for interface, address in addresses:
            print(f"Baklava LAN HTTP ({interface}): http://{address}:{HTTP_PORT}/", flush=True)
        for name, server in servers:
            if name == "HTTPS":
                port = server.server_port
                print(f"Baklava local HTTPS: https://127.0.0.1:{port}/", flush=True)
                for interface, address in addresses:
                    print(f"Baklava LAN HTTPS ({interface}): https://{address}:{port}/", flush=True)
        print("HTTP mode: local development only; traffic is not encrypted. Use HTTPS on untrusted networks.", flush=True)
        if (ROOT / "certs" / "rootCA.pem").is_file():
            print(f"Public CA certificate: {ROOT / 'certs' / 'rootCA.pem'}", flush=True)
        try:
            webbrowser.open_new_tab(f"http://127.0.0.1:{HTTP_PORT}/")
        except Exception as error:
            print(f"Open manually: http://127.0.0.1:{HTTP_PORT}/ ({error})", flush=True)

        threads = []
        for name, server in servers:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.25}, daemon=True)
            thread.start()
            threads.append(thread)
        for thread in threads:
            thread.join()
    except KeyboardInterrupt:
        print("Stopping Baklava servers", flush=True)
    finally:
        for _, server in servers:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
