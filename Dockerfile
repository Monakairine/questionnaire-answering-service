FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY knowledgebase ./knowledgebase
ENV NODE_ENV=production DATA_DIR=/data HOST=0.0.0.0 PORT=8001
# Run as the image's unprivileged user. A new `files` volume copies this directory's owner.
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "dist/main.js"]
