FROM node:24-bookworm-slim

ENV NODE_ENV=production
ENV ALERT_WORKER_ENABLED=false
WORKDIR /app

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --chown=node:node . .

USER node
EXPOSE 8080
CMD ["node", "server.js"]
