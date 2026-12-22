#!/usr/bin/env python3
"""Runs Shipwatch on this computer. Needs only Python 3.9+; no internet, no packages.

Automatic email: copy email.example.json to email.json and fill it in.
"""
import base64, json, smtplib, ssl, sys, threading, webbrowser
from email.message import EmailMessage
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8420
CONFIG = json.loads((HERE / "email.json").read_text()) if (HERE / "email.json").exists() else None


def send_email(level, text, when, photo):
    people = CONFIG["levels"].get(str(level), [])
    if not people:
        return
    msg = EmailMessage()
    msg["Subject"] = f"Shipwatch level {level} alert"
    msg["From"], msg["To"] = CONFIG["from"], ", ".join(people)
    msg.set_content(f"{text}\nTime: {when}\n\nPlease check the video before acting.")
    msg.add_attachment(photo, maintype="image", subtype="jpeg", filename="ship.jpg")
    with smtplib.SMTP(CONFIG["server"], CONFIG.get("port", 587), timeout=15) as s:
        if CONFIG.get("tls", True):
            s.starttls(context=ssl.create_default_context())
        if CONFIG.get("user"):
            s.login(CONFIG["user"], CONFIG["password"])
        s.send_message(msg)


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def reply(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        return self.headers.get("Host", "") in (f"localhost:{PORT}", f"127.0.0.1:{PORT}")

    def do_GET(self):
        if self.path == "/api/status":
            return self.reply(200, {"email": bool(CONFIG)})
        super().do_GET()

    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        if self.path != "/api/alert" or not self.local() or self.headers.get("X-Shipwatch") != "1" or size > 5_000_000:
            return self.reply(403, {"error": "not allowed"})
        try:
            d = json.loads(self.rfile.read(size))
            level = int(d["level"])
            photo = base64.b64decode(d["photo"].split(",", 1)[1])
            if CONFIG:
                send_email(level, str(d["text"])[:500], str(d["time"])[:40], photo)
            self.reply(200, {"sent": bool(CONFIG)})
        except Exception as e:
            print("Email failed:", e, file=sys.stderr)
            self.reply(502, {"error": "email failed"})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Handler, directory=str(HERE / "web")))
    url = f"http://localhost:{PORT}"
    print(f"Shipwatch is running at {url}\nPress Control+C to stop.")
    if "--no-open" not in sys.argv:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
