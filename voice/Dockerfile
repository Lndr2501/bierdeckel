# Sprechdienst für Bierdeckel. Das Modell (rund 400 MB) wird beim Bauen geladen, danach braucht er kein Netz.
FROM python:3.13-slim
RUN pip install --no-cache-dir supertonic==1.3.1 soundfile && useradd -m sprecher
USER sprecher
ENV HF_HUB_DISABLE_TELEMETRY=1
RUN python -c "from supertonic import TTS; TTS(auto_download=True)"
ENV HF_HUB_OFFLINE=1
COPY --chown=sprecher:sprecher server.py /app/server.py
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8100/health')"
CMD ["python", "/app/server.py"]
