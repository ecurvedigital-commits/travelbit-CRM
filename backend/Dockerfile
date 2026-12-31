# ── build ──
FROM node:20-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ── runtime ──
FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Business day boundaries ("today's follow-ups", dashboard, date filters) are computed in local time.
ENV TZ=Asia/Kolkata
# LibreOffice (Word/PowerPoint previews), fonts (Hindi, Bengali, Office look-alikes) and ffmpeg (AVI, WMA...) serve
# the file viewer. They add about 1 GB; without them previews use the simpler built-in ones.
RUN apt-get update && apt-get install -y --no-install-recommends openssl tini \
    libreoffice-writer-nogui libreoffice-impress-nogui fonts-crosextra-carlito fonts-crosextra-caladea fonts-liberation fonts-noto-core \
    ffmpeg && rm -rf /var/lib/apt/lists/*
# full node_modules: prisma CLI (migrate deploy) and tsx (seed scripts) are needed at runtime
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json tsconfig.json ./
COPY prisma ./prisma
# prisma/seed.ts imports src/config/permissions and src/services/formMapping (run with tsx)
COPY src ./src
COPY assets ./assets
RUN mkdir -p /app/storage && chown -R node:node /app/storage
USER node
EXPOSE 4000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]
