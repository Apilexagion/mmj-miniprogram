ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node src ./src
COPY --chown=node:node db/migrations ./db/migrations
COPY --chown=node:node admin-public ./admin-public
COPY --chown=node:node admin-templates ./admin-templates
USER node
CMD ["node", "src/server.js"]
