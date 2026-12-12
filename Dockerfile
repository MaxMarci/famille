# ---- dépendances (outils de compilation en secours si le binaire précompilé de better-sqlite3 n'est pas téléchargeable)
FROM node:22-bookworm-slim AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- image finale
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    TZ=Europe/Paris \
    PORT=3000 \
    DATA_DIR=/app/data
# tesseract : lecture automatique des tickets de caisse (module Dépenses)
RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata tesseract-ocr tesseract-ocr-fra \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY scripts ./scripts
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
