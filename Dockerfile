# syntax=docker/dockerfile:1
# Production image (P6-T1, launch 2026-12-07). Linux build, so sharp gets its linux binaries.
# Targets:
#   runner  (default) — `node server.js` from the Next standalone output, non-root.
#   build             — full dependencies; used once per release to run `pnpm payload migrate`.
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml .npmrc ./
RUN corepack pnpm install --frozen-lockfile

FROM deps AS build
# Public base URL (not a secret): robots.txt is prerendered at build time and names the sitemap.
ARG SERVER_URL=http://localhost:3000
ENV SERVER_URL=$SERVER_URL
COPY . .
RUN corepack pnpm build

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MEDIA_DIR=/data/media \
    VIDEOS_DIR=/data/videos \
    QUOTE_ATTACHMENTS_DIR=/data/quote-attachments \
    UPLOAD_TMP_DIR=/data/upload-tmp
WORKDIR /app
RUN mkdir -p /data/media /data/videos /data/quote-attachments /data/upload-tmp \
 && chown -R node:node /data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/en').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
