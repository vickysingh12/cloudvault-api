FROM node:22-alpine

WORKDIR /app

# Copy dependency manifests first so Docker caches npm ci across code edits
COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY cache.js ./
USER node
EXPOSE 4000

CMD ["node", "server.js"]