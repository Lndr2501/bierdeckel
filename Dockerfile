# Bierdeckel: Node ohne Abhängigkeiten (node:sqlite). Daten in /data (bierdeckel.db, files/, session.key).
FROM node:24-slim
ENV NODE_ENV=production \
	DATA_DIR=/data \
	PORT=8000 \
	NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --chown=node:node server.mjs guide.mjs images.mjs shares.mjs voice.mjs messages-de.mjs package.json ./
COPY --chown=node:node public ./public
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD node -e "fetch('http://127.0.0.1:8000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
