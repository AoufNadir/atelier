"""Local-only forwarding for the new site's independent dev web process.

HTTP bytes are forwarded without logging or examining request data.
"""
import ipaddress
import json
import os
import select
import socket
import socketserver
import subprocess

# Windows starts this file directly, without lib.sh: apply the same choice of stack here.
state = os.environ.get("NASAQ_STATE_DIR") or os.path.expanduser("~/.local/state/nasaq")
project = os.environ.get("NASAQ_COMPOSE_PROJECT") or ("erpdev" if os.path.exists(os.path.join(state, "dev-stack")) else "nsdrive")
networks = json.loads(subprocess.check_output([
    "docker", "inspect", "--format", "{{json .NetworkSettings.Networks}}", project + "-frappe-1",
], text=True))
target = str(ipaddress.ip_address(next(n["IPAddress"] for n in networks.values() if n.get("IPAddress"))))
# 8001 = the main site; another port (NASAQ_PORT) for a separate test site served by start_test_site.sh
port = int(os.environ.get("NASAQ_PORT", "8001"))

class Forward(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.create_connection((target, port), timeout=15) as remote:
            streams = [self.request, remote]
            while True:
                ready, _, _ = select.select(streams, [], [], 120)
                if not ready:
                    return
                for source in ready:
                    data = source.recv(65536)
                    if not data:
                        return
                    (remote if source is self.request else self.request).sendall(data)

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

with Server(("127.0.0.1", port), Forward) as server:
    print(f"Nasaq local forwarding ready on 127.0.0.1:{port}", flush=True)
    server.serve_forever()
