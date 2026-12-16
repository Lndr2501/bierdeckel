"""Macht aus Text eine MP3 (Supertonic 3, läuft ohne Grafikkarte).

GET  /health  → 200, sobald das Modell geladen ist
POST /speak   {"text": "…", "voice": "F1", "speed": 1.0} → audio/mpeg, Länge im Kopf X-Seconds
"""
import io
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import soundfile as sf
from supertonic import TTS

tts = TTS(auto_download=True, intra_op_num_threads=int(os.environ.get("THREADS", "4")))
styles = {name: tts.get_voice_style(voice_name=name) for name in tts.voice_style_names}
lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, status, body, kind="application/json", **headers):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404, b'{"ok":true}' if self.path == "/health" else b"{}")

    def do_POST(self):
        try:
            data = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 20000)))
            text, style = str(data["text"]).strip()[:2000], styles[data.get("voice", "F1")]
            speed = min(1.4, max(0.8, float(data.get("speed", 1.0))))
            if not text:
                raise ValueError("leer")
        except (KeyError, TypeError, ValueError) as e:
            return self.reply(400, json.dumps({"error": f"ungültig: {e}"}).encode())
        with lock:
            wav, _ = tts.synthesize(text, voice_style=style, lang="de", total_steps=10, speed=speed)
        out = io.BytesIO()
        wav = wav.squeeze()
        sf.write(out, wav, tts.sample_rate, format="MP3", subtype="MPEG_LAYER_III")
        self.reply(200, out.getvalue(), "audio/mpeg", X_Seconds=f"{len(wav) / tts.sample_rate:.2f}")

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    print("Stimme bereit:", ", ".join(styles), flush=True)
    ThreadingHTTPServer((os.environ.get("HOST", "0.0.0.0"), int(os.environ.get("PORT", "8100"))), Handler).serve_forever()
